import type { DeckFiles } from '@slidewright/core'
import { missing } from '../files'

/** A transaction sees one revision. Only the owning session can publish its bytes. */
export function memoryFiles(map: Map<string, Buffer>, fallback?: { files: DeckFiles; tracked(path: string): boolean }): DeckFiles {
  const readBytes = async (path: string) => {
    const bytes = map.get(path)
    if (!bytes && fallback && !fallback.tracked(path)) return Buffer.from(await fallback.files.readBytes(path))
    if (!bytes) throw Object.assign(new Error('Missing deck file: ' + path), { code: 'ENOENT' })
    return Buffer.from(bytes)
  }
  return { readBytes, read: async path => (await readBytes(path)).toString(),
    exists: async path => map.has(path) || (!!fallback && !fallback.tracked(path) && await fallback.files.exists(path)),
    list: async folder => {
      const local = [...map.keys()].filter(path => !folder || folder === '.' || path.startsWith(folder + '/'))
      if (!fallback) return local
      const disk = await fallback.files.list(folder).catch(error => { if (!missing(error)) throw error; return [] })
      return [...new Set([...local, ...disk.filter(path => !fallback.tracked(path) && !path.split('/').some(p => p.startsWith('.')))])].sort()
    },
    write: async (path, content) => {
      if (!path || /[\\\0:]/.test(path) || path.split('/').some(part => !part || part.startsWith('.'))) throw new Error('Invalid deck file: ' + path)
      map.set(path, Buffer.from(content))
    } }
}
