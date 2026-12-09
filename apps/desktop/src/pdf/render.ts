import { getDocument, GlobalWorkerOptions, Util, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'
import type { PdfBridge, PdfReply, PdfRequest } from '../shared/pdf'
import type { PdfTextItem } from 'slidewright/decks'

declare global { interface Window { pdfImport: PdfBridge } }
let pdf: PDFDocumentProxy
const local = (path: string) => new URL(path, document.baseURI).href

async function render(page: PDFPageProxy) {
  const base = page.getViewport({ scale: 1 })
  const { width, height } = base
  const maxPixels = 3_200_000
  const scale = Math.min(1920 / Math.max(width, height), Math.sqrt(maxPixels / (width * height)))
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  try {
    await page.render({ viewport, canvas, background: 'white' }).promise
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(value => value ? resolve(value) : reject(new Error('Cannot render page.')), 'image/png'))
    const content = await page.getTextContent()
    const items: PdfTextItem[] = []
    for (const item of content.items) {
      if (!('str' in item) || !item.str.trim()) continue
      const transform = Util.transform(base.transform, item.transform)
      items.push({ text: item.str, x: transform[4]!, y: transform[5]!, width: item.width * page.userUnit,
        height: item.height * page.userUnit, size: Math.hypot(transform[2]!, transform[3]!), font: item.fontName })
    }
    return { width, height, items, png: new Uint8Array(await blob.arrayBuffer()) }
  } finally {
    canvas.width = 0
    canvas.height = 0
    page.cleanup()
  }
}

async function handle(request: PdfRequest): Promise<PdfReply> {
  try {
    if (request.kind === 'page') return { kind: 'page', page: await render(await pdf.getPage(request.number)) }
    if (!request.bytes.length) return { kind: 'error', reason: 'empty' }
    GlobalWorkerOptions.workerPort = new Worker(local('pdf.worker.mjs'), { type: 'module' })
    pdf = await getDocument({ data: request.bytes, cMapUrl: local('cmaps/'), standardFontDataUrl: local('standard_fonts/'),
      wasmUrl: local('wasm/'), iccUrl: local('iccs/'), useWorkerFetch: true, disableWorkerRendering: true,
      useSystemFonts: false, stopAtErrors: true }).promise
    if (!pdf.numPages) return { kind: 'error', reason: 'empty' }
    const metadata = await pdf.getMetadata().catch(() => null)
    const title = metadata?.info && 'Title' in metadata.info ? metadata.info.Title : metadata?.metadata?.get('dc:title')
    return { kind: 'document', title: typeof title === 'string' ? title : undefined, totalPages: pdf.numPages }
  } catch (error) {
    return { kind: 'error', reason: error instanceof Error && error.name === 'PasswordException' ? 'password' : 'damaged' }
  }
}
window.pdfImport.listen(request => { void handle(request).then(result => window.pdfImport.reply(result)) })
