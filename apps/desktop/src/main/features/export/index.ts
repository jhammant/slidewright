import { app, dialog, shell, type BrowserWindow } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { exportPptx, writeExportFile } from 'slidewright/decks'
import type { DeckSession } from '../../session'
import { atomicWrite, confined, missing } from '../../files'
import { readRuntimeSteps, thumbnailWindow } from '../../thumbs'
import type { ExportFormat, ExportOptions, ExportResult } from '../../../shared/export'
import type { Requests } from '../../../shared/ipc'
import { routesAvailable } from '../../../shared/routes'
import { optionSchema, overflowWarnings, pagePlan, pngName, savedOptions, selectPages } from './plan'
import { capturePng, plainNotes, printPdf, withPrintWindow } from './render'
import { existingPngs, writePngs } from './png'

const settings = '.slidewright/export.json'
type ExportAPI = Pick<Requests, 'exportOptions' | 'chooseExportDestination' | 'runExport' | 'revealExport'>

async function exportDeck(session: DeckSession, editor: BrowserWindow, options: ExportOptions, destination: string,
  acknowledged: string[], progress: (message: string) => void): Promise<ExportResult> {
  const { manifest } = session.state
  if (options.route && (!routesAvailable(session.state) || !manifest.routes?.some(r => r.id === options.route))) throw new Error('Unknown export route.')
  const errors: string[] = []
  const warnings: string[] = []
  if (options.format === 'html' && !session.deck.exportHtml) throw new Error('This dialect cannot package a single-file HTML export.')
  const output = await stat(destination).catch(error => { if (!missing(error)) throw error })
  if (output?.isFile()) {
    for (const path of session.snapshot().keys()) {
      const input = await stat(await confined(session.dir, path))
      if (input.dev === output.dev && input.ino === output.ino) throw new Error('Choose a destination separate from the deck source.')
    }
  }
  for (const issue of session.state.issues) {
    const details = issue.file + ':' + (issue.line ?? 1) + (issue.slide ? ' [' + issue.slide + '] ' : ' ') + issue.message
    const list = issue.severity === 'error' ? errors : warnings
    list.push(details)
  }
  if (errors.length) return { status: 'review', errors, warnings }
  if ((options.format === 'pdf' || options.format === 'pptx') && options.builds && session.deck.capabilities.steps === 'readonly' && !session.deck.stepInfo) {
    const window = thumbnailWindow(editor.webContents.session)
    try {
      await window.loadURL('deck://' + session.id + '/__page?mode=edit')
      const { slides, reload } = session.state
      const counts = await readRuntimeSteps(window, slides.map(slide => slide.id))
      slides.forEach((slide, i) => session.runtimeSteps(reload, slide.id, counts[i]!))
    } finally { window.destroy() }
  }
  const { slides } = session.state
  const pages = pagePlan(slides, options)
  const { pageRanges, selected } = selectPages(pages, options.format === 'pdf' ? options.pageRange : '')
  const included = new Set(selected.map(page => page.id))
  const size = manifest.size!
  progress('Checking slide bounds and loading media…')
  return withPrintWindow(editor, session.id, size, pages, options, async (wc, overflow, untilClosed) => {
    warnings.push(...overflowWarnings(overflow.filter(id => included.has(id)), slides))
    const names = options.format === 'png' ? pages.map((p, i) => pngName(i, pages.length, p.id)) : []
    const replacements = await existingPngs(destination, names)
    if (replacements.length) {
      const owned = new Set(await Promise.all([...session.snapshot().keys()].map(p => confined(session.dir, p))))
      for (const name of replacements) if (owned.has(await confined(destination, name))) throw new Error('Choose a folder separate from deck images.')
    }
    if (replacements.length) warnings.push('Replace existing images: ' + replacements.join(', '))
    if (warnings.some(message => !acknowledged.includes(message))) return { status: 'review', errors, warnings }
    progress('Writing ' + options.format.toUpperCase() + '…')
    if (options.format === 'png') {
      await writePngs(destination, names, replacements, i => {
        progress(`Saving image ${i + 1} of ${pages.length}…`)
        return untilClosed(capturePng(wc, i, size, options.scale))
      })
    } else if (options.format === 'pptx') {
      const notes = options.speakerNotes
        ? await plainNotes(wc, slides, session.deck.notes?.format)
        : new Map<string, string>()
      const pictures = []
      for (const [i, page] of pages.entries()) {
        progress(`Saving slide ${i + 1} of ${pages.length}…`)
        pictures.push({ png: await untilClosed(capturePng(wc, i, size, 1)), notes: notes.get(page.id) ?? '' })
      }
      const bytes = exportPptx({ title: manifest.title, size, slides: pictures })
      await writeExportFile(session.dir, destination, Buffer.from(bytes))
    } else {
      const content = options.format === 'pdf' ? await untilClosed(printPdf(wc, size, selected.length, pageRanges))
        : await session.deck.exportHtml!({ stripNotes: options.stripNotes, present: options.present, ...(options.route && { route: options.route }) })
      await writeExportFile(session.dir, destination, content)
    }
    return { status: 'done', destination }
  }, session.dialect.id !== 'slidewright' ? { slides, notesFormat: session.deck.notes?.format } : undefined)
}

export function exportCommands(editor: () => BrowserWindow, current: () => DeckSession,
  progress: (deckId: string, message: string) => void): ExportAPI {
  let chosen: { deckId: string; format: ExportFormat; path: string } | undefined
  let last: { deckId: string; path: string } | undefined
  let running = false
  function deck(id: string) {
    const session = current()
    if (session.id !== id) throw new Error('The open deck has changed.')
    return session
  }
  return {
    async exportOptions(id) {
      const path = await confined(deck(id).dir, settings)
      try { return savedOptions(JSON.parse(await readFile(path, 'utf8'))) }
      catch (error) { if (missing(error) || error instanceof SyntaxError) return savedOptions({}); throw error }
    },
    async chooseExportDestination(id, format) {
      const session = deck(id)
      if (!['pdf', 'html', 'png', 'pptx'].includes(format)) throw new Error('Unknown export format.')
      let path: string | undefined
      if (format === 'png') {
        const result = await dialog.showOpenDialog(editor(), { title: 'Choose a folder for slide images',
          properties: ['openDirectory', 'createDirectory'] })
        if (!result.canceled) path = result.filePaths[0]
      } else {
        const title = session.state.manifest.title.replace(/[/\\:*?"<>|\x00-\x1f]/g, '-')
        const result = await dialog.showSaveDialog(editor(), { title: 'Export ' + format.toUpperCase(),
          defaultPath: join(app.getPath('documents'), title + '.' + format),
          filters: [{ name: format.toUpperCase(), extensions: [format] }] })
        if (!result.canceled) path = result.filePath
      }
      if (path) chosen = { deckId: id, format, path }
      return path ?? null
    },
    async runExport(id, raw, acknowledged = []): Promise<ExportResult> {
      const session = deck(id)
      const options = optionSchema.parse(raw)
      if (running) throw new Error('Another export is in progress.')
      if (chosen?.deckId !== id || chosen.format !== options.format) throw new Error('Choose an export destination.')
      const destination = chosen.path
      running = true
      try {
        progress(id, 'Checking deck…')
        const result = await session.withSavedSource(() => exportDeck(session, editor(), options, destination,
          acknowledged, message => progress(id, message)))
        if (result.status === 'done') {
          last = { deckId: id, path: destination }
          try {
            await atomicWrite(session.dir, settings, JSON.stringify(options, null, 2) + '\n')
          } catch {
            result.message = 'Exported successfully. Could not save export options in the deck folder.'
          }
        }
        return result
      } finally { running = false }
    },
    async revealExport(id) {
      deck(id)
      if (last?.deckId === id) shell.showItemInFolder(last.path)
    }
  }
}
