// Each function runs inside the sandboxed print window. Keep its body self-contained.
import type { ExportPage } from './plan'

export async function settleMedia() {
  const media: Promise<unknown>[] = []
  for (const img of document.images) {
    if (!img.getClientRects().length || (!img.src && !img.srcset)) continue
    img.loading = 'eager'
    media.push(img.decode().catch(() => { throw new Error('Could not load image: ' + (img.currentSrc || img.src).slice(0, 160)) }))
  }
  for (const video of document.querySelectorAll('video')) {
    video.pause()
    if (!video.poster || !video.getClientRects().length) continue
    const poster = new Image()
    poster.src = video.poster
    media.push(poster.decode().catch(() => { throw new Error('Could not load video poster: ' + video.poster.slice(0, 160)) }))
    video.removeAttribute('autoplay')
    video.removeAttribute('src')
    video.querySelectorAll('source').forEach(source => source.remove())
    video.load()
  }
  // Web embeds print as the player's placeholder page; wait for it, briefly, rather than capture a blank frame.
  for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe[data-embed][srcdoc]')) {
    if (!frame.getClientRects().length || frame.contentDocument?.body?.childElementCount) continue
    media.push(new Promise<void>(resolve => { frame.addEventListener('load', () => resolve(), { once: true }); setTimeout(resolve, 1000) }))
  }
  // Layout starts demand-loaded web fonts, including fonts used only on a notes page.
  void document.body.offsetHeight
  await Promise.all([...media, document.fonts.ready])
  // A hidden window may never be given an animation frame, so two frames are a hint with a short upper bound.
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 250)
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
  })
}

export function layOutPages(pages: ExportPage[], includeHidden: boolean) {
  const stage = document.querySelector<HTMLElement>('main.deck')!
  const runtime = (window as unknown as { deck: { setMode(mode: string): void; refresh(): void; goto(id: string, step: number): void } }).deck
  if (!stage || !runtime) throw new Error('The deck player did not load.')
  const slides = new Map(Array.from(stage.querySelectorAll<HTMLElement>(':scope > section.slide'), s => [s.dataset.id!, s]))
  if (includeHidden) {
    slides.forEach(slide => slide.removeAttribute('data-hidden'))
    runtime.refresh()
  }
  // The normal handout and PNGs need no DOM changes. Keep original sibling positions for theme selectors.
  if (pages.every(page => !page.notes && page.step === null)) return
  const builds = pages.some(page => page.step !== null)
  if (builds) runtime.setMode('present')
  const output: HTMLElement[] = []
  for (const page of pages) {
    const original = slides.get(page.id)
    if (!original) throw new Error('The deck changed during export.')
    let section = original
    if (page.notes) {
      section = document.createElement('section')
      section.className = 'slide'
      section.dataset.id = page.id
      const title = document.createElement('h2')
      title.textContent = original.dataset.title || original.querySelector('h1,h2,h3')?.textContent || page.id
      const body = document.createElement('div')
      const notes = original.querySelector(':scope > aside.notes')
      if (notes) body.append(...Array.from(notes.childNodes, node => node.cloneNode(true)))
      section.append(title, body)
    } else if (page.step !== null) {
      // Let deck.js react on the original slide before freezing this state.
      runtime.goto(page.id, page.step)
      section = original.cloneNode(true) as HTMLElement
      const canvases = section.querySelectorAll('canvas')
      original.querySelectorAll('canvas').forEach((canvas, i) => canvases[i]?.getContext('2d')?.drawImage(canvas, 0, 0))
      for (const cue of section.querySelectorAll<HTMLElement>('[data-s]')) {
        if (!cue.classList.contains('is-on')) cue.style.setProperty('visibility', 'hidden', 'important')
      }
    }
    output.push(section)
  }
  if (builds) runtime.setMode('print')
  stage.replaceChildren(...output)
}

export function overflowingSlides() {
  const affected: string[] = []
  for (const slide of document.querySelectorAll<HTMLElement>('section.slide[data-id]')) {
    const bounds = slide.getBoundingClientRect()
    for (const child of slide.querySelectorAll('*')) {
      if (!child.getClientRects().length || getComputedStyle(child).visibility !== 'visible') continue
      const box = child.getBoundingClientRect()
      if (box.width === 0 && box.height === 0) continue
      if (box.left < bounds.left || box.top < bounds.top || box.right > bounds.right || box.bottom > bounds.bottom) {
        affected.push(slide.dataset.id!)
        break
      }
    }
  }
  return affected
}
