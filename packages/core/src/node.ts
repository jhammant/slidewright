import { lstat, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { DeckFiles } from './types.js'

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR'
}

export function nodeFiles(dir: string): DeckFiles {
  const base = resolve(dir)
  async function pathFor(path: string) {
    if (isAbsolute(path) || /[\\\0]/.test(path) || /^[a-z]:/i.test(path)) throw new Error('Expected a relative deck path: ' + path)
    const root = await realpath(base)
    const outside = () => new Error('Path escapes the deck folder: ' + path)
    let current = root
    for (const part of path.split('/')) {
      if (!part || part === '.') continue
      current = resolve(current, part)
      const check = () => {
        const rel = relative(root, current)
        if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw outside()
      }
      check()
      let entry
      try { entry = await lstat(current) } catch (error) { if (!missing(error)) throw error }
      if (entry?.isSymbolicLink()) {
        // An existing dangling link is never treated as a new writable file.
        current = await realpath(current)
        check()
      }
    }
    return current
  }

  return {
    async read(path) { return readFile(await pathFor(path), 'utf8') },
    async readBytes(path) { return readFile(await pathFor(path)) },
    async write(path, content) { await writeFile(await pathFor(path), content) },
    async exists(path) {
      try { return (await stat(await pathFor(path))).isFile() }
      catch (error) { if (missing(error)) return false; throw error }
    },
    async list(dir) {
      const files: string[] = []
      async function visit(real: string, path: string, ancestors: Set<string>) {
        if (ancestors.has(real)) return
        const next = new Set([...ancestors, real])
        for (const name of await readdir(real)) {
          const child = path ? path + '/' + name : name
          const actual = await pathFor(child)
          const info = await stat(actual)
          if (info.isDirectory()) await visit(actual, child, next)
          else if (info.isFile()) files.push(child)
        }
      }
      const actual = await pathFor(dir)
      const path = relative(base, resolve(base, dir)).split(sep).join('/')
      await visit(actual, path, new Set())
      return files.sort()
    }
  }
}
