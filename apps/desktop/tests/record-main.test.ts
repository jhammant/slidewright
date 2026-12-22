import { EventEmitter } from 'node:events'
import { writeSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { PresentationService, Presentations } from '../src/main/features/present'
import { offerKeptTalks } from '../src/main/features/present/record'
import { allowMedia } from '../src/main/features/present/media'
import { hasCameraElement } from '../src/shared/camera'
import type { PageReport, StartOptions } from '../src/shared/presentation'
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
  destroy() {
    this.destroyed = true
    // As in Electron, nothing can be sent to a window that is gone.
    this.webContents.send.mockImplementation(() => { throw new TypeError('Object has been destroyed') })
    this.emit('closed')
  }
  get event() { return { sender: this.webContents, senderFrame: this.webContents.mainFrame } }
}

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, writeSync: vi.fn((fd: number, bytes: Uint8Array) =>
    bytes.byteLength === bytes.length ? actual.writeSync(fd, bytes) : bytes.byteLength) }
})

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
  vi.restoreAllMocks()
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

/** `before` and `after` are other requests to present, sent at the same moment as Record Talk. */
async function recordingTalk({ before, after }: { before?: StartOptions; after?: StartOptions } = {}) {
  const dir = join(profile, 'deck')
  await copySample(dir)
  const editor = new NativeWindow({ title: 'Editor' })
  const service = new PresentationService(e => { throw e }, vi.fn())
  const main = new Presentations(() => editor as unknown as Electron.BrowserWindow, () => session!,
    'app://editor/index.html', 'preload.cjs', e => { throw e }, vi.fn(), service, () => '#2288aa')
  session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
  await service.register()
  const [first, record, second] = await Promise.allSettled([
    before && main.startPresentation(session.id, before),
    main.startPresentation(session.id, { record: { height: 720, microphone: 'Desk microphone' } }),
    after && main.startPresentation(session.id, after)])
  const [, presenter, stage] = windows
  const stageURL = stage!.webContents.mainFrame.url.split('#')[0]!
  const report = (message: PageReport) => handlers.get('sw:stageReport')!(stage!.event, stageURL, message)
  const command = (action: unknown) => handlers.get('sw:presenterCommand')!(presenter!.event, action)
  const recording = () => presenter!.webContents.send.mock.calls.filter(([name]) => name === 'sw:presenter:state').at(-1)?.[1].recording
  const toStage = () => stage!.webContents.send.mock.calls.filter(([, value]) => value.type === 'record').map(([, value]) => value)
  handlers.get('sw:connectPresenter')!(presenter!.event)
  return { dir, main, editor, presenter: presenter!, stage: stage!, report, command, recording, toStage, first, record, second }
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

  it.each(['stop', 'end'])('discards an empty recording on %s during microphone startup', async action => {
    const { dir, report, command, toStage } = await recordingTalk()
    report({ type: 'ready' })

    const done = command(action === 'end' ? { type: 'end' } : { type: 'record', action })
    report({ type: 'recording', event: 'stopped' })
    await done

    await vi.waitFor(async () => expect(await kept(dir)).toEqual([]))
    expect(toStage().map(c => c.action)).toEqual(['start', 'stop'])
    expect(save).not.toHaveBeenCalled()
  })

  it('writes every fragment between the start request and the page’s stop, in order, also while paused', async () => {
    const { dir, report, command } = await recordingTalk()
    const send = (n: number) => report({ type: 'recordData', bytes: fragment(n, 8192) })

    report({ type: 'recording', event: 'started' })
    send(1)
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    send(2)
    report({ type: 'recording', event: 'paused' })
    send(3)
    await command({ type: 'record', action: 'stop' })
    send(4)
    report({ type: 'recording', event: 'stopped' })
    send(5)

    await vi.waitFor(() => expect(message).toHaveBeenCalledOnce())
    expect(await readFile(join(profile, 'saved.mp4'))).toEqual(Buffer.concat([2, 3, 4].map(n => fragment(n, 8192))))
    expect(await kept(dir)).toEqual([])
  })

  it('stops without leaving a file when the very first fragment is oversized', async () => {
    const { dir, report, recording, toStage } = await recordingTalk()
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    const bytes = fragment(1)
    Object.defineProperty(bytes, 'byteLength', { value: 16 * 1024 * 1024 + 1 })

    report({ type: 'recordData', bytes })

    await vi.waitFor(async () => expect(await kept(dir)).toEqual([]))
    expect(recording()).toMatchObject({ phase: 'failed', error: expect.stringContaining('size limit') })
    expect(toStage().map(c => c.action)).toEqual(['start', 'stop'])
  })

  it.each(['fragment', 'total'])('keeps completed fragments and warns on the %s size limit', async limit => {
    const { dir, report, recording, toStage } = await recordingTalk()
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    const first = fragment(7, 8192)
    report({ type: 'recordData', bytes: first })
    // Simulate full-sized fragments without allocating or writing 16 GiB.
    const large = (size: number) => {
      const bytes = new Uint8Array(0)
      Object.defineProperty(bytes, 'byteLength', { value: size })
      now += 1000
      report({ type: 'recordData', bytes })
    }
    const chunk = 16 * 1024 * 1024
    if (limit === 'total') {
      for (let i = 0; i < 1023; i++) large(chunk)
      large(chunk - first.length)
      expect(recording().phase).toBe('recording')
    }

    large(limit === 'total' ? 1 : chunk + 1)
    report({ type: 'recording', event: 'stopped' })

    expect(recording().phase).toBe('interrupted')
    expect(message.mock.calls[0]!.at(-1)).toMatchObject({ message: 'Recording interrupted', detail: expect.stringMatching(/size limit.*recordings/) })
    expect(toStage().map(c => c.action)).toEqual(['start', 'stop'])
    const [name] = await kept(dir)
    expect(await readFile(join(dir, '.slidewright', 'recordings', name!))).toEqual(Buffer.from(first))
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['bytes', 'count'])('stops a burst of fragments exceeding the write rate by %s', async by => {
    const { report, recording, toStage } = await recordingTalk()
    vi.spyOn(performance, 'now').mockReturnValue(1)
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    report({ type: 'recordData', bytes: fragment(1, 8192) })
    const bytes = fragment(2, 1)
    if (by === 'bytes') Object.defineProperty(bytes, 'byteLength', { value: 16 * 1024 * 1024 })

    for (let i = 0; i < 30; i++) report({ type: 'recordData', bytes })

    expect(recording().phase).toBe('interrupted')
    expect(message.mock.calls[0]!.at(-1)).toMatchObject({ detail: expect.stringContaining('too quickly') })
    expect(toStage().map(c => c.action)).toEqual(['start', 'stop'])
    expect(writeSync).toHaveBeenCalledTimes(by === 'bytes' ? 1 : 30)
  })

  it('still stops a flood once the allowance built up by earlier seconds is spent', async () => {
    const { report, recording } = await recordingTalk()
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    now = 2000

    for (let i = 0; i < 100; i++) report({ type: 'recordData', bytes: fragment(1, 100) })

    expect(recording().phase).toBe('interrupted')
    expect(writeSync).toHaveBeenCalledTimes(90)
  })

  // Nothing from the page arrives while the question is open; answering it delivers everything that queued.
  it.each([
    ['Keep presenting', 'recording', 45, 0], ['End presentation', 'recording', 45, 0],
    ['Keep presenting', 'starting', 45, 0], ['End presentation', 'starting', 45, 0], ['Keep presenting', 'recording', 150, 20]
  ] as const)('keeps every fragment queued behind the End question (%s while %s, %i s, %i ms apart)', async (answer, phase, seconds, apart) => {
    const { dir, report, command, recording } = await recordingTalk()
    let now = 5000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    report({ type: 'ready' })
    if (phase === 'recording') report({ type: 'recording', event: 'started' })
    const fragments = Array.from({ length: seconds }, (_, i) => fragment(i, 1000))
    confirm.mockImplementationOnce(() => { now += seconds * 1000; return answer === 'End presentation' ? 1 : 0 })

    const ending = command({ type: 'end' })
    if (phase === 'starting') report({ type: 'recording', event: 'started' })
    for (const bytes of fragments) { report({ type: 'recordData', bytes }); now += apart }
    const after = recording().phase
    if (answer === 'End presentation') report({ type: 'recording', event: 'stopped' })
    await ending

    expect(confirm).toHaveBeenCalledOnce()
    if (answer === 'End presentation') {
      expect(save).toHaveBeenCalledOnce()
      expect(await readFile(join(profile, 'saved.mp4'))).toEqual(Buffer.concat(fragments))
    } else {
      expect(after).toBe('recording')
      expect(message).not.toHaveBeenCalled()
      const [name] = await kept(dir)
      expect(await readFile(join(dir, '.slidewright', 'recordings', name!))).toEqual(Buffer.concat(fragments))
    }
  })

  it('tells a Slides page that reloads while the microphone is starting to record', async () => {
    const { dir, report, recording, toStage } = await recordingTalk()
    report({ type: 'ready' })

    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    report({ type: 'recordData', bytes: fragment(1) })

    const start = { type: 'record', action: 'start', microphone: 'Desk microphone' }
    expect(toStage()).toEqual([start, start])
    expect(recording().phase).toBe('recording')
    const [name] = await kept(dir)
    expect(await readFile(join(dir, '.slidewright', 'recordings', name!))).toEqual(Buffer.from(fragment(1)))
  })

  it.each(['recording', 'paused'])('keeps the video and warns when the Slides page reloads while %s', async phase => {
    const { dir, report, recording, toStage } = await recordingTalk()
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    report({ type: 'recordData', bytes: fragment(1, 8192) })
    if (phase === 'paused') report({ type: 'recording', event: 'paused' })

    report({ type: 'ready' })

    expect(recording()).toMatchObject({ phase: 'interrupted', running: false })
    expect(message.mock.calls[0]!.at(-1)).toMatchObject({ message: 'Recording interrupted', detail: expect.stringMatching(/loaded its page again.*recordings/) })
    expect(toStage().filter(c => c.action === 'start')).toHaveLength(1)
    const [name] = await kept(dir)
    expect(await readFile(join(dir, '.slidewright', 'recordings', name!))).toEqual(Buffer.from(fragment(1, 8192)))
  })

  it('keeps queued fragments at the highest video rate', async () => {
    const { report, command, recording } = await recordingTalk()
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    const bytes = fragment(1, 1)
    Object.defineProperty(bytes, 'byteLength', { value: 2 * 1024 * 1024 })
    confirm.mockImplementationOnce(() => { now += 25_000; return 0 })

    await command({ type: 'end' })
    for (let i = 0; i < 25; i++) report({ type: 'recordData', bytes })

    expect(recording().phase).toBe('recording')
    expect(writeSync).toHaveBeenCalledTimes(25)
  })

  it.each(['throw', 'short'])('rolls back a failed disk write (%s) and keeps only earlier fragments', async failure => {
    const { dir, report, recording, toStage } = await recordingTalk()
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    const first = fragment(1, 8192)
    report({ type: 'recordData', bytes: first })
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
    vi.mocked(writeSync).mockImplementationOnce(fd => {
      if (failure === 'throw') throw new Error('Disk full')
      return fs.writeSync(fd, fragment(2, 100))
    })

    report({ type: 'recordData', bytes: fragment(2) })
    report({ type: 'recordData', bytes: fragment(3) })

    expect(recording().phase).toBe('interrupted')
    expect(message.mock.calls[0]!.at(-1)).toMatchObject({ detail: expect.stringContaining('disk space') })
    expect(toStage().map(c => c.action)).toEqual(['start', 'stop'])
    const [name] = await kept(dir)
    expect(await readFile(join(dir, '.slidewright', 'recordings', name!))).toEqual(Buffer.from(first))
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

    expect(first.toStage().map(c => c.action)).toEqual(['start', 'stop'])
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

  it.each(['Slides', 'Presenter'])('cleans up completely when the %s window is already destroyed', async name => {
    const { dir, report, main, stage, presenter } = await recordingTalk()
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    report({ type: 'recordData', bytes: fragment(5, 9000) })
    const [gone, other] = name === 'Slides' ? [stage, presenter] : [presenter, stage]

    // A deck script's window.close() destroys the window without a 'close' event to prevent.
    expect(() => gone!.destroy()).not.toThrow()

    expect(other!.isDestroyed()).toBe(true)
    expect(main.canDraw).toBe(false)
    expect(await kept(dir)).toHaveLength(1)
    await main.startPresentation(session!.id, {})
    expect(windows).toHaveLength(5)
  })

  it('discards a header-only file when the recording window is lost', async () => {
    const { dir, report, main } = await recordingTalk()
    report({ type: 'ready' })
    report({ type: 'recording', event: 'started' })
    report({ type: 'recordData', bytes: fragment(1, 512) })

    main.destroy()

    await vi.waitFor(async () => expect(await kept(dir)).toEqual([]))
    expect(save).not.toHaveBeenCalled()
  })

  it('removes the file and explains when the Slides window cannot record', async () => {
    const { dir, report, recording } = await recordingTalk()
    report({ type: 'ready' })

    report({ type: 'recording', event: 'failed', message: 'No microphone is connected.' })
    await vi.waitFor(async () => expect(await kept(dir)).toEqual([]))

    expect(recording()).toMatchObject({ phase: 'failed', error: 'No microphone is connected.' })
    expect(message.mock.calls[0]!.at(-1)).toMatchObject({ message: 'The talk could not be recorded', detail: 'No microphone is connected.' })
  })

  it.each([
    ['Scroll View', 'starting', { scroll: true }], ['Scroll View', 'recording', { scroll: true }],
    ['Scroll View', 'paused', { scroll: true }], ['Play on a Loop', 'recording', { loopSeconds: 7 }]
  ] as const)('refuses %s while the recording is %s, and leaves the recording running', async (_name, phase, options) => {
    const { dir, main, stage, report, command, recording } = await recordingTalk()
    const manifest = await readFile(join(dir, 'deck.json'), 'utf8')
    const load = vi.spyOn(stage, 'loadURL')
    report({ type: 'ready' })
    if (phase !== 'starting') report({ type: 'recording', event: 'started' })
    if (phase !== 'starting') report({ type: 'recordData', bytes: fragment(1, 8192) })
    if (phase === 'paused') report({ type: 'recording', event: 'paused' })

    await expect(main.startPresentation(session!.id, options)).rejects.toThrow('Stop the recording before')

    expect(load).not.toHaveBeenCalled()
    expect(recording().phase).toBe(phase)
    expect(await readFile(join(dir, 'deck.json'), 'utf8')).toBe(manifest)

    void command({ type: 'record', action: 'stop' })
    report({ type: 'recording', event: 'stopped' })
    await main.startPresentation(session!.id, { scroll: true })
    expect(load).toHaveBeenCalledOnce()
  })

  it.each([['Scroll View', { scroll: true }], ['Play on a Loop', { loopSeconds: 7 }]] as const)(
    'refuses %s chosen just before the recording windows open, and saves nothing', async (_name, options) => {
      const { dir, stage, report, recording, record, second } = await recordingTalk({ after: options })
      const load = vi.spyOn(stage, 'loadURL')
      report({ type: 'ready' })
      report({ type: 'recording', event: 'started' })

      expect(record.status).toBe('fulfilled')
      expect(second).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining('Stop the recording before') } })
      expect(stage.webContents.mainFrame.url).toContain('mode=present')
      expect(load).not.toHaveBeenCalled()
      expect(recording().phase).toBe('recording')
      expect(JSON.parse(await readFile(join(dir, 'deck.json'), 'utf8')).loopSeconds).not.toBe(7)
    })

  it.each([['Scroll View', { scroll: true }], ['Play on a Loop', { loopSeconds: 7 }]] as const)(
    'refuses to record when %s was chosen just before', async (_name, options) => {
      const { stage, dir, first, record } = await recordingTalk({ before: options })

      expect(first.status).toBe('fulfilled')
      expect(record).toMatchObject({ status: 'rejected', reason: { message: 'End the presentation before recording a talk.' } })
      expect(stage.webContents.mainFrame.url).not.toContain('record=')
      expect(await kept(dir)).toEqual([])
    })

  it('records after a request to loop that could not be saved', async () => {
    const { main } = await recordingTalk({ before: { scroll: true } })
    main.destroy()
    await expect(main.startPresentation(session!.id, { loopSeconds: -1 })).rejects.toThrow('positive loop seconds')

    await main.startPresentation(session!.id, { record: { height: 720 } })

    expect(windows.at(-1)!.webContents.mainFrame.url).toContain('record=')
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
