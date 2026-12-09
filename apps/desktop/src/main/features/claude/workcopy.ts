import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { DeckFiles } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { atomicWrite, confined, missing } from '../../files'
import type { DeckSession } from '../../session'
import { themeEntries, themeFolder } from '../../dialects/slidewright'

export interface Workcopy { dialect?: import('../../../shared/dialect').Dialect; id: string; dir: string; root: string; base: Map<string, Buffer> }

async function runStorage(deck: string, suffix = '') {
  const path = '.slidewright/ai' + suffix
  const dir = await confined(deck, path)
  if (dir !== resolve(await realpath(deck), path)) throw new Error('The AI working folder must be inside the deck without symbolic links.')
  return dir
}

export async function collectOldRuns(deck: string) {
  const parent = await runStorage(deck)
  const entries = await readdir(parent, { withFileTypes: true }).catch(error => { if (!missing(error)) throw error; return [] })
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(entry.name)) continue
    const path = join(parent, entry.name)
    if (Date.now() - (await lstat(path)).mtimeMs > 7 * 86400000) await rm(path, { recursive: true, force: true })
  }
}

export async function createWorkcopy(session: DeckSession): Promise<Workcopy> {
  if (!session.deck.copyFiles) throw new Error('This dialect cannot create a Claude working copy.')
  const base = await session.withSavedSource(async () => {
    const disk = nodeFiles(session.dir)
    const adapter = await session.openCopy(disk, session.dir)
    const snapshot = session.snapshot()
    const copy = new Map<string, Buffer>()
    for (const path of await adapter.copyFiles!()) {
      if (!path.split('/').some(part => part.startsWith('.'))) copy.set(path, snapshot.get(path) ?? Buffer.from(await disk.readBytes(path)))
    }
    return copy
  })
  await collectOldRuns(session.dir)
  const id = randomUUID()
  const root = await runStorage(session.dir, '/' + id)
  const dir = join(root, 'work')
  await mkdir(root, { recursive: true, mode: 0o700 })
  try {
    await mkdir(dir)
    for (const [path, bytes] of base) await atomicWrite(dir, path, bytes)
    return { id, root, dir, base, dialect: session.dialect }
  } catch (error) { await rm(root, { recursive: true, force: true }); throw error }
}

export const disposeWorkcopy = (work: Workcopy) => rm(work.root, { recursive: true, force: true })

export async function readWorkingFiles(work: Workcopy) {
  const files = nodeFiles(work.dir)
  if (work.dialect && work.dialect.id !== 'slidewright') {
    const deck = await work.dialect.open(files, { path: work.dir })
    const next = new Map<string, Buffer>()
    for (const path of new Set([...work.base.keys(), ...await deck.copyFiles?.() ?? []])) {
      if (!path.split('/').some(part => part.startsWith('.')) && await files.exists(path)) next.set(path, Buffer.from(await files.readBytes(path)))
    }
    return next
  }
  const folder = (name: string) => files.list(name).catch(error => { if (!missing(error)) throw error; return [] as string[] })
  // Claude may add or change blocks/<name>.js and .css alongside the slides.
  const entries = [...await folder('assets'), ...await folder('blocks')]
  let theme = 'default'
  try { theme = themeFolder(await files.read('deck.json')) } catch { /* The check reports a malformed manifest. */ }
  const themePaths = await themeEntries(files, theme)
  const next = new Map<string, Buffer>()
  for (const path of new Set([...work.base.keys(), 'deck.css', 'deck.js', ...entries, ...themePaths])) {
    if (path.split('/').some(part => part.startsWith('.'))) continue
    if (await files.exists(path)) next.set(path, Buffer.from(await files.readBytes(path)))
  }
  return next
}

export function snapshotFiles(map: Map<string, Buffer>): DeckFiles {
  const bytes = async (path: string) => {
    const value = map.get(path)
    if (!value) throw new Error('Missing deck file ' + path)
    return value
  }
  return { readBytes: bytes, read: async path => (await bytes(path)).toString(), exists: async path => map.has(path),
    list: async dir => [...map.keys()].filter(path => path.startsWith(dir + '/')),
    write: async () => { throw new Error('Snapshot is read only') } }
}
