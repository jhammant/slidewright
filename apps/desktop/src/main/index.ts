import { app, BrowserWindow, Menu, nativeTheme, systemPreferences, dialog, ipcMain, protocol, session as electronSession, shell } from 'electron'
import { quietWindows } from './quiet'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import type { Events, Requests } from '../shared/ipc'
import type { RecentDeck } from '../shared/shell'
import { catalog } from '../shared/commands'
import { shareUiStorage } from './ui-storage'
import { speechAvailability, speechDevices, speechLocales } from './features/voice/speech'
import { quitDocuments } from './close'
import { DocumentWindow } from './document-window'
import { WindowRegistry } from './window-registry'
import { hasDeckContent } from './system-clipboard'
import { slidewright } from './dialects/slidewright'
import { revealjs } from './dialects/revealjs'
import { loadDialects } from './dialects/loader'
import { PresentationService } from './features/present'
import { claudeSettingsRequests } from './features/claude'
import type { DeckSession } from './session'
import { atomicWrite, missing } from './files'
import { helpLinks, menuStructure, menuTemplate, updateMenuItems } from './menu'
import { readRecent, remember } from './recents'
import { installService, removeService, serviceInstalled, servicesDirectory } from '../../scripts/finder-service.mjs'
import { openTarget, slideFromSource } from './open-target'
import { launchPaths, folderFromUrl } from './launch'
import { saveOpenFolders, startupFolders } from './window-state'
import { preferences } from './preferences'
import { checkForUpdate } from './update-check'
import { requestPath, resource } from './protocol'
import { EmbedPermissions } from './features/embeds/permissions'
import { allowMedia } from './features/present/media'

const out = fileURLToPath(new URL('../', import.meta.url))
const resources = app.isPackaged ? join(process.resourcesPath, 'slidewright') : join(out, 'resources')
const templates = join(resources, 'runtime/themes/default/templates.html')
const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const editorOrigin = devUrl ? new URL(devUrl).origin : 'app://editor'
const secure = { sandbox: true, contextIsolation: true, nodeIntegration: false }
protocol.registerSchemesAsPrivileged(['deck', 'app'].map(scheme => ({
  scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
})))

const renderer = devUrl || 'app://editor/index.html'
const preload = join(out, 'preload/index.cjs')
const documents = new WindowRegistry<DocumentWindow>()
let embeds: EmbedPermissions
const presentation = new PresentationService(notice, value => settingsWindow?.webContents.send('sw:presentingChanged', value))
let pluginFolders: string[] = []
let runtimeVersion = ''
let recent: RecentDeck[] = []
let recentWrites = Promise.resolve()
let uiStorage: ReturnType<typeof shareUiStorage> | undefined
let settingsWindow: BrowserWindow | undefined
let prefs: ReturnType<typeof preferences>
let ready = false
let quitting = false
let allowQuit = false
const pendingPaths: string[] = []
let openQueue = Promise.resolve()
const primary = app.requestSingleInstanceLock({ folder: process.env.SLIDEWRIGHT_OPEN || '' })
if (!primary) app.quit()

function focused() { return documents.active(BrowserWindow.getFocusedWindow()?.webContents.id) }
function broadcast<K extends keyof Events>(name: K, value: Events[K]) {
  for (const doc of documents.all()) doc.send(name, value)
}
function notice(error: unknown) {
  const target = focused() ?? documents.last()
  if (target) target.notice(error)
  else console.warn(error instanceof Error ? error.message : String(error))
}

function installedDialects(folder?: string) {
  const folders = [...recent.map(r => r.path), ...documents.all().flatMap(d => d.folder ? [d.folder] : [])]
  if (folder) folders.push(folder)
  return loadDialects([slidewright(templates), revealjs], app.getPath('userData'), pluginFolders, folders)
}
function persistRecent() {
  const content = JSON.stringify(recent)
  recentWrites = recentWrites.catch(notice).then(() => atomicWrite(app.getPath('userData'), 'recent.json', content))
  return recentWrites
}
function updateRecent(session: DeckSession) {
  const entry = recent.find(r => r.path === session.dir)
  if (!entry) return
  const first = session.state.slides[0]?.id
  const hash = first && session.state.thumbs[first]
  const thumbnail = hash ? first + '.' + hash + '.png' : undefined
  if (entry.title === session.state.manifest.title && entry.thumbnail === thumbnail) return
  entry.title = session.state.manifest.title
  entry.thumbnail = thumbnail
  broadcast('recentsChanged', recent)
  refreshMenu()
  void persistRecent().catch(notice)
}

async function rememberOpen(deck: DeckSession) {
  recent = remember(recent, deck.dir, deck.state.manifest.title)
  updateRecent(deck)
  app.addRecentDocument(deck.dir)
  broadcast('recentsChanged', recent)
  refreshMenu()
  await persistRecent()
}

let updateCheck: Promise<void> | undefined
/** Windows can open together, so they share one check. */
function checkUpdates() {
  updateCheck ??= checkForUpdate({ packaged: app.isPackaged, current: app.getVersion(), state: prefs.checks(),
    save: prefs.update, fetch, now: Date.now }).then(showUpdate).finally(() => { updateCheck = undefined })
}
function showUpdate() {
  broadcast('shellChanged', prefs.info())
  refreshMenu()
}
async function openUpdate() {
  const { update } = prefs.info()
  if (update) await shell.openExternal(update.url)
}

async function showSettings(tab = 'General') {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('sw:settingsTab', tab)
    settingsWindow.show()
    settingsWindow.focus()
    return
  }
  const win = settingsWindow = new BrowserWindow({ title: 'Settings', width: 590, height: 570, resizable: false,
    minimizable: false, fullscreenable: false, show: false,
    webPreferences: { ...secure, preload, partition: 'settings' } })
  win.on('focus', refreshMenu)
  win.once('closed', () => { settingsWindow = undefined; refreshMenu() })
  await win.loadURL((devUrl || 'app://editor/index.html') + '#settings/' + encodeURIComponent(tab))
  win.show()
}

async function runMenu(id: string, sender = focused()) {
  if (id === 'phoneRemote') return presentation.openPhone()
  if (id === 'map' && presentation.canOpenPhone) return presentation.toggleMap()
  if (id === 'inkDraw' || id === 'inkClear') return presentation.runInk(id)
  if (id === 'settings' || id === 'claudeSettings') return showSettings(id === 'settings' ? 'General' : 'Claude')
  if (Object.hasOwn(helpLinks, id)) { await shell.openExternal(helpLinks[id]!); return }
  if (id === 'update') return openUpdate()
  if (id === 'emoji') { app.showEmojiPanel(); return }
  if (id === 'dictation') { Menu.sendActionToFirstResponder('startDictation:'); return }
  if (id === 'clearRecent') {
    recent = []
    app.clearRecentDocuments()
    await persistRecent()
    broadcast('recentsChanged', recent)
    refreshMenu()
    return
  }
  if (quitting) return
  if (id === 'newWindow') { await makeWindow(); return }
  if (['open-deck','newDeck','sample','importDeck'].includes(id) || id.startsWith('recent/')) {
    const doc = sender ?? documents.last() ?? await makeWindow()
    doc.focus()
    if (id === 'open-deck') return doc.requests.open()
    if (id === 'sample') return doc.requests.sample()
    if (id.startsWith('recent/')) return doc.requests.open(id.slice(7))
    doc.command(id)
    return
  }
  if (id === 'reveal' || id === 'terminal') return sender?.requests.shellCommand(id)
  sender?.command(id)
}

let lastMenu = ''
let lastStructure = ''
let lastDock = ''
function refreshMenu() {
  const commands = [...(focused()?.menu ?? catalog({ deck: null, active: null, selected: [] })),
    { id: 'phoneRemote', label: 'Phone Remote…', menu: 'Present', enabled: presentation.canOpenPhone },
    ...presentation.inkMenu()]
  // While presenting, View → Map shows the map of the talk on the Stage, whichever window has focus.
  if (presentation.canOpenPhone) {
    const index = commands.findIndex(c => c.id === 'map')
    const map = { id: 'map', label: 'Map', menu: 'View', enabled: true, checked: presentation.mapOpen }
    if (index < 0) commands.push(map)
    else commands[index] = map
  }
  const settingsFocused = !!settingsWindow?.isFocused()
  const update = prefs.info().update?.version
  const key = JSON.stringify([commands, recent.map(({ path, title }) => [path, title]), settingsFocused, update])
  if (key === lastMenu) return
  lastMenu = key
  const run = (id: string) => {
    const doc = focused()
    void runMenu(id, doc).catch(doc?.notice ?? notice)
  }
  const template = menuTemplate(commands, recent, run, process.platform, app.isPackaged, update)
  if (settingsFocused) {
    const edit = template.find(m => m.label === 'Edit')!
    edit.submenu = ['undo','redo','cut','copy','paste','pasteAndMatchStyle','selectAll'].map(role => ({ role } as Electron.MenuItemConstructorOptions))
  }
  const structure = menuStructure(template)
  const menu = Menu.getApplicationMenu()
  if (!menu || structure !== lastStructure || !updateMenuItems(menu, template)) {
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
    lastStructure = structure
  }
  const dock = JSON.stringify(recent.map(({ path, title }) => [path, title]))
  if (process.platform === 'darwin' && dock !== lastDock) {
    lastDock = dock
    app.dock?.setMenu(Menu.buildFromTemplate([
      { label: 'New Deck…', click: () => run('newDeck') },
      ...recent.map(r => ({ label: r.title, click: () => run('recent/' + r.path) }))
    ]))
  }
}

/** Only target selection and opening are serialized. Each document saves independently. */
async function openPath(path: string, source = focused() ?? documents.last()): Promise<void> {
  let registry: Awaited<ReturnType<typeof installedDialects>> | undefined
  const target = await openTarget(path, async folder => {
    registry = await installedDialects(folder)
    return registry.dialects
  }, documents.all().flatMap(doc => doc.folder ? [doc.folder] : []))
  if (quitting) return
  if (target.kind === 'import') {
    const available = source?.closing || source?.editor.isDestroyed() ? documents.last() : source
    const doc = available ?? await makeWindow()
    doc.focus()
    await doc.importFile(target.file)
    return
  }
  const { folder, html } = target
  const result = openQueue.then(async () => {
    if (quitting || source?.closing || source?.editor.isDestroyed()) return
    let doc = documents.target(folder, source)
    if (doc?.closing) {
      await doc.close()
      doc = documents.target(folder, source)
    }
    if (quitting) return
    if (doc?.session) {
      doc.focus()
      await selectHtmlSlide(doc, html)
      await rememberOpen(doc.session)
      return
    }
    const { dialects, plugins } = registry ?? await installedDialects(folder)
    const created = !doc
    doc ??= await makeWindow(false)
    if (quitting || doc.editor.isDestroyed()) return
    try {
      await doc.open(folder, dialects, created && source?.session ? source.editor.getNormalBounds() : undefined)
    } catch (error) {
      if (created && source && !source.editor.isDestroyed()) await doc.close()
      else if (!doc.closing && !doc.editor.isDestroyed()) doc.focus()
      throw error
    }
    if (!doc.closing && !doc.editor.isDestroyed()) doc.focus()
    await selectHtmlSlide(doc, html)
    for (const plugin of plugins) if (plugin.error) doc.notice(plugin.path + ' · ' + plugin.error)
  })
  openQueue = result.catch(() => {})
  return result
}

async function selectHtmlSlide(doc: DocumentWindow, html?: string) {
  const session = doc.session
  if (!html || !session?.deck.slides.watch.includes(html)) return
  const slide = slideFromSource(html, await session.files.read(html), session.state.patch.order)
  if (slide) doc.command('selectSlide/' + slide)
}

function shellRequests(window: BrowserWindow) {
  return {
    ...claudeSettingsRequests,
    plugins: async (action, path) => {
      let next = pluginFolders
      if (action === 'add') {
        const choice = await dialog.showOpenDialog(window, { title: 'Trust a dialect installation folder',
          properties: ['openDirectory'], buttonLabel: 'Trust Plug-in' })
        if (!choice.canceled && choice.filePaths[0]) next = [...new Set([...pluginFolders, await realpath(choice.filePaths[0])])]
      } else if (action === 'remove') next = pluginFolders.filter(p => p !== path)
      if (next !== pluginFolders) {
        await atomicWrite(app.getPath('userData'), 'dialects.json', JSON.stringify(next))
        pluginFolders = next
      }
      return { folders: pluginFolders, plugins: (await installedDialects()).plugins }
    },
    finderService: async enabled => {
      if (process.platform !== 'darwin' || !app.isPackaged) return null
      const bundle = resolve(dirname(app.getPath('exe')), '../..')
      const directory = servicesDirectory()
      if (enabled === true) await installService(bundle, directory)
      else if (enabled === false) await removeService(directory)
      else if (enabled !== undefined) throw new Error('Invalid Finder setting')
      return serviceInstalled(bundle, directory)
    },
    voiceAvailability: speechAvailability,
    voiceLocales: speechLocales,
    voiceMicrophones: speechDevices,
    voicePrivacy: async kind => { await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?' +
      (kind === 'speech' ? 'Privacy_SpeechRecognition' : 'Privacy_Microphone')) },
    shellInfo: async () => prefs.info(),
    settings: showSettings,
    presentingPreferences: enabled => presentation.preferences(enabled),
    reopenDecks: value => prefs.update({ reopenDecks: value }),
    checkUpdates: async value => {
      const info = await prefs.update({ checkUpdates: value })
      showUpdate()
      checkUpdates()
      return info
    },
    openUpdate,
    appearance: async value => {
      const info = await prefs.update({ appearance: value })
      broadcast('shellChanged', info)
      return info
    },
    embedPermissions: async revoke => {
      if (revoke) await embeds.revoke(revoke.folder, revoke.origin)
      return embeds.list()
    },
    chooseDeckFolder: async () => {
      const info = prefs.info()
      const result = await dialog.showOpenDialog(window, { title: 'Choose default deck folder',
        properties: ['openDirectory', 'createDirectory'], defaultPath: info.newDeckFolder })
      return result.canceled ? info : prefs.update({ directory: result.filePaths[0]! })
    }
  } satisfies Partial<Requests>
}

let registered = false
function registerRequests(doc: DocumentWindow) {
  if (registered) return
  registered = true
  const names = Object.keys({ ...shellRequests(doc.editor), ...doc.requests } satisfies Requests) as (keyof Requests)[]
  for (const name of names) ipcMain.handle('sw:' + name, (event, ...args) => {
    if (event.senderFrame !== event.sender.mainFrame || !event.senderFrame?.url.startsWith(editorOrigin + '/')) throw new Error('Unknown editor frame')
    const owner = documents.get(event.sender.id)
    const window = owner?.editor ?? (settingsWindow?.webContents === event.sender ? settingsWindow : undefined)
    // Focused fields may still submit their final edits. New jobs must not start during that flush.
    if (owner?.closing && ['voiceStart', 'voiceResume', 'voiceMicrophone', 'present', 'runExport', 'importDeck', 'newDeck', 'sample', 'open'].includes(name))
      throw new Error('The document window is closing')
    const documentHandlers: Partial<Requests> | undefined = owner?.requests
    const handler = documentHandlers?.[name] ?? (window && (shellRequests(window) as Partial<Requests>)[name])
    if (!handler) throw new Error('Unknown editor frame')
    return (handler as (...args: unknown[]) => unknown)(...args)
  })
}

async function appResource(req: Request) {
  if (new URL(req.url).host !== 'editor') return new Response(null, { status: 404 })
  try {
    if (new URL(req.url).pathname === '/__recent') {
      const entry = recent.find(r => r.path === new URL(req.url).searchParams.get('path'))
      if (!entry?.thumbnail) return new Response(null, { status: 404 })
      return await resource(entry.path, '.slidewright/thumbs/' + entry.thumbnail)
    }
    return await resource(join(out, 'renderer'), requestPath(req.url) || 'index.html', {
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' deck: data:; frame-src deck:; object-src 'none'; frame-ancestors 'none'"
    })
  } catch { return new Response(null, { status: 404 }) }
}

function protect(partition: Electron.Session) {
  partition.setPermissionRequestHandler((_wc, _perm, callback) => callback(false))
  partition.setPermissionCheckHandler(() => false)
  partition.protocol.handle('app', appResource)
}

async function makeWindow(show = true) {
  if (quitting) throw new Error('Slidewright is quitting')
  const partition = electronSession.fromPartition('document-' + randomUUID())
  protect(partition)
  const editor = new BrowserWindow({ width: 760, height: 470, resizable: false, title: 'Slidewright', show: false,
    ...(process.platform === 'darwin' && { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 }, vibrancy: 'sidebar' }),
    webPreferences: { ...secure, preload, session: partition } })
  const doc: DocumentWindow = new DocumentWindow(editor, {
    renderer, origin: editorOrigin, resources, runtimeVersion, preload, profile: app.getPath('userData'), pdfPreload: join(out, 'preload/pdf.cjs'),
    recent: () => recent, opened: rememberOpen, changed: updateRecent, defaultFolder: () => prefs.info().newDeckFolder,
    open: folder => openPath(folder, doc), imported: result => documents.all().find(d => d.folder === result.folder)?.showImport(result),
    accent: () => prefs.info().accent, presentation, refreshMenu, embeds,
    activated: doc => { documents.focus(doc.editor.webContents.id); refreshMenu() }, clipboardChanged: value => broadcast('slideClipboard', value)
  })
  allowMedia(partition, editorOrigin, doc.allowsMedia)
  const id = editor.webContents.id
  documents.add(id, doc)
  registerRequests(doc)
  partition.protocol.handle('deck', req => doc.serve(req.url))
  editor.on('page-title-updated', event => event.preventDefault())
  editor.on('focus', () => {
    documents.focus(id)
    void hasDeckContent().then(value => doc.send('slideClipboard', value)).catch(doc.notice)
    refreshMenu()
  })
  editor.on('closed', () => {
    doc.presentation.destroy()
    documents.remove(id)
    partition.protocol.unhandle('deck')
    partition.protocol.unhandle('app')
    refreshMenu()
  })
  editor.on('close', event => { event.preventDefault(); void doc.close() })
  try {
    uiStorage ??= shareUiStorage(app.getPath('userData'), sender => !!documents.get(sender.id) ||
      sender === settingsWindow?.webContents || documents.all().some(doc => doc.presentation.isPresenter(sender)), editorOrigin, notice)
    await uiStorage
    await editor.loadURL(renderer)
  }
  catch (error) { if (!editor.isDestroyed()) editor.destroy(); throw error }
  if (show && !editor.isDestroyed()) doc.focus()
  checkUpdates()
  return doc
}

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url, postBody }) => {
    const owner = documents.all().find(doc => doc.presentation.isStage(contents))
    if (owner && !postBody) void owner.presentation.openEmbedLink(contents, url).catch(owner.notice)
    return { action: 'deny' }
  })
  contents.on('will-frame-navigate', event => {
    // Placeholders for web embeds are srcdoc documents written by the player.
    if (!event.isMainFrame && (event.url === 'about:srcdoc' || documents.all().some(doc =>
      doc.canNavigate(contents, new URL(event.url)) || doc.canEmbed(contents, event.frame, new URL(event.url))))) return
    event.preventDefault()
  })
  contents.on('will-attach-webview', e => e.preventDefault())
})

// Finder sends one event per item. Finish each destination picker before showing the next.
let launchQueue = Promise.resolve()
function launch(...paths: string[]) {
  if (!ready) { pendingPaths.push(...paths); return }
  launchQueue = launchQueue.then(async () => {
    if (quitting) return
    if (!paths.length) { (documents.last() ?? await makeWindow()).focus(); return }
    for (const path of new Set(paths)) {
      try { await openPath(path) }
      catch (error) {
        const doc = focused() ?? documents.last() ?? await makeWindow()
        doc.focus()
        doc.notice(error)
      }
    }
  }).catch(notice)
}
app.on('open-file', (event, path) => { event.preventDefault(); launch(path) })
app.on('open-url', (event, url) => { event.preventDefault(); const path = folderFromUrl(url); if (path) launch(path) })
app.on('second-instance', (_event, argv, cwd, data) => {
  const path = (data as { folder?: unknown })?.folder
  launch(...launchPaths(path, argv.slice(1), cwd, app.isPackaged ? undefined : app.getAppPath()))
})

if (primary) void app.whenReady().then(async () => {
  quietWindows()
  prefs = preferences()
  await prefs.load()
  embeds = new EmbedPermissions(app.getPath('userData'))
  await embeds.load()
  try {
    const saved: unknown = JSON.parse(await readFile(join(app.getPath('userData'), 'dialects.json'), 'utf8'))
    if (Array.isArray(saved)) pluginFolders = saved.filter((p): p is string => typeof p === 'string')
  } catch (error) { if (!missing(error)) notice(error) }
  app.setName('Slidewright')
  if (!app.isPackaged) app.dock?.setIcon(join(app.getAppPath(), 'build/icon-1024.png'))
  app.setAboutPanelOptions({ applicationName: 'Slidewright', applicationVersion: app.getVersion(),
    copyright: 'Copyright © Slidewright contributors' })
  function updateAppearance() {
    const info = prefs.info()
    broadcast('shellChanged', info)
    settingsWindow?.webContents.send('sw:shellChanged', info)
    for (const doc of documents.all()) doc.presentation.updateAccent()
  }
  nativeTheme.on('updated', updateAppearance)
  systemPreferences.on('accent-color-changed', updateAppearance)
  protect(electronSession.fromPartition('settings'))
  // Settings lists cameras by name; nothing in it captures.
  allowMedia(electronSession.fromPartition('settings'), editorOrigin, () => false)
  ipcMain.on('sw:droppedDeck', (event, path: string) => {
    const doc = documents.get(event.sender.id)
    if (doc && event.senderFrame === event.sender.mainFrame && event.senderFrame?.url.startsWith(editorOrigin + '/') &&
        typeof path === 'string') void openPath(path, doc).catch(doc.notice)
  })
  try {
    const saved: unknown = JSON.parse(await readFile(join(app.getPath('userData'), 'recent.json'), 'utf8'))
    recent = readRecent(saved)
  } catch (error) { if (!missing(error)) console.warn('Cannot load recent decks') }
  const hash = createHash('sha256')
  for (const file of ['runtime.js', 'runtime.css', 'themes/default/theme.css']) hash.update(await readFile(join(resources, 'runtime', file)))
  runtimeVersion = hash.digest('hex')
  await presentation.register()
  await makeWindow()
  pendingPaths.push(...launchPaths(process.env.SLIDEWRIGHT_OPEN, process.argv.slice(1), process.cwd(), app.isPackaged ? undefined : app.getAppPath()))
  const saved = await startupFolders(app.getPath('userData'), pendingPaths, prefs.info().reopenDecks, !!process.env.SLIDEWRIGHT_TEST_CLAUDE)
  ready = true
  // A Finder event can arrive while the saved session is being read.
  launch(...(pendingPaths.length ? pendingPaths.splice(0) : saved))
}).catch(error => { notice(error); console.error('Slidewright startup:', error.message) })
app.on('activate', () => { if (ready) launch() })
app.on('before-quit', event => {
  if (allowQuit || !primary) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  void quitDocuments({
    opening: openQueue,
    documents: () => documents.all(),
    flushDrafts: async () => { await (await uiStorage)?.() },
    recents: () => recentWrites,
    saveFolders: folders => saveOpenFolders(app.getPath('userData'), folders),
    warn: error => console.warn('Slidewright quit:', error),
    exit: () => { allowQuit = true; app.quit() }
  }).catch(notice).finally(() => { quitting = false })
})
app.on('window-all-closed', () => { if (!quitting && process.platform !== 'darwin') app.quit() })
