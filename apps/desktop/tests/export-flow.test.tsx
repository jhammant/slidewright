// @vitest-environment happy-dom
import { DeckDoc } from '@slidewright/core'
import { importPptx } from 'slidewright/decks'
import { pixel } from '../../../packages/cli/test/powerpoint-fixture'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { exportCommands } from '../src/main/features/export'
import { withPrintWindow } from '../src/main/features/export/render'
import { ExportSheet } from '../src/renderer/features/export/ExportSheet'
import { defaultOptions } from '../src/shared/export'
import { dialog, shell, type BrowserWindow } from 'electron'
import { copySample } from '../../../examples/copy-sample'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
  shell: { showItemInFolder: vi.fn() } }))
vi.mock('../src/main/features/export/render', async importActual => ({
  ...await importActual<typeof import('../src/main/features/export/render')>(),
  withPrintWindow: vi.fn((_parent, _id, _size, _pages, _options, work) => work({ executeJavaScript: (source: string) => window.eval(source) }, ['welcome'], (capture: Promise<unknown>) => capture)),
  printPdf: vi.fn(), capturePng: vi.fn(() => pixel())
}))

let temp: string
let folder: string
let file: string
let session: DeckSession
const commands = () => exportCommands(() => ({} as BrowserWindow), () => session, () => {})

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'sw-export-'))
  folder = join(temp, 'deck')
  file = join(temp, 'portable.html')
  await copySample(folder)
  vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file })
  vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [temp] })
})
afterEach(async () => {
  cleanup()
  await session?.close()
  await rm(temp, { recursive: true, force: true })
  vi.clearAllMocks()
})

it('shows warnings before writing, exports after acknowledgement and remembers the options in that deck', async () => {
  const template = resolve('../../packages/runtime/themes/default/templates.html')
  const source = (await readFile(join(folder, 'slides.html'), 'utf8')).replace('data-s="1"', 'data-s="0"')
  await writeFile(join(folder, 'slides.html'), source)
  session = await DeckSession.open(folder, { templates: template })
  const api = commands()
  Object.defineProperty(window, 'slidewright', { configurable: true, value: { ...api, on: () => () => {} } })
  render(<ExportSheet id={session.id} initial={{ ...defaultOptions, format: 'html' }} />)
  fireEvent.click(screen.getByLabelText('Start in present mode'))
  fireEvent.click(screen.getByRole('button', { name: 'Choose file…' }))
  await screen.findByText(file)
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))

  await screen.findByText(/Content extends beyond the slide/)
  expect(screen.getByText(/Steps start at 1/)).toBeTruthy()
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  fireEvent.click(screen.getByRole('button', { name: 'Continue export' }))

  fireEvent.click(await screen.findByRole('button', { name: 'Reveal in Finder' }))
  expect(shell.showItemInFolder).toHaveBeenCalledWith(file)
  expect(await readFile(file, 'utf8')).toContain('data-mode="print"')
  expect(await commands().exportOptions(session.id)).toEqual({ ...defaultOptions, format: 'html', present: false })
  expect(await readFile(join(folder, 'slides.html'), 'utf8')).toBe(source)
})

it.each(['pdf', 'html', 'png', 'pptx'] as const)('blocks %s on lint errors before opening a print window', async format => {
  await rm(join(folder, 'assets/inlet.svg'))
  session = await DeckSession.open(folder, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
  const api = commands()
  await api.chooseExportDestination(session.id, format)

  const result = await api.runExport(session.id, { ...defaultOptions, format })

  expect(result).toMatchObject({ status: 'review', errors: [expect.stringContaining('[inlet] Missing local asset assets/inlet.svg')] })
  expect(withPrintWindow).not.toHaveBeenCalled()
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reads one saved revision when an edit is queued during export', async () => {
  session = await DeckSession.open(folder, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
  const source = session.doc.source
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const read = session.withSavedSource(async () => {
    await waiting
    return session.files.read('slides.html')
  })
  const edit = session.apply({ type: 'setText', ref: { slide: 'welcome', k: 'title' }, text: 'Changed' }, 'Edit title')

  release()
  const exported = await read
  await edit

  expect(exported).toBe(source)
  expect(session.doc.source).toContain('>Changed</h1>')
})

it.each([true, false])('publishes PowerPoint build pictures with speaker notes set to %s', async speakerNotes => {
  session = await DeckSession.open(folder, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
  const api = commands()
  file = join(temp, 'walk.pptx')
  vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: file })
  await api.chooseExportDestination(session.id, 'pptx')
  const options = { ...defaultOptions, format: 'pptx' as const, builds: true, speakerNotes }

  const review = await api.runExport(session.id, options)
  expect(review.status).toBe('review')
  const result = await api.runExport(session.id, options, review.status === 'review' ? review.warnings : [])

  expect(result).toEqual({ status: 'done', destination: file })
  const deck = importPptx(await readFile(file))
  const slides = DeckDoc.parse(deck.slidesHtml).slides()
  expect(deck.report).toEqual([])
  expect(slides).toHaveLength(12)
  expect(slides[0]!.notes).toBe(speakerNotes ? session.state.slides[0]!.notes : '')
  expect(slides.slice(5, 9).every(s => s.notes === slides[5]!.notes)).toBe(true)
})
