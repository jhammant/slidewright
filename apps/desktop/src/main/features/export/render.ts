import type { SlideInfo } from '@slidewright/core'
import { BrowserWindow, type WebContents } from 'electron'
import { layOutPages, overflowingSlides, settleMedia } from './page'
import { verifyPdf, type ExportPage } from './plan'
import type { ExportOptions } from '../../../shared/export'

type Size = { width: number; height: number }

async function inPage<T, A extends unknown[]>(wc: WebContents, fn: (...args: A) => T, ...args: A): Promise<Awaited<T>> {
  const code = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')'
  return wc.executeJavaScript(code)
}

export async function plainNotes(wc: WebContents, slides: SlideInfo[], format?: 'html' | 'text') {
  const entries = slides.map(s => [s.id, s.notes] as const)
  if (format === 'text') return new Map(entries)
  const notes = await inPage(wc, (entries: (readonly [string, string])[]) => entries.map(([id, html]) => {
    const template = document.createElement('template')
    template.innerHTML = html
    const doc = template.content
    for (const br of doc.querySelectorAll('br')) br.replaceWith('\n')
    for (const block of doc.querySelectorAll('p,li,div')) block.append('\n')
    return [id, doc.textContent?.trim() ?? ''] as const
  }), entries)
  return new Map(notes)
}

interface RuntimePages { slides: SlideInfo[]; notesFormat?: 'html' | 'text' }

/** Freeze the actual runtime pixels before navigating again. Rebuilding scripts can invalidate DOM clones. */
async function freezeRuntimePages(win: BrowserWindow, pages: ExportPage[], size: Size, deck: RuntimePages) {
  const wc = win.webContents
  const notes = pages.some(page => page.notes) ? await plainNotes(wc, deck.slides, deck.notesFormat) : undefined
  const output: { png?: string; title?: string; text?: string }[] = []
  const overflow = new Set<string>()
  for (const page of pages) {
    if (page.notes) {
      const slide = deck.slides.find(s => s.id === page.id)!
      output.push({ title: slide.title, text: notes?.get(slide.id) })
      continue
    }
    await inPage(wc, (id: string, step: number | null) => {
      document.documentElement.toggleAttribute('data-steps', step === null)
      if (step === null) document.documentElement.dataset.steps = 'all'
      window.deck.goto(id, step ?? 'end')
    }, page.id, page.step)
    await inPage(wc, settleMedia)
    for (const id of await inPage(wc, overflowingSlides)) overflow.add(id)
    const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true })
    output.push({ png: data })
  }
  await win.loadURL('about:blank')
  await inPage(wc, (pages: typeof output, size: Size) => {
    const style = document.createElement('style')
    style.textContent = '@page{size:' + size.width + 'px ' + size.height + 'px;margin:0}*{box-sizing:border-box}body{margin:0}.slide{width:' +
      size.width + 'px;height:' + size.height + 'px;break-after:page;overflow:hidden}.slide img{width:100%;height:100%}.notes{padding:4%;white-space:pre-wrap;font:24px system-ui}'
    document.head.append(style)
    const main = document.createElement('main')
    main.className = 'deck'
    for (const page of pages) {
      const section = document.createElement('section')
      section.className = 'slide'
      if (page.png) {
        const image = document.createElement('img')
        image.src = 'data:image/png;base64,' + page.png
        section.append(image)
      } else {
        section.classList.add('notes')
        const heading = document.createElement('h2')
        heading.textContent = page.title ?? ''
        section.append(heading, document.createTextNode(page.text ?? ''))
      }
      main.append(section)
    }
    document.body.append(main)
  }, output, size)
  await inPage(wc, settleMedia)
  return [...overflow]
}

export async function withPrintWindow<T>(parent: BrowserWindow, deckId: string, size: Size, pages: ExportPage[],
  options: ExportOptions, work: (wc: WebContents, overflow: string[],
    untilClosed: <R>(capture: Promise<R>) => Promise<R>) => Promise<T>, runtimePages?: RuntimePages) {
  const win = new BrowserWindow({ parent, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { session: parent.webContents?.session, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  if (process.platform === 'darwin') win.excludedFromShownWindowsMenu = true
  const wc = win.webContents
  const route = options.route ? '&route=' + encodeURIComponent(options.route) : ''
  const prepare = async () => {
    // Emulation commands sent before the window has a live page never return, so start from a blank one.
    await win.loadURL('about:blank')
    wc.debugger.attach()
    await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: Math.ceil(size.width),
      height: Math.ceil(size.height), deviceScaleFactor: options.format === 'png' ? options.scale : 1, mobile: false })
    if (runtimePages) {
      await win.loadURL('deck://' + deckId + '/__page?mode=edit' + route)
      await inPage(wc, async () => { await window.deckReady })
      return freezeRuntimePages(win, pages, size, runtimePages)
    }
    await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { media: 'print' })
    await win.loadURL('deck://' + deckId + '/__page?mode=print&control=capture' + route)
    await inPage(wc, layOutPages, pages, options.format === 'pdf' && options.includeHidden && !options.route)
    await inPage(wc, settleMedia)
    return inPage(wc, overflowingSlides)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out preparing the print layout, fonts or media.')), 45000)
    })
    const closed = new Promise<never>((_, reject) => {
      win.once('closed', () => reject(new Error('The print window closed.')))
    })
    const overflow = await Promise.race([prepare(), timeout, closed])
    clearTimeout(timer)
    // Interrupt Chromium calls, but let file publication and rollback finish in the session queue.
    return await work(wc, overflow, capture => Promise.race([capture, closed]))
  } finally {
    clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
  }
}

export async function printPdf(wc: WebContents, size: Size, expected: number, pageRanges: string) {
  const pdf = await wc.printToPDF({ pageRanges, pageSize: { width: size.width / 96, height: size.height / 96 },
    margins: { top: 0, right: 0, bottom: 0, left: 0 }, preferCSSPageSize: true, printBackground: true })
  verifyPdf(pdf, expected)
  return pdf
}

export async function capturePng(wc: WebContents, index: number, size: Size, scale: number) {
  const clip = await inPage(wc, (i: number) => {
    const page = document.querySelectorAll('main.deck > section.slide:not([data-hidden], [data-off-route])')[i]!
    const rect = page.getBoundingClientRect()
    return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 }
  }, index)
  const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: true, clip, fromSurface: true
  })
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length < 24 || bytes.readUInt32BE(16) !== Math.round(size.width * scale) ||
      bytes.readUInt32BE(20) !== Math.round(size.height * scale)) throw new Error('Captured PNG has the wrong dimensions.')
  return bytes
}
