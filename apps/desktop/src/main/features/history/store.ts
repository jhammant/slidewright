import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { z } from 'zod'
import { versionReasons, type VersionReason } from '../../../shared/history'
import { atomicWrite, confined, missing } from '../../files'
import { retain } from './retention'
import type { SlideStamp } from './slides'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const safePath = z.string().min(1).refine(p => !/[\\:\0]/.test(p) && p.split('/').every(s => s && !s.startsWith('.') && s !== '__proto__'))
const reasons = Object.keys(versionReasons) as [VersionReason, ...VersionReason[]]
const versionSchema = z.object({
  id: z.uuid(), time: z.number().int().nonnegative(), reason: z.enum(reasons), name: z.string().max(200).optional(),
  files: z.record(safePath, digest),
  assets: z.record(safePath, z.object({ size: z.number().int().nonnegative(), hash: digest })),
  slides: z.array(z.object({ id: z.string(), title: z.string(), hash: digest })), slideCount: z.number().int().nonnegative()
})
export type Version = z.infer<typeof versionSchema>
const limit = 2 * 1024 * 1024
export function sourceFile(path: string, bytes: Buffer) {
  const assetFolder = /(^|\/)(assets|fonts)\//i.test(path)
  const source = /\.(html?|css|[cm]?js|json)$/i.test(path)
  return bytes.length <= limit && (!assetFolder || source) &&
    !/\.(svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|eot|mp[34]|wav|ogg|webm|pdf|zip|bin)$/i.test(path) &&
    !bytes.includes(0) && isUtf8(bytes)
}
export async function noLinks(root: string, path: string) {
  const resolved = await confined(root, path)
  if (resolved !== join(root, path)) throw new Error('Version history cannot follow a link at ' + path)
  return resolved
}
const hashes = new WeakMap<Buffer, string>()
async function hash(bytes: Buffer) {
  const cached = hashes.get(bytes)
  if (cached) return cached
  const digest = createHash('sha256')
  for (let start = 0; start < bytes.length; start += limit) {
    await yieldTurn()
    digest.update(bytes.subarray(start, start + limit))
  }
  const value = digest.digest('hex')
  hashes.set(bytes, value)
  return value
}
function cleanName(name?: string) { return z.string().trim().max(200).optional().parse(name) || undefined }

export class VersionStore {
  private entries: Version[] = []
  private sizes = new Map<string, number>()
  private loaded = false
  private reportedRecovery = false
  private queue: Promise<unknown> = Promise.resolve()
  constructor(private deck: string, private report: (message: Error) => void) {}

  private path(name: string) { return noLinks(this.deck, '.slidewright/history/' + name) }
  private async write(name: string, bytes: Buffer | string) {
    await this.path(name)
    await atomicWrite(this.deck, '.slidewright/history/' + name, bytes)
  }
  private async names(folder: string) {
    return readdir(await this.path(folder)).catch(error => { if (!missing(error)) throw error; return [] as string[] })
  }
  private async load() {
    if (this.loaded) return
    let candidates: Version[]
    let damaged = false
    let unreadable = 0
    try {
      candidates = z.array(versionSchema).parse(JSON.parse(await readFile(await this.path('index.json'), 'utf8')))
    } catch (error) {
      if (!missing(error) && !(error instanceof SyntaxError) && !(error instanceof z.ZodError)) throw error
      const manifests = await this.names('versions')
      damaged = !missing(error) || manifests.length > 0
      candidates = []
      for (const name of manifests) {
        if (!name.endsWith('.json')) continue
        try {
          const version = versionSchema.parse(JSON.parse(await readFile(await this.path('versions/' + name), 'utf8')))
          if (name !== version.id + '.json') throw new Error('Mismatched version record')
          candidates.push(version)
        } catch { unreadable++ }
      }
    }
    const valid: Version[] = []
    this.sizes.clear()
    for (const version of candidates) {
      try {
        for (const h of new Set(Object.values(version.files))) {
          if (this.sizes.has(h)) continue
          const info = await stat(await this.path('blobs/' + h))
          if (!info.isFile() || info.size > limit) throw new Error('Invalid blob')
          this.sizes.set(h, info.size)
        }
        valid.push(version)
      } catch { damaged = true; unreadable++ }
    }
    this.entries = valid.sort((a, b) => b.time - a.time)
    if (damaged && !this.reportedRecovery) {
      this.reportedRecovery = true
      this.report(new Error('Recovered ' + valid.length + ' readable versions from damaged version history.' +
        (unreadable ? ' Unreadable records: ' + unreadable + '.' : '')))
    }
    if (damaged || retain(valid, this.sizes, Date.now()).length !== valid.length) await this.commit(valid)
    else await this.collectUnused(this.entries)
    this.loaded = true
  }

  private run<T>(work: () => Promise<T>) {
    const result = this.queue.then(async () => { await this.load(); return work() })
    this.queue = result.catch(() => {})
    return result
  }
  list() { return this.run(async () => [...this.entries]) }
  private find(id: string) {
    const v = this.entries.find(v => v.id === id)
    if (!v) throw new Error('This version is no longer available.')
    return v
  }

  private async commit(entries: Version[], updated?: Version) {
    const kept = retain(entries, this.sizes, Date.now())
    if (updated && !kept.includes(updated)) throw new Error('Version history is full. Delete a named version to make room.')
    if (updated) await this.write('versions/' + updated.id + '.json', JSON.stringify(updated))
    await this.write('index.json', JSON.stringify(kept))
    this.entries = kept
    await this.collectUnused(kept)
  }

  private async collectUnused(kept: Version[]) {
    const manifests = new Set(kept.map(v => v.id + '.json'))
    for (const name of await this.names('versions')) if (!manifests.has(name) && /^[a-f0-9-]+\.json$/.test(name))
      await rm(await this.path('versions/' + name), { force: true })
    const referenced = new Set(kept.flatMap(v => Object.values(v.files)))
    for (const h of await this.names('blobs')) if (!referenced.has(h) && digest.safeParse(h).success) {
      await rm(await this.path('blobs/' + h), { force: true })
      this.sizes.delete(h)
    }
  }

  take(reason: VersionReason, collect: () => Promise<{ bytes: Map<string, Buffer>; slides: SlideStamp[] }>, name?: string) {
    return this.run(async () => {
      const { bytes, slides } = await collect()
      const files: Version['files'] = Object.create(null), assets: Version['assets'] = Object.create(null)
      const newBlobs = new Map<string, Buffer>()
      for (const path of [...bytes.keys()].sort()) {
        safePath.parse(path)
        await noLinks(this.deck, path)
        const data = bytes.get(path)!
        const h = await hash(data)
        if (sourceFile(path, data)) {
          files[path] = h
          if (!this.sizes.has(h)) newBlobs.set(h, data)
        } else assets[path] = { size: data.length, hash: h }
      }
      const fileKey = JSON.stringify(files), assetKey = JSON.stringify(assets)
      const same = this.entries.find(v => JSON.stringify(v.files) === fileKey && JSON.stringify(v.assets) === assetKey)
      const label = cleanName(name) ?? same?.name
      const recordReason = reason === 'manual' || reason === 'claude' || reason === 'restore' || reason === 'external'
      if (same && same === this.entries[0] && same.name === label && (!recordReason || same.reason === reason)) return same
      const entry: Version = { id: same?.id ?? randomUUID(), time: Date.now(), reason, name: label,
        files, assets, slides, slideCount: slides.length }
      const next = [entry, ...this.entries.filter(v => v !== same)]
      // Check capacity before allocating blobs, including the case where named versions fill the store.
      const sizes = new Map(this.sizes)
      for (const [h, data] of newBlobs) sizes.set(h, data.length)
      if (!retain(next, sizes, entry.time).includes(entry)) throw new Error('Version history is full. Delete a named version to make room.')
      for (const [h, data] of newBlobs) {
        await this.write('blobs/' + h, data)
        this.sizes.set(h, data.length)
      }
      await this.commit(next, entry)
      return entry
    })
  }

  rename(id: string, name: string) {
    return this.run(async () => {
      const entry = { ...this.find(id), name: cleanName(name) }
      await this.commit(this.entries.map(v => v.id === id ? entry : v), entry)
    })
  }
  delete(id: string) {
    return this.run(async () => { const old = this.find(id); await this.commit(this.entries.filter(v => v !== old)) })
  }
  read(id: string) {
    return this.run(async () => {
      const version = this.find(id)
      const bytes = new Map<string, Buffer>()
      for (const [path, h] of Object.entries(version.files)) {
        const data = await readFile(await this.path('blobs/' + h))
        if (await hash(data) !== h || !sourceFile(path, data)) throw new Error('Damaged version file: ' + path)
        bytes.set(path, data)
      }
      return { version, bytes }
    })
  }
}
