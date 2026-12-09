import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import { atomicWrite, missing } from './files'
import { isUiKey } from '../shared/ui-storage'

let shared: Map<string, string> | undefined
/** A shell preference main also needs, such as the camera chosen in Settings. */
export function uiValue(key: string) { return shared?.get(key) }

/** Mirror the shell's localStorage across partitions. Deck pages never receive the bridge. */
export async function shareUiStorage(profile: string, trusted: (sender: WebContents) => boolean, origin: string,
  report: (error: unknown) => void) {
  const file = 'editor-storage.json'
  let stored: Record<string, unknown> = {}
  try { stored = JSON.parse(await readFile(join(profile, file), 'utf8')) }
  catch (error) {
    if (!missing(error)) report(error)
  }
  const values = shared = new Map<string, string>()
  for (const [key, value] of Object.entries(stored ?? {})) if (isUiKey(key) && typeof value === 'string') values.set(key, value)
  const clients = new Set<WebContents>()
  let writes = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  let dirty = false
  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (dirty) {
      dirty = false
      const json = JSON.stringify(Object.fromEntries(values))
      writes = writes.catch(report).then(() => atomicWrite(profile, file, json)).catch(error => {
        dirty = true
        throw error
      })
    }
    return writes
  }
  function changed() {
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(() => { void flush().catch(report) }, 200)
  }
  const allowed = (event: Electron.IpcMainEvent) => event.senderFrame === event.sender.mainFrame &&
    event.senderFrame?.url.startsWith(origin + '/') && trusted(event.sender)
  ipcMain.on('sw:loadUi', event => {
    if (!allowed(event)) { event.returnValue = {}; return }
    if (!clients.has(event.sender)) {
      clients.add(event.sender)
      event.sender.once('destroyed', () => clients.delete(event.sender))
    }
    event.returnValue = Object.fromEntries(values)
  })
  ipcMain.on('sw:saveUi', (event, key: string, value: string | null) => {
    if (!allowed(event) || typeof key !== 'string' || !isUiKey(key) || (value !== null && typeof value !== 'string')) return
    if (value === null) values.delete(key)
    else values.set(key, value)
    changed()
    for (const client of clients) if (client !== event.sender && !client.isDestroyed()) client.send('sw:uiValue', key, value)
  })
  changed()
  return flush
}
