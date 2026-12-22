import type { PresenterAPI, PresenterEvents, StageAPI } from '../shared/presentation'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { isUiKey } from '../shared/ui-storage'
import type { DesktopAPI, Events, Requests } from '../shared/ipc'

const invoke = <K extends keyof Requests>(name: K, ...args: Parameters<Requests[K]>) =>
  ipcRenderer.invoke('sw:' + name, ...args)

const api: DesktopAPI = {
  voiceStart: (...args) => invoke('voiceStart', ...args),
  voicePause: (...args) => invoke('voicePause', ...args),
  voiceResume: (...args) => invoke('voiceResume', ...args),
  voiceMicrophone: (...args) => invoke('voiceMicrophone', ...args),
  voiceStop: (...args) => invoke('voiceStop', ...args),
  voiceType: (...args) => invoke('voiceType', ...args),
  voiceVisit: (...args) => invoke('voiceVisit', ...args),
  voicePin: (...args) => invoke('voicePin', ...args),
  voiceUnpin: (...args) => invoke('voiceUnpin', ...args),
  voiceEdit: (...args) => invoke('voiceEdit', ...args),
  voiceLoad: (...args) => invoke('voiceLoad', ...args),
  voiceContinue: (...args) => invoke('voiceContinue', ...args),
  voiceDiscard: (...args) => invoke('voiceDiscard', ...args),
  voiceAvailability: (...args) => invoke('voiceAvailability', ...args),
  voiceLocales: (...args) => invoke('voiceLocales', ...args),
  voiceMicrophones: (...args) => invoke('voiceMicrophones', ...args),
  voicePrivacy: (...args) => invoke('voicePrivacy', ...args),
  historyList: (...args) => invoke('historyList', ...args),
  historySlides: (...args) => invoke('historySlides', ...args),
  historySave: (...args) => invoke('historySave', ...args),
  historyName: (...args) => invoke('historyName', ...args),
  historyDelete: (...args) => invoke('historyDelete', ...args),
  historyRestore: (...args) => invoke('historyRestore', ...args),
  historyClose: (...args) => invoke('historyClose', ...args),
  plugins: (...args) => invoke('plugins', ...args),
  allowEmbeds: (...args) => invoke('allowEmbeds', ...args),
  insertEmbed: (...args) => invoke('insertEmbed', ...args),
  blockSource: (...args) => invoke('blockSource', ...args),
  applyBlockFiles: (...args) => invoke('applyBlockFiles', ...args),
  applyDelete: (...args) => invoke('applyDelete', ...args),
  embedPermissions: (...args) => invoke('embedPermissions', ...args),
  finderService: enabled => invoke('finderService', enabled),
  shellInfo: () => invoke('shellInfo'),
  reopenDecks: value => invoke('reopenDecks', value),
  checkUpdates: value => invoke('checkUpdates', value),
  openUpdate: () => invoke('openUpdate'),
  appearance: value => invoke('appearance', value),
  chooseDeckFolder: () => invoke('chooseDeckFolder'),
  presentingPreferences: enabled => invoke('presentingPreferences', enabled),
  settings: tab => invoke('settings', tab),
  shellCommand: id => invoke('shellCommand', id),
  menuState: items => invoke('menuState', items),
  nativeMenu: (items, point) => invoke('nativeMenu', items, point),
  confirmDelete: label => invoke('confirmDelete', label),
  editing: (source, value) => invoke('editing', source, value),
  claudeSettings: () => invoke('claudeSettings'),
  claudeConfigure: (prefs, key) => invoke('claudeConfigure', prefs, key),
  claudeTest: path => invoke('claudeTest', path),
  claudeAsk: (...args) => invoke('claudeAsk', ...args),
  claudeContext: (...args) => invoke('claudeContext', ...args),
  claudeOptions: (...args) => invoke('claudeOptions', ...args),
  claudeDiscardOptions: id => invoke('claudeDiscardOptions', id),
  claudePick: (...args) => invoke('claudePick', ...args),
  claudeInspect: (...args) => invoke('claudeInspect', ...args),
  claudeSaveQuestions: (...args) => invoke('claudeSaveQuestions', ...args),
  claudeOutline: (...args) => invoke('claudeOutline', ...args),
  claudeBuild: (...args) => invoke('claudeBuild', ...args),
  claudeSaveCopy: (...args) => invoke('claudeSaveCopy', ...args),
  claudeCancelCreate: (...args) => invoke('claudeCancelCreate', ...args),

  claudeStop: id => invoke('claudeStop', id),
  claudeDiscard: id => invoke('claudeDiscard', id),
  claudeAccept: (id, version, keys, overrides) => invoke('claudeAccept', id, version, keys, overrides),
  claudeReviewTerminal: id => invoke('claudeReviewTerminal', id),
  claudeHandoff: (id, prompt, scope) => invoke('claudeHandoff', id, prompt, scope),
  editsFinished: (token, error) => invoke('editsFinished', token, error),
  state: () => invoke('state'),
  open: path => invoke('open', path),
  cancelImport: () => invoke('cancelImport'),
  importDeck: () => invoke('importDeck'),
  newDeck: () => invoke('newDeck'),
  sample: () => invoke('sample'),
  runtimeSteps: (...args) => invoke('runtimeSteps', ...args),
  setTravel: (...args) => invoke('setTravel', ...args),
  applyDeckStyles: (...args) => invoke('applyDeckStyles', ...args),
  applySlideSource: (...args) => invoke('applySlideSource', ...args),
  geometry: (...args) => invoke('geometry', ...args),
  image: (session, slide, target, file) => invoke('image', session, slide, target, file),
  exportOptions: id => invoke('exportOptions', id),
  chooseExportDestination: (id, format) => invoke('chooseExportDestination', id, format),
  runExport: (id, options, acknowledged) => invoke('runExport', id, options, acknowledged),
  revealExport: id => invoke('revealExport', id),
  reveal: () => invoke('reveal'),
  apply: (op, label) => invoke('apply', op, label),
  editRoute: (...args) => invoke('editRoute', ...args),
  rename: title => invoke('rename', title),
  setDeckFocus: (...args) => invoke('setDeckFocus', ...args),
  undo: () => invoke('undo'),
  redo: () => invoke('redo'),
  insert: (template, at) => invoke('insert', template, at),
  copy: (...args) => invoke('copy', ...args),
  paste: (...args) => invoke('paste', ...args),
  present: (id, options) => invoke('present', id, options),
  editText: action => invoke('editText', action),
  copyId: id => invoke('copyId', id),
  on<K extends keyof Events>(event: K, listener: (value: Events[K]) => void) {
    if (!['voiceEvent', 'slideClipboard', 'recentsChanged', 'imported', 'state', 'command', 'notice', 'finishEdits', 'importProgress', 'exportProgress', 'claudeEvent', 'shellChanged', 'settingsTab', 'presentingChanged'].includes(event)) throw new Error('Unknown event')
    const callback = (_event: Electron.IpcRendererEvent, payload: Events[K]) => listener(payload)
    ipcRenderer.on('sw:' + event, callback)
    return () => { ipcRenderer.removeListener('sw:' + event, callback) }
  }
}
if (process.isMainFrame) {
  if (['app:', 'http:', 'https:'].includes(location.protocol)) {
    const set = (key: string, value: string | null) => {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
    const keys = Object.keys(localStorage).filter(isUiKey)
    const stored: Record<string, string> = ipcRenderer.sendSync('sw:loadUi')
    for (const key of keys) if (!(key in stored)) localStorage.removeItem(key)
    for (const [key, value] of Object.entries(stored)) set(key, value)
    ipcRenderer.on('sw:uiValue', (_event, key: string, value: string | null) => {
      set(key, value)
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
    })
    contextBridge.exposeInMainWorld('saveUiValue', (key: string, value: string | null) => {
      if (!isUiKey(key)) throw new Error('Unknown editor setting')
      set(key, value)
      ipcRenderer.send('sw:saveUi', key, value)
    })
  }
  if (location.protocol === 'deck:') {
    // A runtime may rewrite the path or hash with history.replaceState during navigation.
    const loadedURL = location.href.split('#')[0]
    const stage: StageAPI = {
      report: message => ipcRenderer.send('sw:stageReport', loadedURL, message),
      on: fn => { ipcRenderer.on('sw:stageControl', (_event, message) => fn(message)) }
    }
    contextBridge.exposeInMainWorld('stageControl', stage)
  } else if (new URLSearchParams(location.search).has('presenter')) {
    const presenter: PresenterAPI = {
      connect: () => ipcRenderer.invoke('sw:connectPresenter'),
      command: command => ipcRenderer.invoke('sw:presenterCommand', command),
      on(name, fn) {
        if (!['deck', 'thumbs', 'state', 'accent', 'openLink', 'link', 'blockState', 'ink', 'inkMode'].includes(name)) throw new Error('Unknown presenter event')
        const channel = 'sw:presenter:' + name
        const listener = (_event: Electron.IpcRendererEvent, data: PresenterEvents[typeof name]) => fn(data)
        ipcRenderer.on(channel, listener)
        return () => { ipcRenderer.removeListener(channel, listener) }
      }
    }
    contextBridge.exposeInMainWorld('presenter', presenter)
  } else {
    contextBridge.exposeInMainWorld('slidewright', api)
    if (!location.hash.startsWith('#settings/')) {
      window.addEventListener('dragover', event => {
        if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
      })
      window.addEventListener('drop', event => {
        if (!event.isTrusted || event.target instanceof Element && event.target.closest('dialog')) return
        const paths = Array.from(event.dataTransfer?.items ?? []).filter(item =>
          item.webkitGetAsEntry()?.isDirectory || item.getAsFile()?.name === 'index.html')
          .flatMap(item => { const file = item.getAsFile(); return file ? [webUtils.getPathForFile(file)] : [] })
        if (!paths.length) return
        event.preventDefault()
        event.stopImmediatePropagation()
        for (const path of paths) ipcRenderer.send('sw:droppedDeck', path)
      }, true)
    }
  }
}
