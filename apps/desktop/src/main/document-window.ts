import { type BrowserWindow, clipboard, dialog, Menu, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AppState, Events, Requests } from '../shared/ipc'
import type { RecentDeck } from '../shared/shell'
import type { Dialect } from '../shared/dialect'
import { catalog } from '../shared/commands'
import { images, videos } from './assets'
import { closeStep } from './close'
import { FocusedEdits } from './focused-edits'
import { VoiceReview, suspendVoice } from './features/voice/review'
import { DeckSession } from './session'
import { Thumbnailer } from './thumbs'
import { restoreWindow, saveWindow } from './window-state'
import { claudeFeature } from './features/claude'
import { deckCommands } from './features/decks'
import { exportCommands } from './features/export'
import { historyFeature } from './features/history/commands'
import { Presentations, type PresentationService } from './features/present'
import { readContent, copyToClipboard, hasDeckContent } from './system-clipboard'
import { serveDeck } from './protocol'
import { approveResources } from './resource-permissions'
import { embedOrigin, type Op } from '@slidewright/core'
import { askForEmbeds, type EmbedPermissions } from './features/embeds/permissions'
import type { MediaRule } from './features/present/media'
import { hasCameraElement } from '../shared/camera'
import { offerKeptTalks } from './features/present/record'

interface Services {
  resources: string
  profile: string
  preload: string
  pdfPreload: string
  renderer: string
  origin: string
  runtimeVersion: string
  recent(): RecentDeck[]
  opened(deck: DeckSession): Promise<void>
  changed(deck: DeckSession): void
  open(path: string): Promise<void>
  imported(result: Events['imported']): void
  defaultFolder(): string
  refreshMenu(): void
  /** The app brought this window forward. macOS may withhold focus while another app is in front. */
  activated(window: DocumentWindow): void
  presentation: PresentationService
  accent(): string
  clipboardChanged(hasSlides: boolean): void
  embeds: EmbedPermissions
}

export class DocumentWindow {
  session?: DeckSession
  private thumbs?: Thumbnailer
  private approvedResources: string[] = []
  /** Closes the question about a deck's resources when its window closes. */
  private asking?: AbortController
  private saving = false
  private stylesDraft = false
  private readonly edits = new FocusedEdits()
  private closeTask?: Promise<boolean>
  private opening?: Promise<void>
  private listening = false
  private pendingNotice?: string
  private pendingCommand?: string
  private pendingReport?: Events['imported']
  private readonly claude: ReturnType<typeof claudeFeature>
  private readonly voice: VoiceReview
  readonly presentation: Presentations
  private readonly history: ReturnType<typeof historyFeature>
  menu = catalog({ deck: null, active: null, selected: [] })
  private importQueue = Promise.resolve()
  private readonly decks: ReturnType<typeof deckCommands>
  readonly requests: ReturnType<DocumentWindow['handlers']>

  constructor(readonly editor: BrowserWindow, private services: Services) {
    const deck = () => this.deck()
    this.voice = new VoiceReview(services.profile, deck, event => this.send('voiceEvent', event), this.notice)
    const stopVoice = () => { void this.voice.close().catch(this.notice) }
    editor.once('closed', stopVoice)
    editor.webContents.on('render-process-gone', () => { void this.voice.suspend().catch(this.notice) })
    this.claude = claudeFeature(deck, services.resources, (deckId, event) => this.send('claudeEvent', { deckId, event }),
      services.open, services.defaultFolder, editor.webContents.session, () => this.closing)
    this.history = historyFeature(deck, editor.webContents.session)
    this.presentation = new Presentations(() => editor, () => {
      if (this.closing) throw new Error('Document window is closing')
      return deck()
    }, services.renderer, services.preload,
      this.notice, services.refreshMenu, services.presentation, services.accent)
    this.decks = deckCommands(() => editor, () => services.recent().map(r => r.path), services.resources,
      services.open, services.defaultFolder, services.pdfPreload, message => this.send('importProgress', message))
    this.requests = this.handlers()
  }

  /** The camera only for a deck with a camera element (the editor's Show camera, the Slides window); the microphone only while recording. */
  allowsMedia: MediaRule = (contents, url, kinds) => {
    const session = this.session
    if (!session || !url.startsWith('deck://' + session.id + '/')) return false
    if (contents !== this.editor.webContents && !this.presentation.isStage(contents)) return false
    return kinds.every(kind => kind === 'video' ? hasCameraElement(session.doc.source) : this.presentation.recordingAudio(contents))
  }

  get folder() { return this.session?.dir }
  get closing() { return !!this.closeTask }
  private deck() {
    if (!this.session) throw new Error('Open a deck first')
    return this.session
  }
  private state(): AppState { return { deck: this.session?.fullState() ?? null, recent: this.services.recent() } }
  send<K extends keyof Events>(event: K, value: Events[K]) {
    if (!this.editor.isDestroyed()) this.editor.webContents.send('sw:' + event, value)
  }
  notice = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    if (this.listening) this.send('notice', message)
    else this.pendingNotice = message
  }
  command(id: string) {
    if (this.listening) this.send('command', id)
    else this.pendingCommand = id
  }
  showImport(report: Events['imported']) {
    if (this.listening) this.send('imported', report)
    else this.pendingReport = report
  }
  focus() {
    if (this.editor.isMinimized()) this.editor.restore()
    this.editor.show()
    this.editor.focus()
    this.services.activated(this)
  }
  private updateEdited() {
    if (process.platform === 'darwin') this.editor.setDocumentEdited(this.saving || this.edits.hasDraft || this.stylesDraft)
  }
  serve(raw: string) {
    const url = new URL(raw)
    const session = this.claude.renderSession(url.host) ?? this.session
    return serveDeck(raw, session, this.services.resources, this.services.origin,
      this.claude.work(url.pathname.split('/')[2], url.host), this.history.thumbnail,
      declared => session ? this.services.embeds.allowed(session.dir, declared) : [], session === this.session ? this.approvedResources : [])
  }
  /** A frame inside one of this deck's pages may show an allowed web page, and that page's own frames. */
  canEmbed(contents: Electron.WebContents, frame: Electron.WebFrameMain | null | undefined, url: URL) {
    const session = this.session
    if (!session || !frame || contents.session !== this.editor.webContents.session || !/^https?:$/.test(url.protocol)) return false
    const page = 'deck://' + session.id + '/'
    let embed = frame
    while (embed.parent && !embed.parent.url.startsWith(page)) embed = embed.parent
    if (!embed.parent) return false
    const origin = embed === frame ? url.origin : new URL(embed.url).origin
    return this.services.embeds.allowed(session.dir, session.state.manifest.embeds ?? []).includes(origin)
  }
  private askEmbeds(session: DeckSession, origins: string[]) {
    return askForEmbeds(this.services.embeds, session.dir, origins, async host => (await dialog.showMessageBox(this.editor, {
      type: 'question', message: 'This deck wants to show pages from ' + host + '. Allow?',
      detail: 'The page loads inside its slide while you present or try it. Change this in Settings → Web Pages.',
      buttons: ['Allow', 'Don’t Allow'], defaultId: 0, cancelId: 1 })).response === 0)
  }
  canNavigate(contents: Electron.WebContents, url: URL) {
    if (url.protocol !== 'deck:' || url.host !== this.session?.id) return false
    if (this.presentation.isPresenter(contents)) return url.pathname === '/__page'
    if (contents !== this.editor.webContents) return false
    const work = /^\/__ai\/([a-f\d-]+)\/__page$/.exec(url.pathname)
    return url.pathname === '/__page' || /^\/__history\/[A-Za-z0-9_-]+\/__page$/.test(url.pathname) ||
      !!(work && this.claude.work(work[1], url.host))
  }

  open(folder: string, dialects: Dialect[], cascade?: Electron.Rectangle) {
    if (this.session || this.closing || this.opening) throw new Error('Document window is in use')
    this.opening = this.load(folder, dialects, cascade).finally(() => { this.opening = undefined })
    return this.opening
  }
  private async load(folder: string, dialects: Dialect[], cascade?: Electron.Rectangle) {
    const { editor, services } = this
    const errors: string[] = []
    const next = await DeckSession.open(folder, { dialects, templates: join(services.resources, 'runtime/themes/default/templates.html'),
      runtimeVersion: services.runtimeVersion,
      error: error => { if (this.session) this.notice(error); else errors.push(error.message) },
      pendingSave: (id, value) => {
        if (this.session?.id === id) { this.saving = value; this.updateEdited() }
      },
      changed: deck => {
        if (!this.session || this.session.id !== deck.id) return
        editor.setTitle(deck.manifest.title + ' — Slidewright')
        services.changed(this.session)
        this.send('state', { recent: services.recent(), deck })
        this.presentation.changed(deck)
        this.thumbs?.update()
      }
    })
    // An open can finish after Quit timed out waiting for it, or after a close was refused.
    if (this.closeTask) await this.closeTask
    if (editor.isDestroyed()) { await next.close(); return }
    const { signal } = this.asking = new AbortController()
    this.approvedResources = await approveResources(next, async origin => {
      if (editor.isDestroyed() || this.closing) return 'stop'
      // A newly created document can still be hidden. Show it before attaching a modal sheet.
      if (!editor.isVisible()) editor.show()
      const { response } = await dialog.showMessageBox(editor, {
        signal, type: 'warning', message: 'Allow this deck to load resources from ' + origin + '?',
        detail: 'While this deck is open, its scripts could send slide content and speaker notes to this site.' +
          (next.dialect.id === 'slidewright' ? '' : ' This format can also run scripts from the site.'),
        buttons: ['Block All Remaining', 'Block This Site', 'Allow This Site'], defaultId: 0, cancelId: 0 })
      return response === 2 ? 'allow' : response === 1 ? 'deny' : 'stop'
    }).catch(error => { this.notice(error); return [] })
    this.asking = undefined
    // The window can also close while the question is open.
    if (this.closeTask) await this.closeTask
    if (editor.isDestroyed()) { await next.close(); return }
    next.approveResources(this.approvedResources)
    this.session = next
    this.thumbs = new Thumbnailer(next, this.notice, editor.webContents.session)
    await restoreWindow(editor, services.profile, next.dir, cascade)
    if (this.closeTask) await this.closeTask
    if (editor.isDestroyed()) return
    if (process.platform === 'darwin') editor.setRepresentedFilename(next.dir)
    editor.setTitle(next.state.manifest.title + ' — Slidewright')
    this.updateEdited()
    this.send('state', this.state())
    if (errors.length) this.notice(errors.join('\n'))
    this.thumbs.update()
    await services.opened(next)
    void offerKeptTalks(next.dir, () => next.state.manifest.title, editor).catch(this.notice)
  }

  importFile(file?: string) {
    const work = this.importQueue.then(async () => {
      if (this.closing || this.editor.isDestroyed()) throw new Error('The import window closed before the next import could start.')
      const result = await this.decks.importDeck(file)
      if (result && (result.pdf || result.issues.length)) this.services.imported(result)
      return result
    })
    // A cancelled or failed import releases the picker for the next request.
    this.importQueue = work.then(() => {}, () => {})
    return work
  }

  private handlers() {
    const { editor, services } = this
    const deck = () => this.deck()
    const current = (id: string) => {
      if (deck().id !== id) throw new Error('The active deck has changed')
      return deck()
    }
    const send = this.send.bind(this)
    const travel = async (redo: boolean) => {
      const label = await deck().travel(redo)
      if (label) send('notice', (redo ? 'Redid ' : 'Undid ') + label)
    }
    return {
      ...this.voice.requests, ...this.claude.requests, ...this.history.requests, ...this.decks,
      ...exportCommands(() => editor, deck, (id, message) => send('exportProgress', { id, message })),
      importDeck: () => this.importFile(),
      runtimeSteps: async (id, reload, slide, count) => { if (this.session?.id === id) this.session.runtimeSteps(reload, slide, count) },
      setTravel: async (id, travel) => { if (this.session?.id === id) await this.session.setTravel(travel) },
      menuState: async commands => { this.menu = commands; services.refreshMenu() },
      nativeMenu: async (items, point) => {
        if (!items.length) return null
        return new Promise(resolve => {
          const menu = Menu.buildFromTemplate(items.map(i => ({ id: i.id, label: i.label, enabled: i.enabled !== false,
            ...(i.checked !== undefined && { type: 'checkbox', checked: i.checked }), click: () => resolve(i.id) })))
          menu.popup({ window: editor, ...(point && { x: Math.round(point.x), y: Math.round(point.y) }), callback: () => setImmediate(() => resolve(null)) })
        })
      },
      confirmDelete: async label => (await dialog.showMessageBox(editor, { type: 'question', message: label,
        buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0 })).response === 1,
      shellCommand: async (id: string) => {
        const folder = deck().dir
        if (id === 'reveal') { shell.showItemInFolder(folder); return }
        if (id !== 'terminal') throw new Error('Unknown document command')
        if (process.platform === 'darwin') await promisify(execFile)('/usr/bin/open', ['-a', 'Terminal', folder])
        else if (process.platform === 'win32') await promisify(execFile)('wt.exe', ['-d', folder])
        else await promisify(execFile)('x-terminal-emulator', [], { cwd: folder })
      },
      state: async () => {
        this.listening = true
        if (this.pendingCommand || this.pendingReport || this.pendingNotice) send('state', this.state())
        if (this.pendingNotice) { send('notice', this.pendingNotice); this.pendingNotice = undefined }
        if (this.pendingCommand) { send('command', this.pendingCommand); this.pendingCommand = undefined }
        if (this.pendingReport) {
          send('imported', this.pendingReport)
          this.pendingReport = undefined
        }
        void hasDeckContent().then(value => send('slideClipboard', value)).catch(this.notice)
        return this.state()
      },
      editing: async (source, value) => {
        if (source === 'styles') this.stylesDraft = value
        else this.edits.set(source, value)
        this.updateEdited()
      },
      editsFinished: async (token, error) => { this.edits.acknowledge(token, error) },
      applyDeckStyles: (id, path, original, css) => {
        const session = deck()
        if (session.id !== id) throw new Error('The open deck changed')
        return session.applyDeckStyles(path, original, css)
      },
      applySlideSource: (id, slide, original, html) => {
        const session = deck()
        if (session.id !== id) throw new Error('The open deck changed')
        return session.applySlideSource(slide, original, html)
      },
      geometry: (id, commit, label) => {
        const session = deck()
        if (session.id !== id) throw new Error('The active deck has changed')
        return session.commitGeometry(commit, label)
      },
      image: async (id, slide, ref, file) => {
        const session = deck()
        if (id !== session.id) throw new Error('The active deck has changed')
        if (!file) {
          const video = ref && session.doc.element(ref)?.tag === 'video'
          const choice = await dialog.showOpenDialog(editor, { properties: ['openFile'],
            filters: [{ name: video ? 'Videos' : 'Images', extensions: video ? videos : images }] })
          if (choice.canceled || !choice.filePaths[0]) return null
          file = { name: choice.filePaths[0], bytes: await readFile(choice.filePaths[0]) }
        }
        return session.importAsset(slide, ref, file.name, Buffer.from(file.bytes))
      },
      reveal: async () => { shell.showItemInFolder(deck().dir) },
      editRoute: (id, edit) => {
        if (deck().id !== id) throw new Error('The open deck has changed.')
        return deck().editRoute(edit)
      },
      apply: (ops, label) => deck().apply(ops, label),
      rename: title => deck().rename(title),
      setDeckFocus: (id, on) => {
        if (deck().id !== id) throw new Error('The open deck has changed.')
        if (typeof on !== 'boolean') throw new Error('Expected on or off.')
        return deck().setDeckFocus(on)
      },
      undo: () => travel(false), redo: () => travel(true),
      insert: (template, at) => deck().insertTemplate(template, at),
      copy: async (ids, elements) => {
        services.clipboardChanged(await copyToClipboard(deck(), ids, elements))
      },
      paste: async (at, target) => {
        const session = deck()
        const copy = await readContent()
        if (!copy) return []
        if (copy.kind === 'slides') return session.paste(copy, at)
        return { elements: target ? await session.pasteElements(copy, target.parent, target.index) : [] }
      },
      editText: async action => {
        if (action === 'copy' || action === 'cut' || action === 'paste' || action === 'selectAll' || action === 'delete') editor.webContents[action]()
      },
      copyId: async id => { await clipboard.writeText(id) },
      present: async (id, options) => {
        await suspendVoice()
        const session = deck()
        if (session.dialect.id === 'slidewright') await this.askEmbeds(session, session.state.manifest.embeds ?? [])
        return this.presentation.startPresentation(id, options)
      },
      allowEmbeds: async id => {
        const session = current(id)
        return session.dialect.id === 'slidewright' && this.askEmbeds(session, session.state.manifest.embeds ?? [])
      },
      insertEmbed: async (id, slide, url) => {
        const session = current(id)
        const checked = embedOrigin(url)
        if ('problem' in checked) throw new Error(checked.problem)
        await this.askEmbeds(session, [checked.origin])
        return session.insertEmbed(slide, url.trim(), checked.origin)
      },
      blockSource: async (id, name) => current(id).blockSource(name),
      applyBlockFiles: (id, ops, label, files) => current(id).applyBlockFiles(ops, label, files),
      applyDelete: async (id, ops: Op[], label) => {
        const session = current(id)
        const unused = session.unusedBlockFiles(ops)
        const remove = unused.length > 0 && (await dialog.showMessageBox(editor, { type: 'question',
          message: 'Also remove the files of this interactive block?', detail: unused.join('\n') + '\n\nNo other slide uses them. Undo brings them back.',
          buttons: ['Keep Files', 'Remove Files'], defaultId: 1, cancelId: 0 })).response === 1
        if (remove) await session.applyBlockFiles(ops, label, Object.fromEntries(unused.map(path => [path, null])))
        else await session.apply(ops, label)
      }
    } satisfies Partial<Requests>
  }

  close(): Promise<boolean> {
    if (this.editor.isDestroyed()) return Promise.resolve(true)
    this.closeTask ??= this.finishClose().catch(error => { this.notice(error); return false })
      .finally(() => { this.closeTask = undefined })
    return this.closeTask
  }
  private async finishClose() {
    const { editor } = this
    if (this.claude.busy() || this.stylesDraft) {
      const detail = [this.claude.busy() && 'A Claude request is running.', this.stylesDraft && 'Deck Styles has an unapplied draft.'].filter(Boolean).join(' ')
      const answer = await dialog.showMessageBox(editor, { type: 'question', message: 'Close this window?', detail,
        buttons: ['Keep Open', 'Close Window'], defaultId: 0, cancelId: 0 })
      if (answer.response !== 1) return false
    }
    if (!this.presentation.stop()) return false
    this.asking?.abort()
    if (this.session && !editor.webContents.isCrashed()) {
      await this.edits.finish(token => this.send('finishEdits', token), true)
    }
    await closeStep('stopping the voice review', this.voice.close(), 5000)
    await this.requests.cancelImport()
    for (const child of editor.getChildWindows()) child.destroy()
    await closeStep('closing Claude', this.claude.close(), 5000)
    if (this.session) {
      await closeStep('saving document changes', this.session.flush(), 5000)
      await saveWindow(editor, this.services.profile, this.session.dir)
      await this.session.close()
    }
    this.history.close()
    await this.thumbs?.close()
    editor.destroy()
    return true
  }
}
