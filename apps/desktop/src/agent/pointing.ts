import type { FromAgent, PinMark } from '../shared/agent-protocol'
import { areaLabel, elementLabel } from '../shared/voice-review'
import { refFor, resolveRef } from './dom'
import { scaleOf } from './inspect'
import { clickTarget, isLayer } from './selection'

// Locked elements, such as a background picture, can be pointed at even though they cannot be selected.
const pointable = (el: Element) => isLayer(el) && !el.closest('[hidden]')
const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'dragstart', 'focusin']

/**
 * Voice review pointing: while it is on, a click pins what it lands on instead of selecting,
 * editing, dragging or activating anything in the slide. Pins show as numbered badges in the
 * editor's overlay, never in the deck's markup.
 */
export function pointing(main: HTMLElement, layer: HTMLElement, post: (message: FromAgent) => void) {
  let on = false
  let pins: PinMark[] = []
  let focus: number | undefined
  let accent = '#3976c5'
  const badges = document.createElement('div')
  layer.append(badges)
  const hover = document.createElement('div')
  hover.style.cssText = 'display:none;position:absolute;box-sizing:border-box;border:2px dashed #3976c5'
  layer.append(hover)
  const cursor = document.createElement('style')
  cursor.textContent = 'html[data-pointing], html[data-pointing] * { cursor: crosshair !important }'
  document.head.append(cursor)

  const activeSlide = () => main.querySelector('section.slide[data-active]')
  function designPoint(e: MouseEvent) {
    const slide = activeSlide()!
    const box = slide.getBoundingClientRect(), scale = scaleOf(main)
    const width = box.width / scale, height = box.height / scale
    const clamp = (value: number, max: number) => Math.round(Math.min(max, Math.max(0, value)))
    return { point: { x: clamp((e.clientX - box.left) / scale, width), y: clamp((e.clientY - box.top) / scale, height) }, size: { width, height } }
  }
  function pin(e: MouseEvent) {
    if (!activeSlide()) return
    const el = clickTarget(e, pointable)
    const ref = el && refFor(el)
    const { point, size } = designPoint(e)
    if (!el || !ref) { post({ type: 'pin', ref: null, label: areaLabel(point, size), point }); return }
    const image = el.matches('img,video,picture') || getComputedStyle(el).backgroundImage.includes('url(')
    post({ type: 'pin', ref, tag: el.localName, label: elementLabel({ tag: el.localName, text: el.textContent ?? '', image }), point })
  }
  function outline(el: Element | null) {
    if (!el?.isConnected) { hover.style.display = 'none'; return }
    const { x, y, width, height } = el.getBoundingClientRect()
    Object.assign(hover.style, { display: 'block', borderColor: accent, left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' })
  }
  function draw() {
    badges.replaceChildren()
    const slide = activeSlide()
    if (!slide) return
    const id = slide.getAttribute('data-id')
    const box = slide.getBoundingClientRect(), scale = scaleOf(main)
    for (const mark of pins.filter(p => p.slide === id)) {
      const el = mark.ref && resolveRef(main, mark.ref)
      const rect = el?.isConnected && el.getClientRects().length ? el.getBoundingClientRect() : null
      const x = rect ? rect.left : box.left + mark.point.x * scale
      const y = rect ? rect.top : box.top + mark.point.y * scale
      const badge = document.createElement('span')
      badge.dataset.voicePin = String(mark.n)
      badge.textContent = String(mark.n)
      badge.title = 'Remove pin ' + mark.n
      const ring = mark.n === focus ? 'box-shadow:0 0 0 3px white,0 0 0 5px ' + accent + ';' : 'box-shadow:0 0 0 2px white;'
      badge.style.cssText = 'position:absolute;min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;border-radius:10px;' +
        'font:600 11px/20px system-ui,sans-serif;text-align:center;color:white;pointer-events:auto;cursor:pointer;user-select:none;' +
        ring + 'background:' + accent + ';left:' + Math.max(0, x - 10) + 'px;top:' + Math.max(0, y - 10) + 'px'
      badges.append(badge)
    }
  }
  function intercept(e: Event) {
    const badge = e.target instanceof Element ? e.target.closest('[data-voice-pin]') : null
    if (badge && badges.contains(badge)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.type === 'click') post({ type: 'unpin', n: Number(badge.getAttribute('data-voice-pin')) })
      return
    }
    if (!on) return
    if (e.type !== 'focusin') e.preventDefault()
    e.stopImmediatePropagation()
    if (e.type === 'click' && (e as MouseEvent).button === 0) pin(e as MouseEvent)
  }
  // Capture on the window runs before the editor's and the slide's own listeners.
  for (const type of blocked) window.addEventListener(type, intercept, true)
  window.addEventListener('pointermove', e => {
    if (!on) return
    e.stopImmediatePropagation()
    outline(clickTarget(e, pointable))
  }, true)
  window.addEventListener('scroll', draw, true)
  main.addEventListener('transitionend', draw, true)
  main.addEventListener('animationend', draw, true)

  return {
    draw,
    accent(color: string) { accent = color; draw() },
    set(value: boolean) {
      on = value
      document.documentElement.toggleAttribute('data-pointing', on)
      if (!on) outline(null)
    },
    show(marks: PinMark[], focused?: number) {
      pins = marks
      focus = focused
      draw()
    }
  }
}
