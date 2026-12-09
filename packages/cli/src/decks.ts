import { randomUUID } from 'node:crypto'
import { mkdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { assemble, DeckDoc, type DeckFiles } from '@slidewright/core'
import runtimeCss from '@slidewright/runtime/src/runtime.css?raw'
import runtimeJs from '@slidewright/runtime/src/runtime.js?raw'
import defaultThemeCss from '@slidewright/runtime/themes/default/theme.css?raw'
import templates from '@slidewright/runtime/themes/default/templates.html?raw'

export async function shareHtml(files: DeckFiles, stripNotes = true, present = true, route?: string) {
  return assemble(files, { assets: 'inline', stripHidden: true, route, stripNotes, mode: present ? 'present' : 'print' },
    { runtimeCss, runtimeJs, defaultThemeCss })
}

export async function createStarter(folder: string, title: string) {
  if (!title.trim()) throw new Error('Enter a deck title.')
  const theme = DeckDoc.parse(templates)
  const slides = theme.slideHtml('title-slide') + '\n\n' + theme.slideHtml('body-slide') + '\n'
  const manifest = JSON.stringify({ format: 'slidewright/1', title, theme: 'default' }, null, 2)
  await mkdir(folder)
  try {
    await writeFile(join(folder, 'deck.json'), manifest + '\n')
    await writeFile(join(folder, 'slides.html'), slides)
    await writeFile(join(folder, 'deck.css'), '')
    await writeFile(join(folder, '.gitignore'), '.slidewright/\n')
    await mkdir(join(folder, 'assets'))
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    throw error
  }
}

export async function writeExportFile(deckDir: string, destination: string, content: string | Buffer) {
  const root = await realpath(deckDir)
  const folder = await realpath(dirname(resolve(destination)))
  const target = join(folder, basename(destination))
  const inputs = ['slides.html', 'deck.json', 'deck.js', 'deck.css'].map(name => join(root, name))
  const info = async (file: string) => stat(file).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
  const existing = await info(target)
  // Check file identity too, including case-insensitive names and aliases on macOS.
  const sources = existing ? await Promise.all(inputs.map(info)) : []
  if (inputs.includes(target) || sources.some(file => file && file.dev === existing?.dev && file.ino === existing?.ino)) {
    throw new Error('Choose an output file separate from the deck source.')
  }
  const temp = join(folder, '.slidewright-' + randomUUID() + '.tmp')
  try {
    await writeFile(temp, content, { flag: 'wx', mode: existing?.mode })
    await rename(temp, target)
  } finally { await rm(temp, { force: true }) }
  return target
}

export { importMarkdown } from './import/markdown'
export { importPptx } from './import/pptx'
export { exportPptx } from './import/export'
export { importPdf, pdfDeckBuilder } from './import/pdf'
export type { PdfPage, PdfTextItem } from './import/pdf'
export { importDeckFile, publishImportedDeck } from './import/file'
export { formatImportReport } from './import/deck'
export type { ImportedDeck, ImportIssue } from './import/deck'
