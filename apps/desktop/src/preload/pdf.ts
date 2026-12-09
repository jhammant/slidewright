import { contextBridge, ipcRenderer } from 'electron'
import type { PdfBridge } from '../shared/pdf'

const api: PdfBridge = {
  listen(handler) { ipcRenderer.on('pdf:request', (_event, request) => handler(request)) },
  reply(result) { ipcRenderer.send('pdf:reply', result) }
}
if (process.isMainFrame) contextBridge.exposeInMainWorld('pdfImport', api)
