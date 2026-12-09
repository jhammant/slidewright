import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, relative, sep } from 'node:path'
import { DeckDoc } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import type { Dialect } from '../shared/dialect'

type OpenTarget = { kind: 'deck'; folder: string; html?: string } | { kind: 'import'; file: string }

export async function openTarget(path: string, dialects: (folder: string) => Promise<Dialect[]>,
  openFolders: string[] = [], home = homedir()): Promise<OpenTarget> {
  if (!isAbsolute(path) || path.includes('\0')) throw new Error('Choose an absolute file or folder path.')
  const file = await realpath(path)
  const info = await stat(file)
  if (info.isDirectory()) return { kind: 'deck', folder: file }
  const extension = extname(file).toLowerCase()
  if (info.isFile() && ['.pdf', '.pptx', '.md', '.markdown'].includes(extension)) return { kind: 'import', file }
  if (info.isFile() && ['.htm', '.html'].includes(extension)) {
    const inDeck = (folder: string): OpenTarget => ({ kind: 'deck', folder, html: relative(folder, file).split(sep).join('/') })
    const open = new Set(openFolders)
    for (let folder = dirname(file); ; folder = dirname(folder)) {
      if (open.has(folder)) return inDeck(folder)
      if (folder === dirname(folder)) break
    }
    const homeFolder = await realpath(home).catch(() => home)
    let folder = dirname(file)
    for (let level = 1; level <= 4 && folder !== homeFolder && folder !== dirname(folder); level++) {
      const files = nodeFiles(folder)
      for (const dialect of await dialects(folder)) {
        // A plug-in may throw when its own metadata is missing. Give the other probes a turn.
        try { if (await dialect.detect(files, { path: folder })) return inDeck(folder) }
        catch { continue }
      }
      folder = dirname(folder)
    }
    throw new Error('This HTML file is outside a recognized deck. Use File > Import… to import Markdown, PowerPoint or PDF.')
  }
  throw new Error('Choose a deck folder, deck HTML, Markdown, PowerPoint or PDF file.')
}

/** The dialect watch list identifies slide sources. A multi-slide source has no single destination. */
export function slideFromSource(file: string, source: string, ids: string[]) {
  const slides = DeckDoc.parse(source).slides()
  if (slides.length > 1) return
  const id = slides[0]?.id
  if (id && ids.includes(id)) return id
  const stem = basename(file, extname(file))
  if (!['index', 'slides'].includes(stem.toLowerCase()) && ids.includes(stem)) return stem
}
