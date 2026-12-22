import { app, BrowserWindow, dialog, ipcMain, screen, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { embedOrigin, onRoute, readableNotes, type ElementInfo } from '@slidewright/core'
import { PhoneRemote } from './phone'
import { saveTalk, TalkRecording } from './record'
import { uiValue } from '../../ui-storage'
import { recordingSize } from '../../../shared/recording'
import type { DeckState } from '../../../shared/ipc'
import type { PageCommand, PageReport, PresentationDeck, PresentationPreferences, PresentationState, PresenterCommand, PresenterEvents, StartOptions, Travel } from '../../../shared/presentation'
import { cataloguePosition, elapsed, initialState, move, nextOnRoute, position, reducePresentation, routeNeighbour, withHistory } from '../../../shared/presentation-state'
import { atomicWrite, missing } from '../../files'
import type { DeckSession } from '../../session'
import { routesAvailable } from '../../../shared/routes'
import { applyInk, validInkChange, type InkMode, type InkStroke } from '../../../shared/ink'
import type { MenuCommand } from '../../../shared/shell'

/** Blocks publish small JSON (4 KB) addressed as slide-id/key. Last writer wins. */
function validBlockState(message: { id?: unknown; state?: unknown }) {
  if (typeof message.id !== 'string' || !/^[a-z][a-z0-9-]*\/[A-Za-z0-9-]+$/.test(message.id)) return false
  const text = JSON.stringify(message.state)
  return text !== undefined && text.length <= 4096
}

/** A lens point is two fractions of the slide, or null when the pointer leaves the preview. */
function validLens(message: { point?: unknown }) {
  const point = message.point as { x?: unknown; y?: unknown } | null | undefined
  return point === null || (!!point && typeof point === 'object' &&
    [point.x, point.y].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1))
}

const supportsProtection = process.platform === 'darwin' || process.platform === 'win32'
const secure = { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false }

function stageSize(area: Electron.Rectangle, ratio: number, preferredWidth = area.width * .85) {
  const width = Math.max(1, Math.floor(Math.min(preferredWidth, area.width - 32, (area.height - 44) * ratio)))
  return { width, height: Math.max(1, Math.round(width / ratio)) }
}

function selectRoute(deck: PresentationDeck, route: string): PresentationDeck {
  return { ...deck, route, slides: deck.catalogue?.filter(slide => onRoute(slide, route)) ?? deck.slides }
}

function deckView(session: DeckSession, route = ''): PresentationDeck {
  const { id, manifest, thumbs, slides, patch, preview, dialect, revision, reload } = session.fullState()
  const routes = routesAvailable({ dialect }) ? manifest.routes : undefined
  if (!routes?.some(r => r.id === route)) route = ''
  const catalogue = slides.map(({ id, stepCount, title, notes, hidden, excludedRoutes }) => ({ id, stepCount, title, notes, hidden, excludedRoutes }))
  return selectRoute({ routes, catalogue, slides: catalogue, id, title: manifest.title, size: manifest.size!, thumbs, source: { ...patch, html: preview ?? patch.html }, notesFormat: dialect?.notes, revision, reload }, route)
}

/** The app has one screen-sharing preference and one presentation on stage at a time. */
export class PresentationService {
  private active?: Presentations
  private protected = true
  private writes: Promise<void> = Promise.resolve()
  constructor(private reportError: (error: unknown) => void,
    private preferencesChanged: (value: PresentationPreferences) => void) {}

  get canOpenPhone() { return !!this.active }
  openPhone() { this.active?.openPhone() }
  /** View → Map while presenting toggles the Stage's map of the talk. */
  get mapOpen() { return !!this.active?.mapOpen }
  toggleMap() { return this.active?.command({ type: 'map' }) }
  /** Present menu items for ink, shown while a presentation runs. */
  inkMenu(): MenuCommand[] {
    const enabled = !!this.active?.canDraw
    return [{ id: 'inkDraw', label: 'Draw on Slides', menu: 'Present', enabled, checked: enabled && !!this.active?.drawing },
      { id: 'inkClear', label: 'Clear All Ink', menu: 'Present', enabled }]
  }
  runInk(id: string) {
    if (id === 'inkDraw') this.active?.toggleDrawing()
    else this.active?.clearInk()
  }
  get protection() { return supportsProtection && this.protected }
  claim(owner: Presentations) {
    if (this.active !== owner && this.active && !this.active.stop()) return false
    this.active = owner
    return true
  }
  release(owner: Presentations) { if (this.active === owner) this.active = undefined }
  async preferences(enabled?: boolean): Promise<PresentationPreferences> {
    if (enabled !== undefined) {
      if (!supportsProtection || typeof enabled !== 'boolean') throw new Error('Unsupported screen sharing setting')
      const write = this.writes.catch(this.reportError).then(async () => {
        await atomicWrite(app.getPath('userData'), 'presenter.json', JSON.stringify({ protected: enabled }))
        this.protected = enabled
        this.active?.updateProtection(enabled)
        this.preferencesChanged({ supported: true, protected: enabled })
      })
      this.writes = write
      await write
    }
    return { supported: supportsProtection, protected: supportsProtection && this.protected }
  }

  async register() {
    try {
      const saved = JSON.parse(await readFile(join(app.getPath('userData'), 'presenter.json'), 'utf8'))
      this.protected = saved?.protected !== false
    } catch (e) { if (!missing(e)) this.reportError(e) }

    function presenter(service: PresentationService, e: IpcMainInvokeEvent) {
      const owner = service.active
      if (!owner?.trustedPresenter(e)) throw new Error('Unknown presenter frame')
      return owner
    }
    ipcMain.handle('sw:connectPresenter', e => presenter(this, e).connect())
    ipcMain.handle('sw:presenterCommand', (e, action: PresenterCommand) => presenter(this, e).command(action))
    ipcMain.on('sw:stageReport', (e, loadedURL: string, message: PageReport) => this.active?.stageReport(e, loadedURL, message))
    const displaysChanged = () => this.active?.publish()
    screen.on('display-added', displaysChanged)
    screen.on('display-removed', displaysChanged)
    screen.on('display-metrics-changed', displaysChanged)
  }
}

export class Presentations {
  private phone?: PhoneRemote
  private openingLink = false
  private active?: {
    presenter: BrowserWindow; stage?: BrowserWindow; deck: PresentationDeck; play: PresentationState
    runtimeSteps: Map<string, number>; ready: boolean; stageURL: string; scroll: boolean; loop: boolean
    /** Keyboard focus is inside a web page on the Stage, where the page's own keys cannot be seen. */
    embedFocus?: boolean
    /** How the Stage moves between slides, for decks whose player has a map. */
    travel?: Travel
    map: boolean
    /** Record talk: the Slides window shows the deck through a canvas of this size (`<width>x<height>`). */
    record?: string
    /** Ink lasts for the talk and is never written to the deck. */
    ink: Map<string, InkStroke>; inkMode: InkMode
  }
  private recording?: TalkRecording
  /** Requests to present that are still saving the deck, before their windows open. */
  private saving = new Set<StartOptions>()
  constructor(private editor: () => BrowserWindow, private session: () => DeckSession,
    private rendererURL: string, private preload: string, private reportError: (error: unknown) => void,
    private refreshMenu: () => void, private service: PresentationService,
    private accent: () => string) {}

  openPhone() {
    const active = this.active
    if (!active) return
    if (active.presenter.isMinimized()) active.presenter.restore()
    active.presenter.show()
    this.phone?.status()
    this.send('openLink', null)
  }

  updateAccent() { this.send('accent', this.accent()) }

  get mapOpen() { return !!this.active?.map }

  trustedPresenter(e: IpcMainInvokeEvent) {
    return this.isPresenter(e.sender) && e.senderFrame === e.sender.mainFrame && e.senderFrame.url === this.presenterURL()
  }
  connect() {
    this.updateAccent()
    this.send('deck', this.active!.deck)
    this.publish()
    const { inkMode, ink } = this.active!
    if (inkMode.drawing || inkMode.colour) this.send('inkMode', inkMode)
    for (const stroke of ink.values()) this.send('ink', { type: 'stroke', stroke })
  }
  updateProtection(enabled: boolean) {
    this.active?.presenter.setContentProtection(enabled)
    this.publish()
  }
  stageReport(e: IpcMainEvent, loadedURL: string, message: PageReport) {
    const active = this.active
    if (!active?.stage || e.sender !== active.stage.webContents || e.senderFrame !== e.sender.mainFrame ||
        loadedURL !== active.stageURL || !e.senderFrame.url.startsWith('deck://' + active.deck.id + '/') || !message) return
    if (message.type === 'ready') { active.ready = true; this.syncStage(); this.replayInk(); this.recording?.begin(); return }
    if (message.type === 'recording' || message.type === 'recordData') { this.recording?.report(message); return }
    if (message.type === 'ink') {
      if (validInkChange(message.change) && applyInk(active.ink, message.change)) this.send('ink', message.change)
      return
    }
    if (message.type === 'inkMode') { this.setInkMode(message); return }
    if (message.type === 'embedFocus') { active.embedFocus = message.value === true; return }
    if (message.type === 'map') {
      active.map = message.open === true
      this.publish()
      this.refreshMenu()
      return
    }
    if (message.type === 'blockState') {
      if (validBlockState(message)) this.send('blockState', { type: 'blockState', id: message.id, state: message.state })
      return
    }
    if (message.type !== 'current' || message.revision !== active.deck.revision || !message.current) return
    const { index, id, step, steps } = message.current
    if (!Number.isSafeInteger(index) || typeof id !== 'string') return
    const route = message.route ?? ''
    if (route && !active.deck.routes?.some(r => r.id === route)) return
    const changedRoute = route !== active.deck.route
    const deck = changedRoute ? selectRoute(active.deck, route) : active.deck
    const slide = deck.catalogue?.find(s => s.id === id)
    if (index !== deck.slides.findIndex(s => s.id === id)) return
    if (!slide || slide.id !== id || !Number.isSafeInteger(steps) || !Number.isSafeInteger(step) ||
        step < 0 || step > steps) return
    const next = move(active.play, { slideId: id, index, step, steps }, Date.now())
    const history = message.jumpHistory ?? []
    if (!Array.isArray(history) || history.some(entry => !entry || !Number.isSafeInteger(entry.step) || entry.step < 0 ||
        !deck.catalogue?.some(s => s.id === entry.id && entry.step <= (active.runtimeSteps.get(s.id) ?? s.stepCount)))) return
    active.runtimeSteps.set(id, steps)
    const previous = active.play.jumpHistory ?? []
    if (next !== active.play || changedRoute || previous.length !== history.length ||
        history.some((entry, i) => entry.id !== previous[i]?.id || entry.step !== previous[i]?.step)) {
      if (changedRoute) { active.deck = deck; this.send('deck', deck) }
      active.play = withHistory(next, history)
      this.publish()
    }
  }

  private presenterURL() {
    const url = new URL(this.rendererURL)
    url.searchParams.set('presenter', '1')
    return url.href
  }

  isPresenter(contents: Electron.WebContents) { return contents === this.active?.presenter.webContents }

  // A window can be gone before its 'closed' event ends the presentation: a deck script may close the Slides
  // window, for one. Sending to it would throw and leave that clean-up half done.
  private send<K extends keyof PresenterEvents>(event: K, data: PresenterEvents[K]) {
    const presenter = this.active?.presenter
    if (presenter && !presenter.isDestroyed()) presenter.webContents.send('sw:presenter:' + event, data)
  }
  publish() {
    if (!this.active) return
    this.phone?.publish()
    this.send('state', { play: this.active.play, rehearsal: !this.active.stage, protected: this.service.protection, supportsProtection,
      displays: screen.getAllDisplays().map((d, i) => ({ id: d.id, name: d.label || 'Display ' + (i + 1) })),
      ...(this.active.travel && { travel: this.active.travel }), map: this.active.map,
      ...(this.recording && { recording: this.recording.status() }) })
  }
  private toStage(command: PageCommand) {
    const stage = this.active?.ready ? this.active.stage : undefined
    if (stage && !stage.isDestroyed()) stage.webContents.send('sw:stageControl', command)
  }
  private syncStage() {
    const { play, deck } = this.active!
    this.toStage({ type: 'sync', ...(deck.routes?.length && { route: deck.route }), source: deck.source, revision: deck.revision, position: play, blank: play.blank })
  }

  get canDraw() { return !!this.active && !this.active.scroll }
  get drawing() { return !!this.active?.inkMode.drawing }
  toggleDrawing() { this.setInkMode({ drawing: !this.drawing }) }
  clearInk() {
    const active = this.active
    if (!active?.ink.size) return
    const change = { type: 'remove' as const, ids: [...active.ink.keys()] }
    active.ink.clear()
    this.toStage({ type: 'ink', change })
    this.send('ink', change)
  }
  private setInkMode(next: Partial<InkMode>) {
    const active = this.active
    if (!active) return
    const { drawing = active.inkMode.drawing, colour = active.inkMode.colour } = next
    if (typeof drawing !== 'boolean' || (colour !== 0 && colour !== 1)) throw new Error('Unknown ink setting.')
    if (drawing === active.inkMode.drawing && colour === active.inkMode.colour) return
    active.inkMode = { drawing, colour }
    this.toStage({ type: 'inkMode', ...active.inkMode })
    this.send('inkMode', active.inkMode)
    this.refreshMenu()
  }
  /** A reloaded Stage starts without ink. */
  private replayInk() {
    const { inkMode, ink } = this.active!
    if (inkMode.drawing || inkMode.colour) this.toStage({ type: 'inkMode', ...inkMode })
    for (const stroke of ink.values()) this.toStage({ type: 'ink', change: { type: 'stroke', stroke } })
  }

  private loadStage() {
    const active = this.active!
    active.ready = false
    const params = new URLSearchParams({ mode: active.scroll ? 'scroll' : 'present', control: 'stage', r: String(active.deck.reload) })
    if (active.deck.route) params.set('route', active.deck.route)
    if (active.loop) params.set('loop', '')
    if (active.travel) params.set('travel', active.travel)
    active.map = false
    if (active.record) params.set('record', active.record)
    const camera = uiValue('slidewright.camera')
    if (camera) params.set('camera', camera)
    active.stageURL = 'deck://' + active.deck.id + '/__page?' + params
    const url = active.stageURL
    return active.stage?.loadURL(url + '#' + encodeURIComponent(active.play.slideId) + '/' + active.play.step).catch(error => {
      if (active === this.active && active.stageURL === url) throw error
    })
  }

  /** From the moment Record Talk is chosen until the recording has ended one way or another. */
  private get recordingTalk() {
    return [...this.saving].some(options => options.record) || (!!this.active?.record && (this.recording?.open ?? true))
  }

  async startPresentation(sessionId: string, options: StartOptions) {
    const session = this.session()
    if (session.id !== sessionId) throw new Error('The active deck has changed')
    const stageRequested = options.scroll || options.loopSeconds !== undefined
    // Both load the Slides page again, which would end its recording. Saving the loop setting alone does that, so a
    // request is refused before it saves anything, whichever of the two came first.
    if (stageRequested && this.recordingTalk) throw new Error('Stop the recording before choosing Scroll View or Play on a Loop.')
    if (options.record && (this.active || this.saving.size)) throw new Error('End the presentation before recording a talk.')
    this.saving.add(options)
    try {
      if (options.loopSeconds !== undefined) await session.rememberLoopSeconds(options.loopSeconds)
      await session.flush()
    } finally { this.saving.delete(options) }
    // Nothing below waits until the presentation is active, so no other request can come between.
    if (this.session() !== session) throw new Error('The active deck has changed')
    if (options.record && (this.active || options.rehearse || stageRequested || session.dialect.id !== 'slidewright'))
      throw new Error(this.active ? 'End the presentation before recording a talk.' : 'Only Slidewright decks can record a talk.')
    if (stageRequested && this.active && !this.active.stage) this.destroy()
    if (this.active) {
      const existing = this.active
      if (options.route !== undefined && existing.deck.route !== options.route) await this.command({ type: 'route', id: options.route })
      if (stageRequested) {
        this.active.scroll = !!options.scroll
        this.active.loop = options.loopSeconds !== undefined
        await this.loadStage()
        if (this.active !== existing) return
      }
      for (const win of [existing.stage, existing.presenter]) {
        if (win?.isMinimized()) win.restore()
        win?.focus()
      }
      return
    }
    const deck = deckView(session, options.route)
    if (!deck.slides.length) throw new Error('The deck has no visible slides to present')
    const { workArea } = screen.getDisplayMatching(this.editor().getBounds())
    const ratio = deck.size.width / deck.size.height
    if (!this.service.claim(this)) return
    const presenter = new BrowserWindow({ show: false, title: deck.title + ' - Presenter',
      x: workArea.x + 12, y: workArea.y + 12, width: Math.min(1280, workArea.width - 24),
      height: Math.min(820, workArea.height - 24), autoHideMenuBar: true, webPreferences: { ...secure, session: this.editor().webContents.session, preload: this.preload } })
    const start = deck.catalogue?.find(slide => slide.id === options.fromSlideId && !slide.hidden)
    const play = { ...initialState(deck.slides), ...(start && cataloguePosition(deck, start.id)) }
    const travel: Travel | undefined = session.dialect.id === 'slidewright' ? session.state.manifest.travel === 'fly' ? 'fly' : 'cut' : undefined
    const size = options.record && recordingSize(deck.size, options.record.height === 720 ? 720 : 1080)
    const active = this.active = { deck, play, runtimeSteps: new Map<string, number>(), ready: false, travel, map: false,
      ink: new Map<string, InkStroke>(), inkMode: { drawing: false, colour: 0 as const },
      presenter, stage: undefined as BrowserWindow | undefined, stageURL: '', scroll: !!options.scroll, loop: options.loopSeconds !== undefined,
      ...(size && { record: size.width + 'x' + size.height }) }
    try {
      this.phone = new PhoneRemote(session, () => {
        const { deck, play } = active
        const slide = deck.catalogue?.find(s => s.id === play.slideId)
        const raw = slide?.notes ?? ''
        const next = routeNeighbour(deck, play, 1)
        return { route: deck.route, hidden: slide?.hidden, slideId: play.slideId, index: play.index, step: play.step, steps: play.steps,
          count: deck.slides.length, title: slide?.title ?? '', nextTitle: deck.catalogue?.find(s => s.id === next?.slideId)?.title ?? null,
          notes: deck.notesFormat === 'text' ? raw : readableNotes(raw), blank: play.blank,
          elapsedMs: elapsed(play, Date.now()), running: play.startedAt !== null && play.pausedAt === null }
      }, type => this.command({ type }), status => this.send('link', status))
      if (supportsProtection) presenter.setContentProtection(this.service.protection)
      presenter.webContents.setAudioMuted(!options.rehearse)
      if (!options.rehearse) {
        // Only a Slides window that records gets HTML-in-canvas, which it uses to draw the slide area.
        const stage = active.stage = new BrowserWindow({ show: false, title: deck.title + ' - Slides', backgroundColor: '#000000',
          x: workArea.x + 16, y: workArea.y + 16, ...stageSize(workArea, ratio),
          useContentSize: true, autoHideMenuBar: true, webPreferences: { ...secure, session: this.editor().webContents.session, preload: this.preload,
            ...(active.record && { enableBlinkFeatures: 'CanvasDrawElement' }) } })
        stage.setAspectRatio(ratio)
        stage.webContents.on('before-input-event', (event, input) => {
          if (input.type !== 'keyDown' || input.control || input.meta || input.alt) return
          // A clicker's page keys still work while a web page on the slide has focus.
          if (this.active?.embedFocus && (input.key === 'PageDown' || input.key === 'PageUp')) {
            event.preventDefault()
            void this.command({ type: input.key === 'PageDown' ? 'next' : 'prev' }).catch(this.reportError)
            return
          }
          // Escape closes the map of the talk before it leaves full screen.
          if (input.key === 'Escape' && this.active?.map) {
            event.preventDefault()
            this.toStage({ type: 'map', open: false })
            return
          }
          if (input.key === 'Escape') this.toStage({ type: 'release' })
          if (active.loop || session.state.manifest.loop) return
          if (input.key === 'Escape' || input.key.toLowerCase() === 'f') {
            event.preventDefault()
            stage.setFullScreen(input.key !== 'Escape' && !stage.isFullScreen())
          }
        })
      }
      for (const win of [active.stage, presenter]) {
        if (!win) continue
        if (process.platform !== 'darwin') win.setMenu(null)
        win.on('focus', this.refreshMenu)
        win.on('page-title-updated', e => e.preventDefault())
        win.on('close', event => { event.preventDefault(); void this.end().catch(this.reportError) })
        win.once('closed', () => { if (this.active === active) this.destroy() })
        win.webContents.once('render-process-gone', () => { if (this.active === active) this.destroy() })
      }
      if (options.record) {
        this.recording = await TalkRecording.create(session.dir, options.record, command => this.toStage(command), () => this.publish(),
          (message, kept) => {
            if (presenter.isDestroyed()) { this.reportError(new Error(message)); return }
            void dialog.showMessageBox(presenter, { type: 'warning',
              message: kept ? 'Recording interrupted' : 'The talk could not be recorded',
              detail: kept ? message + ' The earlier video is in .slidewright/recordings. Reopen the deck to save it.' : message
            }).catch(this.reportError)
          })
      }
      await Promise.all([this.loadStage(), presenter.loadURL(this.presenterURL())])
      if (this.active !== active) return
      active.stage?.show()
      presenter.show()
      this.refreshMenu()
    } catch (error) {
      if (this.active === active) { this.destroy(); throw error }
    }
  }

  changed(state: DeckState) {
    const active = this.active
    if (!active || state.id !== active.deck.id) return
    const old = active.deck
    if (old.slides.every(s => state.slides.find(x => x.id === s.id)?.stepCount === s.stepCount) && old.reload === state.reload && !Object.keys(state.patch.html).length &&
        old.source.order.join(' ') === state.patch.order.join(' ')) {
      old.thumbs = state.thumbs
      this.send('thumbs', state.thumbs)
      return
    }
    const deck = active.deck = deckView(this.session(), old.route)
    this.phone?.deckChanged()
    const kept = deck.slides.findIndex(slide => slide.id === active.play.slideId)
    const fallback = Math.min(Math.max(0, active.play.index), deck.slides.length - 1)
    const detached = kept < 0 && active.play.index < 0 && deck.catalogue?.find(s => s.id === active.play.slideId)
    if (detached) active.play = { ...active.play, steps: detached.stepCount, step: Math.min(active.play.step, detached.stepCount) }
    else active.play = { ...active.play, ...position(deck.slides, kept < 0 ? fallback : kept, kept < 0 ? 0 : active.play.step) }
    // The refreshed player clamps saved builds against its own cues, including those added by deck.js.
    const history = (active.play.jumpHistory ?? []).filter(entry => deck.catalogue?.some(s => s.id === entry.id))
    active.play = withHistory(active.play, history)
    active.presenter.setTitle(deck.title + ' - Presenter')
    active.stage?.setTitle(deck.title + ' - Slides')
    this.send('deck', deck)
    this.publish()
    if (old.reload === deck.reload) this.syncStage()
    else {
      const stage = active.stage
      if (stage && old.size.width / old.size.height !== deck.size.width / deck.size.height) {
        const ratio = deck.size.width / deck.size.height
        stage.setAspectRatio(ratio)
        if (!stage.isFullScreen()) {
          const { workArea } = screen.getDisplayMatching(stage.getBounds())
          const { width, height } = stageSize(workArea, ratio, stage.getContentSize()[0])
          stage.setContentSize(width, height)
        }
      }
      const kept = this.recording?.interrupt()
      if (kept) void saveTalk(kept, deck.title, active.presenter, 'The recording stopped because the deck’s files changed.').catch(this.reportError)
      void this.loadStage()?.catch(this.reportError)
    }
  }

  async command(action: PresenterCommand) {
    const active = this.active!
    switch (action.type) {
      case 'route': {
        if (action.id && !active.deck.routes?.some(r => r.id === action.id)) throw new Error('Unknown route.')
        active.deck = selectRoute(active.deck, action.id)
        active.play = { ...active.play, index: active.deck.slides.findIndex(s => s.id === active.play.slideId) }
        this.toStage(action)
        this.send('deck', active.deck)
        this.publish()
        return
      }
      case 'back': {
        if (active.stage) { this.toStage(action); return }
        const history = active.play.jumpHistory ?? []
        const last = history.at(-1)
        const caller = last && cataloguePosition(active.deck, last.id, last.step)
        if (caller) active.play = withHistory(move(active.play, caller, Date.now()), history.slice(0, -1))
        this.publish()
        return
      }
      case 'link':
        switch (action.action) {
          case 'open': this.openPhone(); return
          case 'start': await this.phone?.start(action.address); return
          case 'stop': this.phone?.stop(); this.phone?.status(); return
          case 'audience':
            if (typeof action.enabled !== 'boolean') throw new Error('Expected an audience switch setting.')
            await this.phone?.audience(action.enabled); return
        }
        throw new Error('Unknown phone remote action')
      case 'end': await this.end(action.confirm); return
      case 'record':
        if (action.action === 'stop') {
          const title = active.deck.title
          void this.recording?.stop().then(file => file && saveTalk(file, title, this.active?.presenter ?? this.editor())).catch(this.reportError)
        } else if (action.action === 'pause' || action.action === 'resume') this.recording?.command(action.action)
        return
      case 'protect': await this.service.preferences(action.enabled); return
      case 'fullscreen': {
        const display = screen.getAllDisplays().find(d => d.id === action.display)
        const stage = active.stage
        if (!display || !stage) return
        const enter = () => {
          if (stage.isDestroyed()) return
          const { x, y } = display.workArea
          const ratio = active.deck.size.width / active.deck.size.height
          const { width, height } = stageSize(display.workArea, ratio)
          stage.setPosition(x + 16, y + 16)
          stage.setContentSize(width, height)
          stage.setFullScreen(true)
        }
        if (stage.isFullScreen()) {
          stage.once('leave-full-screen', enter)
          stage.setFullScreen(false)
        } else enter()
        return
      }
      case 'mark': this.toStage(action); return
      case 'ink':
        if (!validInkChange(action.change)) throw new Error('Ink changes must be small strokes.')
        if (applyInk(active.ink, action.change)) this.toStage(action)
        return
      case 'inkMode': this.setInkMode(action); return
      case 'map':
        if (active.stage && !active.scroll && !active.loop) this.toStage({ type: 'map', ...(typeof action.open === 'boolean' && { open: action.open }) })
        return
      case 'travel':
        if (!active.travel || (action.value !== 'cut' && action.value !== 'fly')) throw new Error('This deck cannot change how it moves between slides.')
        active.travel = action.value
        this.toStage({ type: 'travel', value: action.value })
        this.publish()
        return
      case 'lens':
        if (!validLens(action)) throw new Error('Expected a lens point inside the slide.')
        this.toStage({ type: 'lens', point: action.point && { x: action.point.x, y: action.point.y } })
        return
      case 'blockState':
        if (!validBlockState(action)) throw new Error('Block state must be small JSON.')
        this.toStage({ type: 'blockState', id: action.id, state: action.state })
        return
      case 'next': case 'prev':
        if (active.ready && active.stage) { this.toStage({ type: action.type }); return }
        if (active.play.index < 0) {
          const next = action.type === 'next' ? nextOnRoute(active.deck, active.play) : active.play.step > 0 ?
            { ...active.play, step: active.play.step - 1 } : routeNeighbour(active.deck, active.play, -1)
          if (next) {
            const history = active.play.jumpHistory ?? []
            active.play = withHistory(move(active.play, next, Date.now()), action.type === 'next' ? history.slice(0, -1) : history)
            this.publish()
          }
          return
        }
        break
      case 'goto':
        if (typeof action.id !== 'string' || (action.step !== undefined && !Number.isSafeInteger(action.step))) return
        const target = cataloguePosition(active.deck, action.id, action.step)
        if (!target) return
        if (target.index < 0) {
          if (target.slideId === active.play.slideId && target.step === active.play.step) return
          if (active.stage && active.ready) { this.toStage({ type: 'jump', id: action.id, step: action.step }); return }
          const caller = { id: active.play.slideId, step: active.play.step }
          active.play = withHistory(move(active.play, target, Date.now()), [...(active.play.jumpHistory ?? []), caller])
          this.publish()
          return
        }
        break
      case 'first': case 'last': case 'blank': case 'pause': case 'reset': break
      default: throw new Error('Unknown presentation command')
    }
    active.play = reducePresentation(active.deck.slides, active.play, action, Date.now())
    if (action.type === 'blank') this.toStage({ type: 'blank', enabled: active.play.blank })
    else if (['first', 'last', 'goto'].includes(action.type)) this.toStage({ type: 'goto', id: active.play.slideId, step: active.play.step })
    this.publish()
  }

  private confirmEnd(confirm: boolean, recording = false) {
    const active = this.active!
    return !(confirm || recording || elapsed(active.play, Date.now()) > 60000) ||
      dialog.showMessageBoxSync(active.presenter, { type: 'question', message: recording ? 'End this presentation and the recording?' : 'End this presentation?',
        ...(recording && { detail: 'Slidewright then asks where to save the talk.' }),
        buttons: ['Keep presenting', 'End presentation'], defaultId: 0, cancelId: 0 }) === 1
  }

  stop(confirm = false) {
    if (!this.active) return true
    if (!this.confirmEnd(confirm)) return false
    this.destroy()
    return true
  }

  /** End, or close a presentation window: a recording first gets its last second from the Slides window, then can be saved. */
  async end(confirm = false) {
    const recording = this.recording
    if (!this.active || !recording?.open) { this.stop(confirm); return }
    if (!this.confirmEnd(confirm, true)) return
    const title = this.active.deck.title
    const file = await recording.stop()
    this.destroy()
    if (file) await saveTalk(file, title, this.editor())
  }

  isStage(contents: Electron.WebContents) { return !!this.active?.stage && contents === this.active.stage.webContents }

  /** A popup request is untrusted. Only a native confirmation can open the exact authored URL. */
  async openEmbedLink(contents: Electron.WebContents, url: string) {
    const active = this.active
    if (!active?.stage || !this.isStage(contents) || this.openingLink || !active.ready) return
    const frame = contents.focusedFrame
    if (frame?.url !== 'about:srcdoc' || frame.parent !== contents.mainFrame || 'problem' in embedOrigin(url)) return
    const session = this.session()
    if (session.dialect.id !== 'slidewright' || !session.doc.slide(active.play.slideId)) return
    const matches = ({ tag, attrs, children }: ElementInfo): boolean => {
      if (tag === 'iframe' && Object.hasOwn(attrs, 'data-embed') && attrs.src && 'origin' in embedOrigin(attrs.src)) {
        return new URL(attrs.src).href === url
      }
      return children.some(matches)
    }
    if (!session.doc.elements(active.play.slideId).some(matches)) return
    this.openingLink = true
    try {
      const { response } = await dialog.showMessageBox(active.stage, { type: 'question', message: 'Open this page in your browser?',
        detail: url, buttons: ['Cancel', 'Open in Browser'], defaultId: 0, cancelId: 0 })
      if (response === 1 && this.active === active && !active.stage.isDestroyed()) await shell.openExternal(url)
    } finally { this.openingLink = false }
  }

  /** The Slides window may use the microphone only while it records. */
  recordingAudio(contents: Electron.WebContents) { return this.isStage(contents) && !!this.recording?.open }

  destroy() {
    const active = this.active
    // Whatever was recorded stays in the deck's .slidewright folder and is offered next time it opens.
    this.recording?.interrupt()
    this.recording = undefined
    this.phone?.stop()
    this.phone = undefined
    this.active = undefined
    this.service.release(this)
    this.refreshMenu()
    for (const win of [active?.stage, active?.presenter]) if (win && !win.isDestroyed()) win.destroy()
  }
}
