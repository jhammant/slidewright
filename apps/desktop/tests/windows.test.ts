import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dialog, type BrowserWindow, type Rectangle } from 'electron'
import { DeckSession } from '../src/main/session'
import * as pdf from '../src/main/features/decks/pdf'
import { DocumentWindow } from '../src/main/document-window'
import { PresentationService } from '../src/main/features/present'
import { EmbedPermissions } from '../src/main/features/embeds/permissions'
import { slidewright } from '../src/main/dialects/slidewright'
import { WindowRegistry } from '../src/main/window-registry'
import { restoreWindow, saveOpenFolders, saveWindow, startupFolders } from '../src/main/window-state'
import { copySample } from '../../../examples/copy-sample'

const area = { x: 0, y: 0, width: 1600, height: 1000 }
const captures = vi.hoisted(() => vi.fn((_url: string) => new Promise<void>(() => {})))
let items: unknown[] = []
vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn() },
  ClipboardItem: class {
    constructor(private data: Record<string, string>) {}
    get types() { return Object.keys(this.data) }
    async getType(type: string) { return new Blob([this.data[type]!]) }
  },
  clipboard: { write: async (next: unknown[]) => { items = next }, read: async () => items },
  screen: { getDisplayMatching: () => ({ workArea: area }) },
  BrowserWindow: class {
    webContents = { setWindowOpenHandler: vi.fn() }
    loadURL = captures
    setContentSize = vi.fn()
    destroy = vi.fn()
    isDestroyed = () => false
  }
}))
let profile: string
beforeEach(async () => { profile = await mkdtemp(join(tmpdir(), 'sw-windows-')) })
afterEach(async () => { await rm(profile, { recursive: true, force: true }) })

it('resolves by sender and reuses only the focused empty window or an existing document', () => {
  const empty = { closing: false, folder: undefined }
  const a = { closing: false, folder: '/a' }
  const registry = new WindowRegistry<typeof a | typeof empty>()
  registry.add(9, empty)
  registry.add(11, a)

  expect(registry.get(9)).toBe(empty)
  expect(registry.get(12)).toBeUndefined()
  expect(registry.target('/b', empty)).toBe(empty)
  expect(registry.target('/a', empty)).toBe(a)
  expect(registry.target('/b', a)).toBeUndefined()
  registry.focus(9)
  expect(registry.last()).toBe(empty)
  empty.closing = true
  expect(registry.target('/b', empty)).toBeUndefined()
  expect(registry.last()).toBe(a)
  registry.remove(9)
  empty.closing = false
  expect(registry.target('/b', empty)).toBeUndefined()
})

function native(bounds: Rectangle) {
  const setBounds = vi.fn()
  const window = { isDestroyed: () => false, getNormalBounds: () => bounds, getBounds: () => bounds, setBounds,
    setMinimumSize: vi.fn(), setResizable: vi.fn() } as unknown as BrowserWindow
  return { window, setBounds }
}

it('acts on the focused editor, the last one used while another app is in front, and none from another window', () => {
  // Arrange
  const registry = new WindowRegistry<{ closing: boolean; folder?: string }>()
  const a = { closing: false, folder: '/a' }, b = { closing: false, folder: '/b' }
  registry.add(1, a)
  registry.add(2, b)
  registry.focus(1)

  // Act
  const editor = registry.active(2), background = registry.active(undefined), presenter = registry.active(9)

  // Assert
  expect(editor).toBe(b)
  expect(background).toBe(a)
  expect(presenter).toBeUndefined()
})

it('remembers each folder’s bounds and centers a new document using the last window size', async () => {
  const a = { x: 50, y: 65, width: 900, height: 550 }
  const b = { x: 100, y: 110, width: 1000, height: 700 }
  const reopened = native(area)
  await saveWindow(native(a).window, profile, '/a')
  await saveWindow(native(b).window, profile, '/b')

  await restoreWindow(reopened.window, profile, '/a', b)
  await restoreWindow(reopened.window, profile, '/b')
  await restoreWindow(reopened.window, profile, '/new')
  await restoreWindow(reopened.window, profile, '/new', a)

  expect(reopened.setBounds.mock.calls.map(([bounds]) => bounds)).toEqual([
    a, b, { x: 300, y: 150, width: 1000, height: 700 }, { ...a, x: 74, y: 89 }
  ])
})

it('clamps a document saved on a missing display into the current work area', async () => {
  const win = native({ x: 8500, y: -5000, width: 2400, height: 1250 })
  await saveWindow(win.window, profile, '/a')

  await restoreWindow(win.window, profile, '/a')

  expect(win.setBounds).toHaveBeenCalledWith(area)
})

it('restores the folders present at quit in order, unless disabled, under test or opening a path', async () => {
  await saveOpenFolders(profile, ['/a', '/b'])

  expect(await startupFolders(profile, [], true, false)).toEqual(['/a', '/b'])
  expect(await startupFolders(profile, [], false, false)).toEqual([])
  expect(await startupFolders(profile, [], true, true)).toEqual([])
  expect(await startupFolders(profile, ['/cli'], true, false)).toEqual(['/cli'])
  expect(await startupFolders(profile, ['/cli'], false, true)).toEqual(['/cli'])
  await saveOpenFolders(profile, [])

  expect(await startupFolders(profile, [], true, false)).toEqual([])
})

it('welcomes a first-time user and ignores invalid entries and duplicate restored folders', async () => {
  expect(await startupFolders(profile, [], true, false)).toEqual([])
  await writeFile(join(profile, 'open-decks.json'), '["/a", null, "relative", "/a"]')

  expect(await startupFolders(profile, [], true, false)).toEqual(['/a'])
})

function document(open: (path: string) => Promise<void> = async () => {}) {
  let destroyed = false
  const resources = resolve('../../packages')
  const service = new PresentationService(vi.fn(), vi.fn())
  const window = { webContents: { session: {}, send: vi.fn(), on: vi.fn(), isCrashed: () => false }, getChildWindows: () => [], once: vi.fn(), removeListener: vi.fn(),
    isVisible: () => false, show: vi.fn(), isDestroyed: () => destroyed, destroy: vi.fn(() => { destroyed = true }), getBounds: () => area, getNormalBounds: () => area,
    setResizable: vi.fn(), setMinimumSize: vi.fn(), setBounds: vi.fn(), setRepresentedFilename: vi.fn(),
    setDocumentEdited: vi.fn(), setTitle: vi.fn() }
  const doc = new DocumentWindow(window as unknown as BrowserWindow, { resources, profile, preload: '', pdfPreload: '',
    renderer: 'app://editor/index.html', origin: 'app://editor', runtimeVersion: '1', presentation: service, activated: vi.fn(),
    recent: () => [], opened: async () => {}, changed: vi.fn(), open, imported: vi.fn(),
    defaultFolder: () => profile, refreshMenu: vi.fn(), accent: () => '#3478ed', clipboardChanged: vi.fn(), embeds: new EmbedPermissions(profile) })
  return { window, doc }
}

it('isolates concurrent writes, bridge files and undo while closing during an unfinished thumbnail load', async () => {
  const resources = resolve('../../packages')
  const one = document(), two = document()
  const docs = [one.doc, two.doc]
  const dirs = ['first', 'second'].map(name => join(profile, name))
  const templates = join(resources, 'runtime/themes/default/templates.html')
  const diskTitle = async (dir: string) => JSON.parse(await readFile(join(dir, 'deck.json'), 'utf8')).title
  try {
    await Promise.all(docs.map(async (doc, i) => {
      await copySample(dirs[i]!)
      await doc.open(dirs[i]!, [slidewright(templates)])
    }))
    await vi.waitFor(() => expect(captures).toHaveBeenCalledTimes(2))
    await Promise.all(docs.map((d, i) => d.requests.rename('Guide ' + i)))
    await Promise.all(docs.map((d, i) => d.requests.claudeContext(d.session!.id, i ? 'folder' : 'welcome', null)))

    await vi.waitFor(async () => {
      for (const [i, dir] of dirs.entries()) {
        expect(await diskTitle(dir)).toBe('Guide ' + i)
        const context = JSON.parse(await readFile(join(dir, '.slidewright/context.json'), 'utf8'))
        expect(context.slideId).toBe(i ? 'folder' : 'welcome')
      }
    })
    const url = 'deck://' + two.doc.session!.id + '/assets/survey.svg'
    expect((await one.doc.serve(url)).status).toBe(404)
    expect((await two.doc.serve(url)).status).toBe(200)
    await one.doc.requests.undo()
    expect(await one.doc.close()).toBe(true)

    expect(await diskTitle(dirs[0]!)).toBe('A field guide to Slidewright')
    await expect(readFile(join(dirs[0]!, '.slidewright/context.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await diskTitle(dirs[1]!)).toBe('Guide 1')
    expect(two.doc.session!.state.undo).toBe('Rename deck')
    expect(two.window.destroy).not.toHaveBeenCalled()
    await two.doc.requests.undo()
    expect(await two.doc.close()).toBe(true)
    expect(await diskTitle(dirs[1]!)).toBe('A field guide to Slidewright')
  } finally { await Promise.all(docs.map(d => d.session?.close())) }
})

it('closes a window during a stalled open and disposes the session if it later arrives', async () => {
  const { doc, window } = document()
  let finish!: (session: DeckSession) => void
  const pending = new Promise<DeckSession>(resolve => { finish = resolve })
  const open = vi.spyOn(DeckSession, 'open').mockReturnValueOnce(pending)
  const late = { close: vi.fn(async () => {}) }
  try {
    const opening = doc.open(profile, [])
    const closed = await doc.close()
    finish(late as unknown as DeckSession)
    await opening

    expect(closed).toBe(true)
    expect(window.destroy).toHaveBeenCalledOnce()
    expect(late.close).toHaveBeenCalledOnce()
    expect(doc.session).toBeUndefined()
  } finally { open.mockRestore() }
})

it('pastes the latest shared element payload and its asset in one undo after the source closes', async () => {
  const source = document().doc, target = document().doc
  const templates = resolve('../../packages/runtime/themes/default/templates.html')
  try {
    for (const [name, doc] of [['source', source], ['target', target]] as const) {
      const dir = join(profile, name)
      await copySample(dir)
      await writeFile(join(dir, 'assets/survey.svg'), name)
      await doc.open(dir, [slidewright(templates)])
    }
    const destination = target.session!
    const before = destination.doc.source
    await target.requests.copy([], [{ slide: 'welcome', k: 'title' }])
    await source.requests.copy([], [{ slide: 'welcome', k: 'map' }])
    await source.close()

    const result = await target.requests.paste(0, { parent: { slide: 'welcome', path: [] }, index: 1 })
    await destination.flush()

    expect(result).toEqual({ elements: [{ slide: 'welcome', k: 'map-copy', path: [1] }] })
    expect(destination.doc.element({ slide: 'welcome', k: 'map-copy' })?.attrs.src).toBe('assets/survey-2.svg')
    expect(await readFile(join(destination.dir, 'assets/survey-2.svg'), 'utf8')).toBe('source')
    expect(await destination.travel(false)).toBe('Paste elements')
    await destination.flush()
    expect(destination.doc.source).toBe(before)
    expect(destination.state.undo).toBeNull()
    expect(await readFile(join(destination.dir, 'assets/survey.svg'), 'utf8')).toBe('target')
    await expect(readFile(join(destination.dir, 'assets/survey-2.svg'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { await Promise.all([source.close(), target.close()]) }
})

it('opens Markdown from Finder through the existing importer with only a destination picker', async () => {
  const source = join(profile, 'Field notes.markdown')
  const destination = join(profile, 'Imported deck')
  const templates = resolve('../../packages/runtime/themes/default/templates.html')
  const { doc, window } = document(folder => doc.open(folder, [slidewright(templates)]))
  await writeFile(source, '# River walk\nKeep to the bank.\n## Landing\nStop here.')
  vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath: destination })

  try {
    await doc.importFile(source)

    expect(dialog.showOpenDialog).not.toHaveBeenCalled()
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(window, expect.objectContaining({ defaultPath: join(profile, 'Field notes') }))
    expect(doc.session?.state.slides.map(s => s.title)).toEqual(['River walk', 'Landing'])
    expect(await readFile(join(destination, 'slides.html'), 'utf8')).toContain('Keep to the bank.')
  } finally { await doc.close() }
})

it('queues a Finder import behind a File menu PDF render and continues after the render fails', async () => {
  const source = join(profile, 'next.md')
  const destination = join(profile, 'next deck')
  await writeFile(source, '# Next deck\nLook ahead.')
  const opened = vi.fn(async (_folder: string) => {})
  const { doc } = document(opened)
  let failRender!: (error: Error) => void
  const pending = new Promise<never>((_resolve, reject) => { failRender = reject })
  const render = vi.spyOn(pdf, 'importPdfFile').mockReturnValueOnce(pending)
  vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [join(profile, 'first.pdf')] })
  const picker = vi.mocked(dialog.showSaveDialog).mockClear()
    .mockResolvedValueOnce({ canceled: false, filePath: join(profile, 'first deck') })
    .mockResolvedValueOnce({ canceled: false, filePath: destination })

  try {
    const menu = doc.requests.importDeck()
    await vi.waitFor(() => expect(render).toHaveBeenCalledOnce())
    const finder = doc.importFile(source)
    await Promise.resolve()
    expect(picker).toHaveBeenCalledTimes(1)
    failRender(new Error('PDF render failed'))

    await expect(menu).rejects.toThrow('PDF render failed')
    await expect(finder).resolves.toMatchObject({ pdf: false, issues: [] })
    expect(opened.mock.calls.flat()).toEqual([destination])
    expect(await readFile(join(destination, 'slides.html'), 'utf8')).toContain('Look ahead.')
  } finally { render.mockRestore(); await doc.close() }
})

it('scopes asset consent to the open document and asks again after reopening', async () => {
  const dir = join(profile, 'deck')
  const templates = resolve('../../packages/runtime/themes/default/templates.html')
  const first = document(), second = document()
  const prompt = vi.mocked(dialog.showMessageBox).mockClear()
    .mockResolvedValueOnce({ response: 2, checkboxChecked: false })
    .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  await copySample(dir)
  await writeFile(join(dir, 'deck.css'), '.slide { background-image: url(https://images.example/map.png) }')
  const policy = async (doc: DocumentWindow) => {
    const page = await doc.serve('deck://' + doc.session!.id + '/__page')
    return page.headers.get('Content-Security-Policy')
  }

  try {
    await first.doc.open(dir, [slidewright(templates)])
    const granted = await policy(first.doc)
    const loaded = first.doc.session!.thumbnailKey('welcome')
    await first.doc.close()
    await second.doc.open(dir, [slidewright(templates)])
    const refused = await policy(second.doc)
    const blocked = second.doc.session!.thumbnailKey('welcome')

    expect(first.window.show).toHaveBeenCalledOnce()
    expect(prompt).toHaveBeenCalledTimes(2)
    expect(prompt).toHaveBeenCalledWith(first.window, expect.objectContaining({
      message: expect.stringContaining('https://images.example'), defaultId: 0, cancelId: 0 }))
    expect(granted).toContain("img-src 'self' https://images.example")
    expect(refused).not.toContain('https:')
    // The same slide looks different, so neither window may show the other's cached thumbnail.
    expect([loaded, blocked]).toEqual([expect.any(String), expect.any(String)])
    expect(blocked).not.toBe(loaded)
  } finally { await first.doc.close(); await second.doc.close() }
})

it('dismisses the asset question and releases the deck when its window closes', async () => {
  const dir = join(profile, 'deck')
  const { doc, window } = document()
  await copySample(dir)
  await writeFile(join(dir, 'deck.css'), '.slide { background-image: url(https://images.example/map.png) }')
  const released = vi.spyOn(DeckSession.prototype, 'close')
  const prompt = vi.mocked(dialog.showMessageBox).mockClear()
  // As Electron does, an aborted question answers as if it was cancelled.
  prompt.mockImplementationOnce((async (_parent: BrowserWindow, { signal }: Electron.MessageBoxOptions) => new Promise(resolve =>
    signal!.addEventListener('abort', () => resolve({ response: 0, checkboxChecked: false })))) as never)

  try {
    const opening = doc.open(dir, [slidewright(resolve('../../packages/runtime/themes/default/templates.html'))])
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    await doc.close()
    await opening

    expect(window.destroy).toHaveBeenCalledOnce()
    expect(released).toHaveBeenCalledOnce()
    expect(doc.session).toBeUndefined()
  } finally { released.mockRestore() }
})
