import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { PresentationService, Presentations } from '../src/main/features/present'
import { offerKeptTalks } from '../src/main/features/present/record'
import { allowMedia } from '../src/main/features/present/media'
import { hasCameraElement } from '../src/shared/camera'
import type { PageReport } from '../src/shared/presentation'
import { copySample } from '../../../examples/copy-sample'

let profile: string
const display = { id: 1, label: 'Projector', workArea: { x: 0, y: 0, width: 1440, height: 900 } }
const handlers = new Map<string, (...args: any[]) => unknown>()
const windows: NativeWindow[] = []
const confirm = vi.fn(() => 1)
const save = vi.fn(async (..._args: unknown[]) => ({ canceled: false, filePath: join(profile, 'saved.mp4') }))
const message = vi.fn(async (..._args: unknown[]) => ({ response: 1 }))
const reveal = vi.fn()
class NativeWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, send: vi.fn(), setAudioMuted: vi.fn() })
  destroyed = false
  setTitle = vi.fn()
  setContentProtection = vi.fn()
  setAspectRatio = vi.fn()
  focus = vi.fn()
  isMinimized = () => false
  isDestroyed = () => this.destroyed
  setMenu = vi.fn()
  show = vi.fn()
  getBounds = () => display.workArea
  constructor(readonly options: { title: string; webPreferences?: Record<string, unknown> }) { super(); windows.push(this) }
  async loadURL(url: string) { this.webContents.mainFrame.url = url }
  destroy() { this.destroyed = true; this.emit('closed') }
  get event() { return { sender: this.webContents, senderFrame: this.webContents.mainFrame } }
}

vi.mock('electron', () => ({
  get BrowserWindow() { return NativeWindow },
  app: { getPath: (name: string) => join(profile, name) },
  ipcMain: {
    handle: (name: string, fn: () => unknown) => handlers.set(name, fn),
    on: (name: string, fn: () => unknown) => handlers.set(name, fn)
  },
  screen: { getAllDisplays: () => [display], getDisplayMatching: () => display, on: vi.fn() },
  dialog: { showMessageBoxSync: () => confirm(), showSaveDialog: (...args: unknown[]) => save(...args), showMessageBox: (...args: unknown[]) => message(...args) },
  shell: { showItemInFolder: (path: string) => reveal(path) }
}))

let session: DeckSession | undefined
beforeEach(async () => { profile = await mkdtemp(join(tmpdir(), 'sw-record-')) })
afterEach(async () => {
  vi.clearAllMocks()
  await session?.close()
  session = undefined
  await rm(profile, { recursive: true, force: true })
  windows.length = 0
  handlers.clear()
})

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const kept = (dir: string) => readdir(join(dir, '.slidewright', 'recordings')).catch(() => [] as string[])
const fragment = (fill: number, length = 3000) => new Uint8Array(length).fill(fill)

async function recordingTalk() {
  const dir = join(profile, 'deck')
  await copySample(dir)
  const editor = new NativeWindow({ title: 'Editor' })
  const service = new PresentationService(e => { throw e }, vi.fn())
  const main = new Presentations(() => editor as unknown as Electron.BrowserWindow, () => session!,
    'app://editor/index.html', 'preload.cjs', e => { throw e }, vi.fn(), service, () => '#2288aa')
  session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
  await service.register()
  await main.startPresentation(session.id, { record: { height: 720, microphone: 'Desk microphone' } })
  const [, presenter, stage] = windows
  const stageURL = stage!.webContents.mainFrame.url.split('#')[0]!
  const report = (message: PageReport) => handlers.get('sw:stageReport')!(stage!.event, stageURL, message)
  const command = (action: unknown) => handlers.get('sw:presenterCommand')!(presenter!.event, action)
  const recording = () => presenter!.webContents.send.mock.calls.filter(([name]) => name === 'sw:presenter:state').at(-1)?.[1].recording
  const toStage = () => stage!.webContents.send.mock.calls.filter(([, value]) => value.type === 'record').map(([, value]) => value)
  handlers.get('sw:connectPresenter')!(presenter!.event)
  return { dir, main, editor, presenter: presenter!, stage: stage!, report, command, recording, toStage }
}

describe('recording a talk in the presentation windows', () => {
  it('gives only the recording Slides window HTML-in-canvas and asks it to draw at the chosen size', async () => {
    const { stage, presenter } = await recordingTalk()

    expect(stage.options.webPreferences).toMatchObject({ enableBlinkFeatures: 'CanvasDrawElement', sandbox: true })
    expect(presenter.options.webPreferences).not.toHaveProperty('enableBlinkFeatures')
    expect(stage.webContents.mainFrame.url).toContain('record=1280x720')
  })

  it('starts when the Slides window is ready, writes what it hands over and shows the phase to the Presenter', async () => {
    const { dir, report, recording, toStage } = await recordingTalk()

    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    report({ type: 'recordData', bytes: fragment(1) })
    report({ type: 'recordData', bytes: fragment(2) })
    const [name] = await kept(dir)

    expect(toStage()).toEqual([{ type: 'record', action: 'start', microphone: 'Desk microphone' }])
    expect(recording()).toMatchObject({ phase: 'recording', running: true })
    expect(await readFile(join(dir, '.slidewright', 'recordings', name!))).toEqual(Buffer.concat([fragment(1), fragment(2)]))
  })

  it('pauses and resumes through the Slides window, then stops, saves to the chosen place and offers Reveal', async () => {
    const { dir, report, command, recording, toStage } = await recordingTalk()
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    report({ type: 'recordData', bytes: fragment(7) })

    await command({ type: 'record', action: 'pause' })
    report({ type: 'recording', event: 'paused' })
    const paused = recording()
    await command({ type: 'record', action: 'resume' })
    report({ type: 'recording', event: 'resumed' })
    await command({ type: 'record', action: 'stop' })
    const stopping = recording()
    report({ type: 'recording', event: 'stopped' })
    await vi.waitFor(() => expect(message).toHaveBeenCalled())

    expect(toStage().map(c => c.action)).toEqual(['start', 'pause', 'resume', 'stop'])
    expect(paused).toMatchObject({ phase: 'paused', running: false })
    expect(stopping.phase).toBe('stopping')
    expect(save.mock.calls[0]!.at(-1)).toMatchObject({ defaultPath: join(profile, 'videos', 'A field guide to Slidewright - talk.mp4') })
    expect(await readFile(join(profile, 'saved.mp4'))).toEqual(Buffer.from(fragment(7)))
    expect(message.mock.calls[0]!.at(-1)).toMatchObject({ message: 'Your talk is saved', buttons: ['Reveal in Finder', 'OK'] })
    expect(await kept(dir)).toEqual([])
    expect(recording().phase).toBe('stopped')
  })

  it('ends the talk only after the recording has its last second, then asks where to save it', async () => {
    const { editor, report, command, stage, presenter } = await recordingTalk()
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    report({ type: 'recordData', bytes: fragment(3) })

    const ending = command({ type: 'end' })
    await settle()
    const openWhileStopping = !stage.isDestroyed()
    report({ type: 'recordData', bytes: fragment(4) })
    report({ type: 'recording', event: 'stopped' })
    await ending

    expect(confirm).toHaveBeenCalledOnce()
    expect(openWhileStopping).toBe(true)
    expect([stage.isDestroyed(), presenter.isDestroyed()]).toEqual([true, true])
    expect(save.mock.calls[0]![0]).toBe(editor)
    expect(await readFile(join(profile, 'saved.mp4'))).toEqual(Buffer.concat([fragment(3), fragment(4)]))
  })

  it('keeps what was recorded in the deck folder when the windows go away mid-talk, and nothing when nothing was recorded', async () => {
    const first = await recordingTalk()
    first.report({ type: 'ready' })
    first.report({ type: 'recording', event: 'started' })
    first.report({ type: 'recordData', bytes: fragment(5, 9000) })

    first.main.destroy()
    const afterLongTalk = await kept(first.dir)
    await session!.close()
    session = undefined
    windows.length = 0
    await rm(first.dir, { recursive: true, force: true })
    const second = await recordingTalk()
    second.report({ type: 'ready' })
    second.main.destroy()

    expect(afterLongTalk).toHaveLength(1)
    expect(save).not.toHaveBeenCalled()
    await vi.waitFor(async () => expect(await kept(second.dir)).toEqual([]))
  })

  it('removes the file and explains when the Slides window cannot record', async () => {
    const { dir, report, recording } = await recordingTalk()
    report({ type: 'ready' })

    report({ type: 'recording', event: 'failed', message: 'No microphone is connected.' })
    await vi.waitFor(async () => expect(await kept(dir)).toEqual([]))

    expect(recording()).toMatchObject({ phase: 'failed', error: 'No microphone is connected.' })
    expect(message.mock.calls[0]!.at(-1)).toMatchObject({ message: 'The talk could not be recorded', detail: 'No microphone is connected.' })
  })

  it('refuses to record while a presentation is already running', async () => {
    const { main } = await recordingTalk()

    await expect(main.startPresentation(session!.id, { record: { height: 1080 } })).rejects.toThrow('End the presentation before recording a talk.')
  })
})

describe('kept recordings', () => {
  it('offers each kept talk when the deck opens: save it, or leave the rest for later', async () => {
    const dir = join(profile, 'deck')
    const folder = join(dir, '.slidewright', 'recordings')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'talk-2026-12-08T09-00-00.mp4'), 'first')
    await writeFile(join(folder, 'talk-2026-12-09T09-00-00.mp4'), 'second')
    await writeFile(join(folder, 'notes.txt'), 'not a recording')
    const editor = new NativeWindow({ title: 'Editor' }) as unknown as Electron.BrowserWindow
    message.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 1 })

    await offerKeptTalks(dir, () => 'Inlet walk', editor)

    expect(message.mock.calls.map(call => (call.at(-1) as { message: string }).message)).toEqual([
      expect.stringMatching(/^Save the talk you recorded on /), 'Your talk is saved', expect.stringMatching(/^Save the talk you recorded on /)])
    expect(await readFile(join(profile, 'saved.mp4'), 'utf8')).toBe('first')
    expect((await readdir(folder)).sort()).toEqual(['notes.txt', 'talk-2026-12-09T09-00-00.mp4'])
  })

  it('discards a talk when the save is cancelled and Discard is chosen', async () => {
    const dir = join(profile, 'deck')
    const folder = join(dir, '.slidewright', 'recordings')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'talk-2026-12-08T09-00-00.mp4'), 'first')
    const editor = new NativeWindow({ title: 'Editor' }) as unknown as Electron.BrowserWindow
    save.mockResolvedValueOnce({ canceled: true, filePath: '' })
    message.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 2 })

    await offerKeptTalks(dir, () => 'Inlet walk', editor)

    expect((message.mock.calls[1]!.at(-1) as { message: string }).message).toBe('Discard this recording?')
    expect(await readdir(folder)).toEqual([])
  })
})

describe('camera and microphone permissions', () => {
  function partition() {
    const set: { request?: (...args: any[]) => void; check?: (...args: any[]) => boolean } = {}
    const session = { setPermissionRequestHandler: (fn: never) => { set.request = fn }, setPermissionCheckHandler: (fn: never) => { set.check = fn } }
    return { session: session as unknown as Electron.Session, set }
  }
  const contents = {} as Electron.WebContents

  it('lets deck pages capture only what the rule allows, and refuses every other permission', () => {
    const { session, set } = partition()
    const rule = vi.fn((_c, _u, kinds: string[]) => kinds.every(kind => kind === 'video'))
    allowMedia(session, 'app://editor', rule)
    const answers: boolean[] = []
    const ask = (permission: string, details: object) => set.request!(contents, permission, (ok: boolean) => answers.push(ok), details)

    ask('media', { requestingUrl: 'deck://abc/__page', mediaTypes: ['video'] })
    ask('media', { requestingUrl: 'deck://abc/__page', mediaTypes: ['video', 'audio'] })
    ask('media', { requestingUrl: 'https://demo.example.com/', mediaTypes: ['video'] })
    ask('notifications', { requestingUrl: 'deck://abc/__page' })

    expect(answers).toEqual([true, false, false, false])
  })

  it('lets the app’s own pages read device names without capturing, and asks the rule for deck pages', () => {
    const { session, set } = partition()
    allowMedia(session, 'app://editor', (_c, url) => url.startsWith('deck://abc/'))

    expect(set.check!(contents, 'media', 'app://editor', { isMainFrame: true, mediaType: 'video' })).toBe(true)
    expect(set.check!(contents, 'media', 'deck://abc', { isMainFrame: false, requestingUrl: 'deck://abc/__page', mediaType: 'video' })).toBe(true)
    expect(set.check!(contents, 'media', 'deck://xyz', { isMainFrame: true, requestingUrl: 'deck://xyz/__page', mediaType: 'unknown' })).toBe(false)
    expect(set.check!(contents, 'media', 'https://demo.example.com', { isMainFrame: false, requestingUrl: 'https://demo.example.com/' })).toBe(false)
    expect(set.check!(contents, 'geolocation', 'app://editor', { isMainFrame: true })).toBe(false)
  })

  it('finds camera elements in deck markup', () => {
    expect(hasCameraElement('<section class="slide" data-id="a"><div class="x" data-camera data-k="camera"></div></section>')).toBe(true)
    expect(hasCameraElement('<div data-camera-shape="circle">')).toBe(false)
    expect(hasCameraElement('<p>Use data-camera on a div</p>')).toBe(false)
  })
})
