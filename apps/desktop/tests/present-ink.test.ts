import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { PresentationService, Presentations } from '../src/main/features/present'
import { applyInk, inkKey, validInkChange, type InkStroke } from '../src/shared/ink'
import type { PageReport } from '../src/shared/presentation'
import { copySample } from '../../../examples/copy-sample'

let profile = ''
const display = { id: 1, label: 'Projector', workArea: { x: 0, y: 0, width: 1440, height: 900 } }
const handlers = new Map<string, (...args: any[]) => unknown>()
const windows: NativeWindow[] = []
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
  constructor(readonly options: { title: string }) { super(); windows.push(this) }
  async loadURL(url: string) { this.webContents.mainFrame.url = url }
  destroy() { this.destroyed = true; this.emit('closed') }
  get event() { return { sender: this.webContents, senderFrame: this.webContents.mainFrame } }
}
vi.mock('electron', () => ({
  get BrowserWindow() { return NativeWindow },
  app: { getPath: () => profile },
  ipcMain: {
    handle: (name: string, fn: () => unknown) => handlers.set(name, fn),
    on: (name: string, fn: () => unknown) => handlers.set(name, fn)
  },
  screen: { getAllDisplays: () => [display], getDisplayMatching: () => display, on: vi.fn() },
  dialog: { showMessageBoxSync: () => 1 }
}))

let session: DeckSession | undefined
afterEach(async () => {
  await session?.close()
  session = undefined
  if (profile) await rm(profile, { recursive: true, force: true })
  windows.length = 0
  handlers.clear()
})

const stroke = (id: string, points = [.1, .2, .3, .4]): InkStroke => ({ id, slide: 'welcome', key: 'title', colour: 0, points })

it('accepts small well-formed strokes and removals and refuses anything else', () => {
  const valid = [{ type: 'stroke', stroke: stroke('k1-a') }, { type: 'remove', ids: ['k1-a', 'k2-b'] }]
  const invalid = [null, { type: 'stroke' }, { type: 'stroke', stroke: { ...stroke('k1-a'), points: [.1] } },
    { type: 'stroke', stroke: { ...stroke('k1-a'), points: [] } }, { type: 'stroke', stroke: { ...stroke('k1-a'), colour: 2 } },
    { type: 'stroke', stroke: { ...stroke('K1 A') } }, { type: 'stroke', stroke: { ...stroke('k1-a'), slide: '../x' } },
    { type: 'stroke', stroke: stroke('k1-a', Array(4002).fill(.5)) }, { type: 'stroke', stroke: stroke('k1-a', [.1, Infinity]) },
    { type: 'remove', ids: [1] }, { type: 'clear' }]

  const results = [valid.map(validInkChange), invalid.map(validInkChange)]

  expect(results).toEqual([[true, true], invalid.map(() => false)])
})

it('adds, replaces and removes strokes and refuses new strokes past the limit', () => {
  const strokes = new Map<string, InkStroke>()
  for (let i = 0; i < 2000; i++) applyInk(strokes, { type: 'stroke', stroke: stroke('s' + i) })

  const extra = applyInk(strokes, { type: 'stroke', stroke: stroke('one-more') })
  const replaced = applyInk(strokes, { type: 'stroke', stroke: stroke('s0', [.5, .5]) })
  const removed = applyInk(strokes, { type: 'remove', ids: ['s1', 'missing'] })
  const missing = applyInk(strokes, { type: 'remove', ids: ['missing'] })

  expect([extra, replaced, removed, missing]).toEqual([false, true, true, false])
  expect([strokes.size, strokes.get('s0')?.points]).toEqual([1999, [.5, .5]])
})

it.each([['d', false, 'toggle'], ['D', true, 'toggle'], ['x', false, 'colour'], ['z', false, 'undo'], ['Z', true, 'clearSlide'], ['b', false, undefined]] as const)(
  'reads %s (shift %s) as %s', (key, shift, action) => {
    expect(inkKey(key, shift)).toBe(action)
  })

it('relays ink between the Stage and the Presenter, keeps it for a reloaded window and clears it from the menu', async () => {
  profile = await mkdtemp(join(tmpdir(), 'sw-ink-'))
  const dir = join(profile, 'deck')
  await copySample(dir)
  const editor = new NativeWindow({ title: 'Editor' })
  const refreshMenu = vi.fn()
  const service = new PresentationService(e => { throw e }, vi.fn())
  const main = new Presentations(() => editor as unknown as Electron.BrowserWindow, () => session!,
    'app://editor/index.html', 'preload.cjs', e => { throw e }, refreshMenu, service, () => '#2288aa')
  session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
  await service.register()
  await main.startPresentation(session.id, { fromSlideId: 'welcome' })
  const [, presenter, stage] = windows
  const controls = handlers.get('sw:presenterCommand')!
  const stageURL = stage!.webContents.mainFrame.url.split('#')[0]!
  const report = (message: PageReport) => handlers.get('sw:stageReport')!(stage!.event, stageURL, message)
  const toPresenter = (name: string) => presenter!.webContents.send.mock.calls.filter(([event]) => event === 'sw:presenter:' + name).map(([, data]) => data)
  const toStage = () => stage!.webContents.send.mock.calls.map(([, data]) => data).filter(data => data.type.startsWith('ink'))
  handlers.get('sw:connectPresenter')!(presenter!.event)
  report({ type: 'ready' })

  report({ type: 'inkMode', drawing: true, colour: 0 })
  report({ type: 'ink', change: { type: 'stroke', stroke: stroke('from-stage') } })
  report({ type: 'ink', change: { type: 'stroke', stroke: { ...stroke('bad'), points: [] } } })
  await controls(presenter!.event, { type: 'ink', change: { type: 'stroke', stroke: stroke('from-presenter') } })
  await controls(presenter!.event, { type: 'inkMode', colour: 1 })
  const menu = service.inkMenu()
  await expect(controls(presenter!.event, { type: 'ink', change: { type: 'remove', ids: ['NOT VALID'] } })).rejects.toThrow('small strokes')
  stage!.webContents.send.mockClear()
  report({ type: 'ready' })
  const replayed = toStage()
  service.runInk('inkClear')

  expect(toPresenter('inkMode')).toEqual([{ drawing: true, colour: 0 }, { drawing: true, colour: 1 }])
  expect(toPresenter('ink').slice(0, 1)).toEqual([{ type: 'stroke', stroke: stroke('from-stage') }])
  expect(replayed).toEqual([{ type: 'inkMode', drawing: true, colour: 1 },
    { type: 'ink', change: { type: 'stroke', stroke: stroke('from-stage') } }, { type: 'ink', change: { type: 'stroke', stroke: stroke('from-presenter') } }])
  expect(menu).toEqual([expect.objectContaining({ id: 'inkDraw', enabled: true, checked: true }), expect.objectContaining({ id: 'inkClear', enabled: true })])
  expect(toStage().at(-1)).toEqual({ type: 'ink', change: { type: 'remove', ids: ['from-stage', 'from-presenter'] } })
  expect(toPresenter('ink').at(-1)).toEqual({ type: 'remove', ids: ['from-stage', 'from-presenter'] })
  expect(refreshMenu).toHaveBeenCalled()
})
