import { open, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { BrowserWindow, session } from 'electron'
import { pdfDeckBuilder, publishImportedDeck } from 'slidewright/decks'
import type { PdfReply, PdfRequest } from '../../../shared/pdf'
import { requestPath, resource } from '../../protocol'

const entry = 'app://pdf/index.html'
const pageLimit = 300
const fileLimit = 200 * 1024 * 1024
const messages = {
  empty: 'The PDF is empty.',
  damaged: 'This PDF is damaged or unreadable.',
  password: 'This PDF is password-protected. Unlock a copy before importing it.'
}

let isolated: Electron.Session | undefined
function pdfSession(resources: string) {
  if (isolated) return isolated
  isolated = session.fromPartition('pdf-import')
  const policy = { 'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; font-src 'self' blob: data:; img-src 'self' data: blob:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" }
  isolated.protocol.handle('app', async req => {
    if (new URL(req.url).host !== 'pdf') return new Response(null, { status: 404 })
    try { return await resource(join(resources, 'pdf'), requestPath(req.url), policy) }
    catch { return new Response(null, { status: 404 }) }
  })
  isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.on('will-download', event => event.preventDefault())
  return isolated
}

// Only the hidden window's main frame can answer. Main pulls one page at a time
// and owns both the destination path and the generated asset names.
async function request(win: BrowserWindow, message: PdfRequest): Promise<PdfReply> {
  const wc = win.webContents
  let cleanup = () => {}
  try {
    return await new Promise<PdfReply>((resolve, reject) => {
      const failed = () => reject(new Error('The PDF reader stopped before the import finished.'))
      const reply = (event: Electron.IpcMainEvent, value: PdfReply) => {
        if (event.senderFrame !== wc.mainFrame || event.senderFrame.url !== entry) return
        if (!value || !['document', 'page', 'error'].includes(value.kind)) { reject(new Error(messages.damaged)); return }
        if (value.kind === 'error') reject(new Error(messages[value.reason] || messages.damaged))
        else resolve(value)
      }
      const timer = setTimeout(failed, 120_000)
      wc.ipc.on('pdf:reply', reply)
      win.once('closed', failed)
      wc.once('render-process-gone', failed)
      cleanup = () => {
        clearTimeout(timer)
        win.removeListener('closed', failed)
        if (!wc.isDestroyed()) {
          wc.ipc.removeListener('pdf:reply', reply)
          wc.removeListener('render-process-gone', failed)
        }
      }
      wc.send('pdf:request', message)
    })
  } finally { cleanup() }
}

// Read from the same descriptor we measured, with a fixed bound even if the file grows.
async function readPdf(file: string, signal: AbortSignal) {
  const input = await open(file, 'r')
  try {
    const info = await input.stat()
    if (!info.isFile() || !info.size) throw new Error(messages.empty)
    if (info.size > fileLimit) throw new Error('The PDF exceeds the 200 MB import limit.')
    const bytes = new Uint8Array(info.size)
    for (let offset = 0; offset < bytes.length;) {
      signal.throwIfAborted()
      const { bytesRead } = await input.read(bytes, offset, Math.min(bytes.length - offset, 1024 * 1024), offset)
      if (!bytesRead) throw new Error(messages.damaged)
      offset += bytesRead
    }
    return bytes
  } finally { await input.close() }
}

export async function importPdfFile(file: string, destination: string, parent: BrowserWindow, resources: string,
  preload: string, progress: (message: string) => void, signal: AbortSignal) {
  return publishImportedDeck(destination, async assetDir => {
    signal.throwIfAborted()
    const win = new BrowserWindow({ parent, show: false, webPreferences: { sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false, preload, session: pdfSession(resources) } })
    if (process.platform === 'darwin') win.excludedFromShownWindowsMenu = true
    const close = () => { if (!win.isDestroyed()) win.destroy() }
    signal.addEventListener('abort', close, { once: true })
    try {
      await win.loadURL(entry)
      const metadata = await request(win, { kind: 'open', bytes: await readPdf(file, signal) })
      if (metadata.kind !== 'document' || !Number.isSafeInteger(metadata.totalPages) || metadata.totalPages < 1) throw new Error(messages.damaged)
      const builder = pdfDeckBuilder({ ...metadata, fileName: basename(file) })
      const count = Math.min(pageLimit, metadata.totalPages)
      for (let number = 1; number <= count; number++) {
        signal.throwIfAborted()
        progress(`Rendering page ${number} of ${count}…`)
        const result = await request(win, { kind: 'page', number })
        if (result.kind !== 'page') throw new Error(messages.damaged)
        const asset = builder.add(result.page)
        await writeFile(join(assetDir, asset.name), asset.bytes, { flag: 'wx', signal })
      }
      return builder.finish()
    } finally {
      signal.removeEventListener('abort', close)
      close()
    }
  }, signal)
}
