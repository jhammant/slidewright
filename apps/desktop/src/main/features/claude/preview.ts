import { stat } from 'node:fs/promises'
import { confined } from '../../files'
import { patchSlides } from '../../../shared/patch-slides'
import { useRenderWindow } from './render-run'
import { DeckDoc } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import type { SlideView } from '../../../shared/claude'
import type { DeckSession } from '../../session'
import { captureSlide } from '../../thumbs'
import { overflowingSlides } from '../export/page'
import type { Rendered } from './visual'
import type { Workcopy } from './workcopy'

// During repair a working fragment can contain duplicate IDs or content outside
// a slide. Only patch markup the editor can address without dropping any content.
function patchableFragment(doc: DeckDoc) {
  const ids = new Set<string>()
  const hasContent = (text: string) => text.replace(/<!--[\s\S]*?-->/g, '').trim().length > 0
  let end = 0
  for (const { id, range } of doc.slides()) {
    if (!id || ids.has(id) || hasContent(doc.source.slice(end, range.start))) return false
    ids.add(id)
    end = range.end
  }
  return !hasContent(doc.source.slice(end)) && !/<script\b/i.test(doc.source)
}

/** Render from the working page, including its own CSS, fonts, scripts and assets. */
export async function renderSlides(deck: DeckSession, work: Workcopy, ids: string[], signal: AbortSignal, view?: SlideView, small = false) {
  const images: Rendered[] = []
  if (!ids.length) return images
  signal.throwIfAborted()
  return useRenderWindow(signal, async slot => {
    const { win, page } = slot
    const files = nodeFiles(work.dir)
    const adapter = await deck.openCopy(files, work.dir)
    const doc = DeckDoc.parse(await adapter.slides.read())
    const { size } = adapter
    const width = small ? 320 : Math.round(size.width)
    win.setContentSize(width, Math.max(1, Math.round(width * size.height / size.width)))
    const url = 'deck://' + deck.id + '/__ai/' + work.id + '/__page?mode=edit'
    // Scripts can initialize arbitrary DOM state at load. Replay them, and foreign
    // runtimes, on a fresh document even when the same window is reused.
    const patchable = deck.dialect.id === 'slidewright' && !await files.exists('deck.js') && patchableFragment(doc)
    let resources: string | undefined
    if (patchable) {
      const paths = (await adapter.copyFiles!()).filter(path => path !== 'slides.html').sort()
      const stamps = await Promise.all(paths.map(async path => {
        const info = await stat(await confined(work.dir, path), { bigint: true })
        return [path, String(info.ino), String(info.ctimeNs), String(info.size)]
      }))
      resources = JSON.stringify(stamps)
    }
    if (!page || resources === undefined || page.url !== url || page.resources !== resources) {
      await win.loadURL(url)
    } else if (page.doc.source !== doc.source) {
      const order = doc.slides().map(s => s.id)
      const html = Object.fromEntries(order.filter(id => !page.doc.slide(id) || page.doc.slideHtml(id) !== doc.slideHtml(id))
        .map(id => [id, doc.slideHtml(id)]))
      await win.webContents.executeJavaScript('(' + patchSlides.toString() + ')(document.querySelector("main.deck"),' +
        JSON.stringify({ order, html }) + '); window.deck.refresh()')
    }
    slot.page = resources === undefined ? undefined : { url, resources, doc }
    for (const id of ids) {
      signal.throwIfAborted()
      if (!doc.slide(id)) continue
      // Claude sees each slide whole, as the editor shows it, except a step the person is previewing on the current one.
      const previewing = view?.active === id && view.allSteps === false
      const image = await captureSlide(win, id, !previewing, previewing ? view.step : 0)
      if (image.isEmpty()) throw new Error('Could not render slide ' + id)
      const overflow = await win.webContents.executeJavaScript('(' + overflowingSlides.toString() + ')().includes(' + JSON.stringify(id) + ')')
      images.push({ overflow, file: id + '.png', bytes: (image.getSize().width > width ? image.resize({ width }) : image).toPNG() })
    }
    return images
  })
}

// Navigate to a clean document before composing captures. Slide scripts never run in it.
export async function contactSheet(shots: Rendered[], signal: AbortSignal) {
  signal.throwIfAborted()
  return useRenderWindow(signal, async slot => {
    const { win } = slot
    slot.page = undefined
    await win.loadURL('about:blank')
    const cells = shots.map((s, i) => ({ label: (i + 1) + ' · ' + s.file.slice(0, -4), png: s.bytes.toString('base64') }))
    async function draw(cells: { label: string; png: string }[]) {
      const cols = Math.ceil(Math.sqrt(cells.length))
      const width = Math.min(320, Math.floor(6000 / cols))
      const canvas = document.createElement('canvas')
      canvas.width = width * cols
      const height = Math.round(width * .68) + 22
      canvas.height = height * Math.ceil(cells.length / cols)
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = '#171717'
      ctx.font = '15px sans-serif'
      for (const [i, cell] of cells.entries()) {
        const image = new Image()
        image.src = 'data:image/png;base64,' + cell.png
        await image.decode()
        const x = (i % cols) * width, y = Math.floor(i / cols) * height
        const scale = Math.min((width - 4) / image.width, (height - 24) / image.height)
        ctx.drawImage(image, x, y, image.width * scale, image.height * scale)
        ctx.fillText(cell.label, x + 3, y + height - 6, width - 6)
      }
      return canvas.toDataURL('image/png').split(',')[1]
    }
    const encoded = await win.webContents.executeJavaScript('(' + draw.toString() + ')(' + JSON.stringify(cells) + ')')
    return { file: 'shots/contact-sheet.png', bytes: Buffer.from(encoded, 'base64') }
  })
}

/** Run the interactive blocks on these slides in the working page: setup must not throw or reach the network. */
export async function smokeBlocks(deck: DeckSession, work: Workcopy, ids: string[], signal: AbortSignal) {
  if (!ids.length) return []
  return useRenderWindow(signal, async slot => {
    const { win } = slot
    slot.page = undefined
    const errors: string[] = []
    const listen = (details: Electron.Event<Electron.WebContentsConsoleMessageEventParams>) => {
      // Setup failures are reported from data-block-error below.
      if (details.level === 'error' && !/^Block [a-z0-9-]+ failed to start/.test(details.message)) errors.push(details.message)
    }
    win.webContents.on('console-message', listen)
    try {
      await win.loadURL('deck://' + deck.id + '/__ai/' + work.id + '/__page?mode=edit')
      async function run(ids: string[]) {
        const blocked: string[] = []
        document.addEventListener('securitypolicyviolation', event => blocked.push(event.blockedURI || event.effectiveDirective))
        document.documentElement.dataset.blocks = 'live'
        for (const id of ids) {
          window.deck.goto(id)
          await new Promise(resolve => setTimeout(resolve, 250))
        }
        const failed = Array.from(document.querySelectorAll('[data-block-error]'), el => ({
          slide: el.closest('section.slide')?.getAttribute('data-id') ?? undefined,
          message: 'Block "' + el.getAttribute('data-block') + '" failed to start: ' + el.getAttribute('data-block-error') }))
        delete document.documentElement.dataset.blocks
        return { failed, blocked }
      }
      const result: { failed: { slide?: string; message: string }[]; blocked: string[] } =
        await win.webContents.executeJavaScript('(' + run.toString() + ')(' + JSON.stringify(ids) + ')')
      signal.throwIfAborted()
      return [...result.failed,
        ...[...new Set(result.blocked)].map(url => ({ message: 'A block tried to reach the network (' + url.slice(0, 120) + '). Blocks must work offline.' })),
        ...errors.map(message => ({ message: 'Script error: ' + message.slice(0, 300) }))]
    } finally { win.webContents.off('console-message', listen) }
  })
}
