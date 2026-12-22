import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { loadDialects } from '../src/main/dialects/loader'
import { sample } from './fixtures/routes-plugin/index.mjs'
import { PresentationService, Presentations } from '../src/main/features/present'
import { nextOnRoute } from '../src/shared/presentation-state'
import type { PageReport, PresentationDeck, PresentationState, StartOptions } from '../src/shared/presentation'
import { copySample } from '../../../examples/copy-sample'

let profile: string
const display = { id: 1, label: 'Projector', workArea: { x: 0, y: 0, width: 1440, height: 900 } }
const handlers = new Map<string, (...args: any[]) => unknown>()
const windows: NativeWindow[] = []
const confirm = vi.fn(() => 0)
const askOpen = vi.fn(async () => ({ response: 0 }))
const openExternal = vi.fn()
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
  dialog: { showMessageBoxSync: () => confirm(), showMessageBox: () => askOpen() },
  shell: { openExternal: (url: string) => openExternal(url) }
}))

let session: DeckSession | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await session?.close()
  await rm(profile, { recursive: true, force: true })
  windows.length = 0
  handlers.clear()
})
it('routes only the active frames, preserves position on edit and closes the two windows together', async () => {
  profile = await mkdtemp(join(tmpdir(), 'sw-present-'))
  const dir = join(profile, 'deck')
  await copySample(dir)
  const editor = new NativeWindow({ title: 'Editor' })
  const service = new PresentationService(e => { throw e }, vi.fn())
  const main = new Presentations(() => editor as unknown as Electron.BrowserWindow, () => session!,
    'app://editor/index.html', 'preload.cjs', e => { throw e }, vi.fn(), service, () => '#2288aa')
  session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    changed: state => main.changed(state) })
  await service.register()
  await main.startPresentation(session.id, { fromSlideId: 'landmarks' })
  const [, presenter, stage] = windows
  const controls = handlers.get('sw:presenterCommand')!
  const stageURL = stage!.webContents.mainFrame.url.split('#')[0]!
  const report = (message: PageReport) => handlers.get('sw:stageReport')!(stage!.event, stageURL, message)
  const state = () => presenter!.webContents.send.mock.calls.filter(([name]) => name === 'sw:presenter:state').at(-1)![1].play

  handlers.get('sw:connectPresenter')!(presenter!.event)
  expect(state()).toMatchObject({ slideId: 'landmarks', step: 0, startedAt: null })
  if (process.platform !== 'linux') expect(presenter!.setContentProtection).toHaveBeenCalledWith(true)
  if (process.platform !== 'linux') {
    await service.preferences(false)
    expect(presenter!.setContentProtection).toHaveBeenLastCalledWith(false)
    await controls(presenter!.event, { type: 'protect', enabled: true })
    expect(await service.preferences()).toMatchObject({ protected: true })
    expect(JSON.parse(await readFile(join(profile, 'presenter.json'), 'utf8'))).toEqual({ protected: true })
  }
  expect(() => controls(stage!.event, { type: 'end' })).toThrow('Unknown presenter frame')
  await main.startPresentation(session.id, { rehearse: true })
  expect(windows).toHaveLength(3)
  expect(presenter!.focus).toHaveBeenCalledOnce()

  report({ type: 'ready' })
  const { revision } = stage!.webContents.send.mock.lastCall![1]
  await controls(presenter!.event, { type: 'next' })
  expect(stage!.webContents.send).toHaveBeenLastCalledWith('sw:stageControl', { type: 'next' })
  await controls(presenter!.event, { type: 'lens', point: { x: .25, y: .5, extra: 1 } })
  expect(stage!.webContents.send).toHaveBeenLastCalledWith('sw:stageControl', { type: 'lens', point: { x: .25, y: .5 } })
  await controls(presenter!.event, { type: 'lens', point: null })
  expect(stage!.webContents.send).toHaveBeenLastCalledWith('sw:stageControl', { type: 'lens', point: null })
  await expect(Promise.resolve().then(() => controls(presenter!.event, { type: 'lens', point: { x: 2, y: 0 } })))
    .rejects.toThrow('Expected a lens point inside the slide.')
  const current = { id: 'landmarks', index: 5, step: 1, steps: 3 }
  report({ type: 'current', current, revision: revision - 1 })
  expect(state().step).toBe(0)
  report({ type: 'current', current, revision })
  expect(state().step).toBe(1)
  await controls(presenter!.event, { type: 'blank' })
  await session.apply({ type: 'setNotes', id: 'landmarks', html: '<p>Pause here</p>' }, 'Notes')
  expect(stage!.webContents.send.mock.lastCall![1]).toMatchObject({
    type: 'sync', position: { slideId: 'landmarks', step: 1 }, blank: true
  })

  vi.spyOn(Date, 'now').mockReturnValue(state().startedAt + 61000)
  stage!.emit('close', { preventDefault: vi.fn() })
  expect(confirm).toHaveBeenCalledOnce()
  expect(presenter!.isDestroyed()).toBe(false)
  confirm.mockReturnValue(1)
  await controls(presenter!.event, { type: 'end' })
  expect([stage!.isDestroyed(), presenter!.isDestroyed()]).toEqual([true, true])
})

it('hands presentation control to the second owner and ignores late reports from the first', async () => {
  profile = await mkdtemp(join(tmpdir(), 'sw-present-'))
  const dir = join(profile, 'one')
  const other = join(profile, 'two')
  await Promise.all([dir, other].map(folder => copySample(folder)))
  const options = { templates: resolve('../../packages/runtime/themes/default/templates.html') }
  session = await DeckSession.open(dir, options)
  const second = await DeckSession.open(other, options)
  const service = new PresentationService(e => { throw e }, vi.fn())
  const make = (deck: DeckSession) => {
    const editor = new NativeWindow({ title: deck.dir })
    return new Presentations(() => editor as unknown as Electron.BrowserWindow, () => deck, 'app://editor/index.html',
      'preload.cjs', e => { throw e }, vi.fn(), service, () => '#2288aa')
  }
  const one = make(session), two = make(second)
  try {
    await service.register()
    await one.startPresentation(session.id, { fromSlideId: 'landmarks' })
    const [firstPresenter, firstStage] = windows.slice(-2)
    await two.startPresentation(second.id, { fromSlideId: 'welcome' })

    expect(firstPresenter!.isDestroyed()).toBe(true)
    expect(firstStage!.isDestroyed()).toBe(true)
    const [presenter, stage] = windows.slice(-2)
    const connect = handlers.get('sw:connectPresenter')!
    expect(() => connect(firstPresenter!.event)).toThrow('Unknown presenter frame')
    connect(presenter!.event)
    expect(presenter!.webContents.send).toHaveBeenCalledWith('sw:presenter:deck', expect.objectContaining({ id: second.id }))
    one.destroy()
    expect(stage!.isDestroyed()).toBe(false)
    two.destroy()
    expect(stage!.isDestroyed()).toBe(true)
  } finally { await second.close() }
})

async function presentRoute(options: StartOptions = {}, plugin?: 'routes-plugin' | 'reload-plugin') {
  profile = await mkdtemp(join(tmpdir(), 'sw-route-show-'))
  if (plugin) {
    const files = plugin === 'routes-plugin' ? sample : { 'content.html': sample['talk.html'], 'notes.txt': '' }
    for (const [name, text] of Object.entries(files)) await writeFile(join(profile, name), text)
  } else {
    await writeFile(join(profile, 'deck.json'), '{"format":"slidewright/1","title":"Walk","routes":[{"id":"short","title":"Short walk"}]}')
    await writeFile(join(profile, 'slides.html'), [
      '<section class=slide data-id=start>Gate</section>',
      '<section class=slide data-id=marsh data-exclude-routes=short>Marsh</section>',
      '<section class=slide data-id=shore><p data-s=2>Shore</p></section>',
      '<section class=slide data-id=detail data-hidden>Detail</section>'
    ].join('\n'))
  }
  const editor = new NativeWindow({ title: 'Editor' })
  const service = new PresentationService(e => { throw e }, vi.fn())
  const main = new Presentations(() => editor as unknown as Electron.BrowserWindow, () => session!,
    'app://editor/index.html', 'preload.cjs', e => { throw e }, vi.fn(), service, () => '#2288aa')
  const { dialects } = plugin ? await loadDialects([], await realpath(profile), [resolve('tests/fixtures', plugin)], profile) : {}
  session = await DeckSession.open(profile, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    dialects, changed: state => main.changed(state) })
  await service.register()
  await main.startPresentation(session.id, options)
  const [, presenter, stage] = windows
  main.connect()
  function report(message: PageReport) {
    handlers.get('sw:stageReport')!(stage!.event, stage!.webContents.mainFrame.url.split('#')[0], message)
  }
  if (stage) report({ type: 'ready' })
  const latest = (name: string) => presenter!.webContents.send.mock.calls.filter(([event]) => event === 'sw:presenter:' + name).at(-1)![1]
  return { main, stage, report, deck: () => latest('deck') as PresentationDeck, play: () => latest('state').play as PresentationState }
}

it.each(['Presenter', 'slide link'])('keeps Stage position reports usable after a thumbnail and a %s route switch', async source => {
  const show = await presentRoute()
  const revision = show.deck().revision
  session!.thumbnailReady('start', session!.thumbnailKey('start')!)
  expect(session!.state.revision).toBeGreaterThan(revision)

  if (source === 'Presenter') await show.main.command({ type: 'route', id: 'short' })
  else show.report({ type: 'current', revision, route: 'short', current: { id: 'start', index: 0, step: 0, steps: 0 } })
  show.report({ type: 'current', revision, route: 'short', current: { id: 'shore', index: 1, step: 1, steps: 2 } })

  expect(show.deck()).toMatchObject({ route: 'short', revision })
  expect(show.play()).toMatchObject({ slideId: 'shore', index: 1, step: 1 })
})

it.each([false, true])('opens the selected excluded slide without a caller (rehearse=%s)', async rehearse => {
  const show = await presentRoute({ route: 'short', fromSlideId: 'marsh', rehearse })

  const current = show.play()
  const next = nextOnRoute(show.deck(), current)

  expect(current).toMatchObject({ slideId: 'marsh', index: -1, step: 0 })
  expect(current.backTarget).toBeUndefined()
  expect(next?.slideId).toBe('shore')
  if (show.stage) expect(show.stage.webContents.send.mock.lastCall![1].position).toMatchObject({ slideId: 'marsh', index: -1 })
})

it.each([['routes-plugin', true], ['reload-plugin', false]] as const)('gives the Presenter the routes of a %s deck: %s', async (plugin, opted) => {
  const show = await presentRoute({ route: 'brief' }, plugin)

  expect(show.deck().routes?.map(route => route.id)).toEqual(opted ? ['brief'] : undefined)
  expect(show.deck().route).toBe(opted ? 'brief' : '')
  expect(show.deck().slides.map(slide => slide.id)).toEqual(['welcome', 'lamp', ...opted ? [] : ['demo'], 'weather', 'close'])
  expect(new URL(show.stage!.webContents.mainFrame.url).searchParams.get('route')).toBe(opted ? 'brief' : null)
  if (opted) {
    await show.main.command({ type: 'route', id: '' })
    expect(show.stage!.webContents.send).toHaveBeenCalledWith(expect.anything(), { type: 'route', id: '' })
    expect(show.deck().slides).toHaveLength(5)
  } else await expect(show.main.command({ type: 'route', id: 'brief' })).rejects.toThrow('Unknown route.')
})

it('previews and rehearses the return to the last route slide at its saved build', async () => {
  const show = await presentRoute({ route: 'short', rehearse: true })
  await show.main.command({ type: 'goto', id: 'shore', step: 2 })
  expect(show.play().backTarget).toBeUndefined()
  await show.main.command({ type: 'goto', id: 'detail' })

  const preview = nextOnRoute(show.deck(), show.play())
  await show.main.command({ type: 'next' })

  expect(preview).toEqual({ slideId: 'shore', index: 1, step: 2, steps: 2 })
  expect(show.play()).toMatchObject(preview!)
  expect(show.play().backTarget).toBeUndefined()
})

it('sends the actual Stage position and complete caller stack in the resource-reload handshake', async () => {
  const show = await presentRoute({ route: 'short' })
  const jumpHistory = [{ id: 'shore', step: 2 }, { id: 'marsh', step: 0 }]
  const original = show.stage!.webContents.mainFrame.url
  show.report({ type: 'current', revision: show.deck().revision, route: 'short', jumpHistory,
    current: { id: 'detail', index: -1, step: 0, steps: 0 } })

  await session!.rememberLoopSeconds(3)
  show.report({ type: 'ready' })

  expect(show.stage!.webContents.mainFrame.url).not.toBe(original)
  expect(show.stage!.webContents.send.mock.lastCall![1]).toMatchObject({
    type: 'sync', revision: show.deck().revision, route: 'short',
    position: { slideId: 'detail', index: -1, backTarget: 'marsh', jumpHistory }
  })
})

it('accepts jumps from a runtime-generated build and rejects steps above the reported count', async () => {
  const show = await presentRoute()
  const revision = show.deck().revision
  const start = { id: 'start', index: 0, step: 4, steps: 5 }
  show.report({ type: 'current', revision, current: start })
  const current = { id: 'detail', index: -1, step: 0, steps: 0 }

  show.report({ type: 'current', revision, current, jumpHistory: [{ id: 'start', step: 6 }] })
  expect(show.play().slideId).toBe('start')
  show.report({ type: 'current', revision, current, jumpHistory: [{ id: 'start', step: 4 }] })

  expect(show.play()).toMatchObject({ slideId: 'detail', backTarget: 'start', jumpHistory: [{ id: 'start', step: 4 }] })
  await session!.rememberLoopSeconds(3)
  show.report({ type: 'ready' })
  expect(show.stage!.webContents.send.mock.lastCall![1].position.jumpHistory).toEqual([{ id: 'start', step: 4 }])
})

it('opens only a focused placeholder’s exact slide URL after native confirmation', async () => {
  const { stage, main, report } = await presentRoute()
  const origin = 'https://demo.example'
  const url = origin + '/map?view=1&zoom=2'
  await session!.insertEmbed('start', url, origin)
  report({ type: 'ready' })
  const contents = stage!.webContents as unknown as Electron.WebContents
  const frame = { url: 'about:srcdoc', parent: contents.mainFrame }
  Object.assign(contents, { focusedFrame: frame })

  await main.openEmbedLink(contents, 'javascript:alert(1)')
  await main.openEmbedLink(contents, 'http://remote.example/test')
  await main.openEmbedLink(contents, url + '&extra=data')
  await main.openEmbedLink(contents, url)
  const cancelled = openExternal.mock.calls.length
  frame.url = origin
  await main.openEmbedLink(contents, url)
  frame.url = 'about:srcdoc'
  askOpen.mockResolvedValueOnce({ response: 1 })
  await main.openEmbedLink(contents, url)

  expect(cancelled).toBe(0)
  expect(askOpen).toHaveBeenCalledTimes(2)
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(url)
  main.destroy()
})
