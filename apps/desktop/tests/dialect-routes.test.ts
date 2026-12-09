import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DeckDoc } from '@slidewright/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { loadDialects } from '../src/main/dialects/loader'
import { DeckSession } from '../src/main/session'
import { exportCommands } from '../src/main/features/export'
import { withPrintWindow } from '../src/main/features/export/render'
import { claudeFeature } from '../src/main/features/claude'
import { actionUnavailable } from '../src/shared/claude'
import { defaultOptions } from '../src/shared/export'
import { routesAvailable } from '../src/shared/routes'
import { sample } from './fixtures/routes-plugin/index.mjs'

const loaded = vi.hoisted(() => ({ urls: [] as string[] }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
  shell: { showItemInFolder: vi.fn() },
  BrowserWindow: class {
    webContents = { debugger: { attach() {}, sendCommand: async () => ({}) }, executeJavaScript: async () => [] }
    async loadURL(url: string) { loaded.urls.push(url) }
    once() {}
    isDestroyed() { return false }
    destroy() {}
  }
}))
vi.mock('../src/main/features/export/render', async importActual => ({
  ...await importActual<typeof import('../src/main/features/export/render')>(),
  withPrintWindow: vi.fn((_parent, _id, _size, _pages, _options, work) => work({}, [], (capture: Promise<unknown>) => capture)),
  printPdf: vi.fn(async () => Buffer.from('%PDF-1.7'))
}))
vi.mock('../src/main/features/claude/preview', () => ({
  renderSlides: async (_session: unknown, work: { dir: string }, ids: string[]) => {
    const doc = DeckDoc.parse(await readFile(join(work.dir, 'talk.html'), 'utf8'))
    return ids.map(id => ({ file: id + '.png', bytes: Buffer.from(doc.slideHtml(id)), overflow: false }))
  },
  contactSheet: async () => ({ file: 'shots/contact-sheet.png', bytes: Buffer.from('sheet') })
}))

const fixtures = resolve('tests/fixtures')
let root: string, dir: string, session: DeckSession
const disk = (name: string) => readFile(join(dir, name), 'utf8')
const exports = () => exportCommands(() => ({} as BrowserWindow), () => session, () => {})

async function open(plugin: 'routes-plugin' | 'reload-plugin', files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text)
  const { dialects } = await loadDialects([], root, [join(fixtures, plugin)], dir)
  session = await DeckSession.open(dir, { templates: '', dialects })
  return session
}
const openRoutes = () => open('routes-plugin', sample)
const openPlain = () => open('reload-plugin', { 'content.html': sample['talk.html'], 'notes.txt': '' })

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'sw-dialect-routes-')))
  dir = join(root, 'deck')
  await mkdir(dir)
})
afterEach(async () => {
  await session?.close()
  await rm(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it('publishes the plug-in route list and membership, and edits, duplicates and deletes routes with undo', async () => {
  await openRoutes()
  expect(routesAvailable(session.state)).toBe(true)
  expect(session.state.manifest.routes).toEqual([{ id: 'brief', title: 'Brief tour', targetMinutes: 10 }])
  expect(session.doc.slide('demo')?.excludedRoutes).toEqual(['brief'])

  const id = await session.editRoute({ type: 'save', title: 'Harbour walk', targetMinutes: 5 })
  await session.editRoute({ type: 'exclude', id, slides: ['weather'], exclude: true })
  const copy = await session.editRoute({ type: 'duplicate', id: 'brief' })
  await session.editRoute({ type: 'save', id: 'brief', title: 'Brief tour' })
  await session.flush()

  expect(id).toBe('harbour-walk')
  expect(JSON.parse(await disk('cuts.json'))).toEqual([{ id: 'brief', title: 'Brief tour' },
    { id, title: 'Harbour walk', targetMinutes: 5 }, { id: copy, title: 'Brief tour copy', targetMinutes: 10 }])
  expect(await disk('talk.html')).toBe(sample['talk.html']
    .replace('data-exclude-routes="brief"', 'data-exclude-routes="brief ' + copy + '"')
    .replace('data-id="weather"', 'data-id="weather" data-exclude-routes="' + id + '"'))
  const before = session.snapshot()
  expect(await session.editRoute({ type: 'delete', id: 'brief' })).toBe('')
  await session.flush()
  expect(session.state.manifest.routes?.map(r => r.id)).toEqual([id, copy])
  expect(session.doc.slide('demo')?.excludedRoutes).toEqual([copy])
  expect(await disk('talk.html')).toContain('<a href="#" data-route="">Short version</a>')
  await session.travel(false)
  await session.flush()
  expect(await disk('cuts.json')).toBe(before.get('cuts.json')!.toString())
  expect(await disk('talk.html')).toBe(before.get('talk.html')!.toString())
  for (let i = 0; i < 4; i++) await session.travel(false)
  await session.flush()
  expect(await disk('cuts.json')).toBe(sample['cuts.json'])
  expect(await disk('talk.html')).toBe(sample['talk.html'])
})

it('keeps only the routes the destination deck defines when slides are pasted', async () => {
  const pasted = '<section class="slide" data-id="tide" data-exclude-routes="brief ghost"><a href="#" data-route="ghost">Go</a></section>'
  await openRoutes()

  await session.insert([pasted], 1, 'Paste slides')

  expect(session.doc.slideHtml('tide')).toBe('<section class="slide" data-id="tide" data-exclude-routes="brief"><a href="#" data-route="">Go</a></section>')
})

it('rejects a plug-in route list that breaks the deck.json rules', async () => {
  const files = { ...sample, 'cuts.json': '[{ "id": "brief", "title": "A" }, { "id": "brief", "title": "B" }]' }

  await expect(open('routes-plugin', files)).rejects.toThrow('Invalid routes returned by the dialect.')
})

it('leaves a dialect without the routes member exactly as before', async () => {
  const pasted = '<section class="slide" data-id="tide" data-exclude-routes="ghost"><a href="#" data-route="ghost">Go</a></section>'
  await openPlain()

  await session.insert([pasted], 1, 'Paste slides')

  expect(routesAvailable(session.state)).toBe(false)
  expect(session.state.dialect).not.toHaveProperty('routes')
  expect(session.state.manifest.routes).toBeUndefined()
  expect(session.doc.slideHtml('tide')).toBe(pasted)
  await expect(session.editRoute({ type: 'save', title: 'Short' })).rejects.toThrow("This deck's format has no routes.")
  expect(actionUnavailable(session.state, { kind: 'deck' }, 'shorter')).toBe("This deck's format has no routes.")
  const api = exports()
  const { dialog } = await import('electron')
  vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: join(root, 'talk.pdf') })
  await api.chooseExportDestination(session.id, 'pdf')
  await expect(api.runExport(session.id, { ...defaultOptions, route: 'brief' })).rejects.toThrow('Unknown export route.')
})

it('exports the chosen route through the plug-in: pages on the route and single-file HTML that opens on it', async () => {
  await openRoutes()
  const api = exports()
  const { dialog } = await import('electron')
  vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: join(root, 'talk.pdf') })
  await api.chooseExportDestination(session.id, 'pdf')

  await expect(api.runExport(session.id, { ...defaultOptions, route: 'ghost' })).rejects.toThrow('Unknown export route.')
  const result = await api.runExport(session.id, { ...defaultOptions, route: 'brief' })

  expect(result).toMatchObject({ status: 'done' })
  const [, , , pages, options, , runtime] = vi.mocked(withPrintWindow).mock.lastCall!
  expect(pages.map(page => page.id)).toEqual(['welcome', 'lamp', 'weather', 'close'])
  expect(options.route).toBe('brief')
  expect(runtime).toBeDefined()
  vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: join(root, 'talk.html') })
  await api.chooseExportDestination(session.id, 'html')
  await api.runExport(session.id, { ...defaultOptions, format: 'html', route: 'brief' })
  expect(await readFile(join(root, 'talk.html'), 'utf8')).toContain('<main class="deck" data-width="960" data-height="540" data-route="brief">')
})

it('loads the plug-in page for picture export with the route in the address', async () => {
  const { withPrintWindow: actual } = await vi.importActual<typeof import('../src/main/features/export/render')>('../src/main/features/export/render')
  const options = { ...defaultOptions, route: 'brief' }

  await actual({} as BrowserWindow, 'deck-1', { width: 960, height: 540 }, [], options, async () => 'done', { slides: [] })
  await actual({} as BrowserWindow, 'deck-1', { width: 960, height: 540 }, [], options, async () => 'done')

  expect(loaded.urls).toContain('deck://deck-1/__page?mode=edit&route=brief')
  expect(loaded.urls).toContain('deck://deck-1/__page?mode=print&control=capture&route=brief')
})

it('proposes a shorter cut through the plug-in and accepts its route list and exclusion in one undo', async () => {
  await openRoutes()
  const feature = claudeFeature(() => session, resolve('../../packages'), () => {})
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', JSON.stringify({ turns: [{ contains: 'Choose a 20 minute cut', summary: JSON.stringify({
    title: 'Quick tour', omit: [{ id: 'weather', reason: 'The log repeats the lamp slide.' }] }) }] }))
  expect(actionUnavailable(session.state, { kind: 'deck' }, 'shorter')).toBeUndefined()
  try {
    const review = await feature.requests.claudeAsk(session.id, '20', { kind: 'deck' }, undefined, 'shorter')
    expect(review.parts.find(p => p.slide === 'weather')?.description).toBe('Leave out · The log repeats the lamp slide.')
    expect(review.parts.map(p => p.key)).toContain('file/cuts.json')
    await feature.requests.claudeAccept(session.id, review.version, review.parts.map(p => p.key), {})
    await session.flush()

    expect(session.state.manifest.routes?.at(-1)).toEqual({ id: 'cut-20', title: 'Quick tour', targetMinutes: 20 })
    expect(await disk('talk.html')).toBe(sample['talk.html'].replace('data-id="weather"', 'data-id="weather" data-exclude-routes="cut-20"'))
    await session.travel(false)
    await session.flush()
    expect(await disk('talk.html')).toBe(sample['talk.html'])
    expect(await disk('cuts.json')).toBe(sample['cuts.json'])
  } finally { await feature.close() }
})
