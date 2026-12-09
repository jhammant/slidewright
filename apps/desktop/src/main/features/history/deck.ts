import { readFile, stat } from 'node:fs/promises'
import { DeckDoc, type DeckFiles } from '@slidewright/core'
import type { DeckSession } from '../../session'
import { memoryFiles } from '../../dialects/files'
import type { DialectDeck } from '../../../shared/dialect'
import type { VersionInfo, VersionReason } from '../../../shared/history'
import { missing } from '../../files'
import { compareSlides, stampSlides, summary } from './slides'
import { noLinks, sourceFile, VersionStore } from './store'

const inventory = async (deck: DialectDeck) => [...new Set([...(await deck.copyFiles?.() ?? deck.slides.watch), ...(deck.stylesheet ? [deck.stylesheet] : [])])]

export class DeckVersions {
  readonly store: VersionStore
  private generation = 0
  private saved = -1
  private pending = false
  private warned = false
  private timer?: ReturnType<typeof setInterval>
  constructor(private session: DeckSession, private report: (error: Error) => void) {
    this.store = new VersionStore(session.dir, report)
  }
  private reportOnce(error: unknown) {
    if (this.warned) return
    this.warned = true
    this.report(new Error('Could not save version history. ' + String(error)))
  }
  async start() {
    await this.take('open').catch(error => this.reportOnce(error))
    const testInterval = Number(process.env.SLIDEWRIGHT_TEST_HISTORY_INTERVAL_MS)
    this.timer = setInterval(() => {
      if (this.pending || this.saved === this.generation) return
      this.pending = true
      void this.take('interval').catch(error => this.reportOnce(error)).finally(() => { this.pending = false })
    }, Number.isSafeInteger(testInterval) && testInterval > 0 ? testInterval : 300_000)
    this.timer.unref()
  }
  changed() { this.generation++ }
  async close() {
    clearInterval(this.timer)
    if (this.saved !== this.generation) await this.take('close').catch(error => this.reportOnce(error))
    await this.store.list().catch(error => this.reportOnce(error))
  }
  beforeExternal() { return this.take('external').catch(error => this.reportOnce(error)) }

  async take(reason: VersionReason, name?: string) {
    // Session publishes new maps and documents for edits. Hold this generation even while a subsequent edit lands.
    const { deck, doc, state, files } = this.session
    const bytes = this.session.snapshot()
    const generation = this.generation
    const entry = await this.store.take(reason, async () => {
      const owned = new Map<string, Buffer>()
      for (const path of await inventory(deck)) {
        if (path.split('/').some(p => p.startsWith('.'))) continue
        const data = bytes.get(path)
        if (data) owned.set(path, data)
        else if (reason !== 'external' && await files.exists(path)) owned.set(path, Buffer.from(await files.readBytes(path)))
      }
      return { bytes: owned, slides: stampSlides(doc, state.slides) }
    }, name)
    this.saved = generation
    return entry
  }
  async list(): Promise<VersionInfo[]> {
    const entries = await this.store.list()
    const now = stampSlides(this.session.doc, this.session.state.slides)
    return entries.map(({ id, time, reason, name, slideCount, slides }) => ({
      id, time, reason, name, slideCount, summary: summary(compareSlides(slides, now))
    }))
  }

  private async assetExists(path: string) {
    try { return (await stat(await noLinks(this.session.dir, path))).isFile() }
    catch (error) { if (missing(error)) return false; throw error }
  }

  private async loadVersion(id: string) {
    const { version, bytes } = await this.store.read(id)
    const text = memoryFiles(bytes)
    // Historical source comes only from blobs. Media are the live files named in this version.
    const asset = (path: string) => Object.hasOwn(version.assets, path)
    const readBytes = async (path: string) => asset(path)
      ? readFile(await noLinks(this.session.dir, path)) : text.readBytes(path)
    const files: DeckFiles = { ...text, readBytes, read: async path => Buffer.from(await readBytes(path)).toString(),
      exists: async path => asset(path) ? this.assetExists(path) : bytes.has(path),
      list: async folder => [...bytes.keys(), ...Object.keys(version.assets)].filter(p => !folder || folder === '.' || p.startsWith(folder + '/')),
      write: async () => { throw new Error('Version previews are read-only.') } }
    const adapter = await this.session.openCopy(files, this.session.dir)
    const allowed = new Set(await inventory(adapter))
    for (const path of bytes.keys()) {
      if (!allowed.has(path)) throw new Error('File outside the version’s deck inventory: ' + path)
    }
    const doc = DeckDoc.parse(await adapter.slides.read())
    return { version, bytes, files, adapter, doc }
  }
  private preview?: { id: string; value: ReturnType<DeckVersions['loadVersion']> }
  clearPreview() { this.preview = undefined }
  select(id: string) {
    this.preview = { id, value: this.loadVersion(id) }
    return this.preview.value
  }
  previewFor(id: string) { return this.preview?.id === id ? this.preview.value : undefined }

  async prepareRestore(id: string) {
    const target = await this.loadVersion(id)
    const missingAssets: string[] = []
    for (const path of Object.keys(target.version.assets)) {
      if (!await this.assetExists(path)) missingAssets.push(path)
    }
    return { ...target, missingAssets }
  }

  async restoredFiles(target: Awaited<ReturnType<DeckVersions['prepareRestore']>>) {
    const result = this.session.snapshot()
    const current = new Set(await inventory(this.session.deck))
    for (const path of new Set([...current, ...target.bytes.keys()])) {
      if (path.split('/').some(p => p.startsWith('.'))) continue
      const stored = target.bytes.get(path)
      const live = result.get(path)
      if (Object.hasOwn(target.version.assets, path) || (live && !sourceFile(path, live))) {
        if (stored) throw new Error('An asset now occupies ' + path)
        continue
      }
      await noLinks(this.session.dir, path)
      if (stored) {
        if (!live && await this.session.files.exists(path)) {
          // A previously referenced script can still be on disk. Leave identical bytes in place
          // so travelling back into older undo entries cannot delete the untracked file.
          if (stored.equals(await this.session.files.readBytes(path))) continue
          throw new Error('A different file outside the current deck already exists at ' + path)
        }
        result.set(path, stored)
      } else if (current.has(path)) result.delete(path)
    }
    return result
  }
}
