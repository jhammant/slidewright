import { blockSelector, capabilities, patchSlides, stageElement } from './dom'
import type { InkChange, InkMode, InkPageCommand } from '../shared/ink'
import type { Mark, PageCommand, PageReport } from '../shared/presentation'
import { recordingSurface } from './record'

function annotations(main: HTMLElement) {
  const layer = document.createElement('div')
  layer.style.cssText = 'position:fixed;pointer-events:none;overflow:hidden;z-index:2147483646'
  layer.setAttribute('aria-hidden', 'true')
  const dot = document.createElement('span')
  dot.style.cssText = 'position:absolute;width:1.6%;aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;background:#ff5858;box-shadow:0 0 8px #ff5b5b;opacity:0;transition:opacity .18s'
  layer.append(dot)
  document.body.append(layer)
  function fit() {
    // On the map the plane is larger than the view, so marks follow the slide on screen.
    const { x, y, width, height } = (main.querySelector(':scope > section.slide[data-active]') ?? main).getBoundingClientRect()
    Object.assign(layer.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' })
  }
  window.addEventListener('resize', () => requestAnimationFrame(fit))
  function clear() { dot.style.opacity = '0' }
  function mark({ phase, x, y }: Mark) {
    if (![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return
    if (phase === 'down') fit()
    Object.assign(dot.style, { left: x * 100 + '%', top: y * 100 + '%', opacity: phase === 'up' ? '0' : '1' })
  }
  return { mark, clear }
}

/** Ink is drawn by the runtime. Its changes cross to the other presentation window through the host. */
function inkCommand(message: InkPageCommand) {
  const ink = window.deck.ink
  switch (message.type) {
    case 'ink': ink?.apply(message.change); break
    case 'inkMode': ink?.set({ drawing: message.drawing, colour: message.colour }); break
    case 'inkEdit': if (message.action === 'undo') ink?.undo(); else ink?.clearSlide(); break
    case 'inkPointer':
      if ([message.x, message.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) ink?.pointer(message.phase, message.x * innerWidth, message.y * innerHeight)
  }
}

export function pageController(main: HTMLElement, preview: boolean, report: (message: PageReport) => void) {
  // Capture source before the runtime adds its own attributes and substitutions.
  document.documentElement.style.backgroundColor = '#000'
  document.body.style.backgroundColor = '#000'
  let original: DocumentFragment | undefined = document.createDocumentFragment()
  original.append(...Array.from(main.children, slide => slide.cloneNode(true)))
  let previous: Record<string, string> | undefined
  let revision = -1
  let syncing = false
  let lastSlide = ''
  const marks = annotations(main)
  const black = document.createElement('div')
  black.dataset.presentationBlank = ''
  black.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:black;pointer-events:none;display:none'
  // Hide the first paint until the hub restores blank and the current build after a reload.
  black.style.display = 'block'
  document.body.append(black)
  const blank = (on: boolean) => { black.style.display = on ? 'block' : 'none' }
  function current() {
    if (syncing || revision < 0) return
    const current = window.deck.current
    if (lastSlide !== current.id) marks.clear()
    lastSlide = current.id
    const jumpHistory = window.deck.jumpHistory
    if (!preview) report({ type: 'current', revision, current, ...(window.deck.route && { route: window.deck.route }),
      ...(jumpHistory?.length && { jumpHistory, backTarget: window.deck.backTarget }) })
  }
  document.addEventListener('deck:slide', current)
  document.addEventListener('deck:step', current)
  document.addEventListener('deck:route', current)
  document.addEventListener('deck:history', current)
  document.addEventListener('deck:map', event => {
    if (!preview) report({ type: 'map', open: (event as CustomEvent<{ open: boolean }>).detail?.open === true, id: window.deck.current.id })
  })
  // The Presenter's current preview runs blocks (?blocks=live). Input inside one operates it.
  // This script runs before the player, which applies the same query.
  const live = new URLSearchParams(location.search).get('blocks') === 'live'
  if (preview) {
    const block = (event: Event) => {
      if (live && event.target instanceof Element && event.target.closest(blockSelector)) return
      event.preventDefault(); event.stopImmediatePropagation()
    }
    for (const name of ['click', 'keydown']) window.addEventListener(name, block, true)
  }
  // Interactive block state crosses windows; a relayed state is applied without being sent back.
  document.addEventListener('deck:block-state', event => {
    const { id, state } = (event as CustomEvent<{ id: string; state: unknown }>).detail ?? {}
    if (typeof id === 'string') report({ type: 'blockState', id, state })
  })
  document.addEventListener('deck:ink', event => report({ type: 'ink', change: (event as CustomEvent<InkChange>).detail }))
  if (!preview) document.addEventListener('deck:ink-mode', event => report({ type: 'inkMode', ...(event as CustomEvent<InkMode>).detail }))
  function blockRects() {
    if (!preview || !live) return
    const area = main.getBoundingClientRect()
    const rects = Array.from(main.querySelectorAll('section.slide[data-active] ' + '[data-block]'), el => el.getBoundingClientRect())
      .filter(r => r.width && r.height).map(r => ({ x: (r.left - area.left) / area.width, y: (r.top - area.top) / area.height,
        width: r.width / area.width, height: r.height / area.height }))
    report({ type: 'blocks', rects })
  }
  if (preview && live) {
    for (const name of ['deck:slide', 'deck:step']) document.addEventListener(name, () => requestAnimationFrame(blockRects))
    window.addEventListener('resize', () => requestAnimationFrame(blockRects))
  }
  // Focus inside a web page cannot be seen from here, so the Stage tells main when it moves there.
  if (!preview) {
    window.addEventListener('blur', () => setTimeout(() => report({ type: 'embedFocus', value: !!document.activeElement?.matches('iframe[data-embed]') })))
    window.addEventListener('focus', () => report({ type: 'embedFocus', value: false }))
  }
  return (message: PageCommand) => {
    switch (message.type) {
      case 'sync': {
        syncing = true
        try {
          const { source, position } = message
          const html = Object.fromEntries(Object.entries(source.html).filter(([id, value]) => previous?.[id] !== value))
          if (capabilities.preview !== 'reload') patchSlides(main, { html, order: source.order }, original)
          original = undefined
          previous = source.html
          if (capabilities.preview !== 'reload') window.deck.refresh()
          if (message.route !== undefined) window.deck.setRoute?.(message.route)
          if (window.deck.restorePosition) window.deck.restorePosition(position.slideId, position.step, position.jumpHistory ?? [])
          else window.deck.goto(position.slideId, position.step)
          blank(message.blank)
          revision = message.revision
        } finally { syncing = false }
        current()
        blockRects()
        break
      }
      case 'route': window.deck.setRoute?.(message.id); break
      case 'back': window.deck.back?.(); break
      case 'jump': (window.deck.jump ?? window.deck.goto)(message.id, message.step); break
      case 'goto': window.deck.goto(message.id, message.step); break
      case 'next': window.deck.next(); break
      case 'prev': window.deck.prev(); break
      case 'blank': blank(message.enabled); break
      case 'blockState': window.deck.setBlockState?.(message.id, message.state); break
      case 'map': window.deck.map?.(message.open); break
      case 'travel': window.deck.setTravel?.(message.value); break
      case 'lens': window.deck.setLens?.(message.point); break
      case 'release': {
        const focused = document.activeElement
        if (focused instanceof HTMLElement && focused.closest(blockSelector)) focused.blur()
        break
      }
      case 'mark': marks.mark(message); break
      case 'ink': case 'inkMode': case 'inkEdit': case 'inkPointer': inkCommand(message); break
    }
  }
}

/** The editor's read-only map: the player's map overview, reporting the slide it closes on. */
function mapPage(origin: string) {
  document.documentElement.style.backgroundColor = '#202625'
  window.addEventListener('DOMContentLoaded', async () => {
    await window.deckReady
    document.addEventListener('deck:map', event => {
      if ((event as CustomEvent<{ open: boolean }>).detail?.open) return
      window.parent.postMessage({ type: 'map', open: false, id: window.deck.current.id } satisfies PageReport, origin)
    })
    window.deck.map?.(true)
  }, { once: true })
}

const origin = document.currentScript?.getAttribute('data-editor-origin')
const main = stageElement()
if (main && origin && new URLSearchParams(location.search).get('control') === 'map') mapPage(origin)
else if (main && origin) {
  const preview = window.parent !== window
  if (!preview) document.title += ' - Slides'
  const stage = window.stageControl
  const report = (message: PageReport) => {
    if (preview) window.parent.postMessage(message, origin)
    else stage?.report(message)
  }
  // The script precedes the runtime. Access its API only after page initialization.
  const receive = pageController(main, preview, report)
  const record = preview ? undefined : recordingSurface(main, report)
  window.addEventListener('DOMContentLoaded', async () => {
    await window.deckReady
    if (preview) window.addEventListener('message', (e: MessageEvent<PageCommand>) => {
      if (e.source === window.parent && e.origin === origin && e.data) receive(e.data)
    })
    else stage?.on(message => message.type === 'record' ? record?.(message) : receive(message))
    report({ type: 'ready' })
  }, { once: true })
}
