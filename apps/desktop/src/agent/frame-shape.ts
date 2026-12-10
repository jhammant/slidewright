import type { ElementRef } from '@slidewright/core'
import type { FromAgent } from '../shared/agent-protocol'
import { unframedStyle } from '../shared/frames'
import { designRect, type Rect } from './geometry'
import { offsetOf, scaleOf, setOffset } from './inspect'
import { layoutRect } from './dom'

/** Screen width over height for each device. A browser window keeps the element's own shape. */
export const screens: Record<string, number | undefined> = { laptop: 16 / 10, phone: 9 / 19.5 }

/** Room left between a framed element and the slide edge, so the bezel, its shadow and a moderate tilt stay on the slide. */
export function frameMargin(slide: Rect) {
  return Math.round(Math.min(slide.width, slide.height) * .075)
}

/**
 * Where a framed element goes. The device's longer side takes the element's longer dimension (the part on the
 * slide), the other side follows from the device, and the result is centred where the element was and fitted
 * inside the slide with a margin. A landscape picture keeps its width in a laptop and a portrait one its height
 * in a phone; a portrait picture becomes a laptop as wide as it was tall, rather than one that keeps the height
 * and spreads over the rest of the slide.
 * @param heightPerWidth the outer height for one unit of width that gives the device's screen shape, or
 *   undefined to keep the element's own shape.
 */
export function frameRect(box: Rect, slide: Rect, heightPerWidth: number | undefined, margin = frameMargin(slide)): Rect {
  const left = Math.max(box.x, slide.x), top = Math.max(box.y, slide.y)
  const usable = { x: left, y: top, width: Math.max(1, Math.min(box.x + box.width, slide.x + slide.width) - left),
    height: Math.max(1, Math.min(box.y + box.height, slide.y + slide.height) - top) }
  let { width, height } = usable
  if (heightPerWidth) {
    const long = Math.max(width, height)
    if (heightPerWidth < 1) [width, height] = [long, long * heightPerWidth]
    else [width, height] = [long / heightPerWidth, long]
  }
  const room = { x: slide.x + margin, y: slide.y + margin, width: slide.width - 2 * margin, height: slide.height - 2 * margin }
  const shrink = Math.min(1, room.width / width, room.height / height)
  width *= shrink
  height *= shrink
  const centre = { x: usable.x + usable.width / 2, y: usable.y + usable.height / 2 }
  const clamp = (start: number, size: number, low: number, span: number) => Math.min(Math.max(start, low), low + span - size)
  const round = (n: number) => Math.round(n * 100) / 100
  return { x: round(clamp(centre.x - width / 2, width, room.x, room.width)), y: round(clamp(centre.y - height / 2, height, room.y, room.height)),
    width: round(width), height: round(height) }
}

/**
 * Measures the device-shaped box for an element on the live page: the frame is put on briefly to read its
 * bezels, the element is sized and placed like a resize handle would, and everything is put back.
 */
export function shapeFrame(el: HTMLElement | SVGElement, ref: ElementRef, frame: string, main: HTMLElement): Extract<FromAgent, { type: 'frameCommit' }> {
  const scale = scaleOf(main)
  const rect = (node: Element) => designRect(layoutRect(node), main.getBoundingClientRect(), scale)
  const style = el.getAttribute('style'), framed = el.getAttribute('data-frame')
  try {
    // Start from the element as it was before any frame, so switching devices gives what choosing one first would.
    for (const [name, value] of Object.entries(unframedStyle(el.getAttribute('data-sw-unframed')))) {
      if (value) el.style.setProperty(name, value)
      else el.style.removeProperty(name)
    }
    el.removeAttribute('data-frame')
    const box = rect(el), slide = rect(el.closest('section.slide')!)
    el.setAttribute('data-frame', frame)
    // The bezels are a share of the width, so a trial size tells how much the screen loses across and down.
    el.style.setProperty('width', '1000px')
    el.style.setProperty('height', '1000px')
    el.style.setProperty('--frame-unit', '10px')
    const css = getComputedStyle(el)
    const padding = (a: string, b: string) => (parseFloat(css.getPropertyValue('padding-' + a)) || 0) + (parseFloat(css.getPropertyValue('padding-' + b)) || 0)
    const across = (el.clientWidth - padding('left', 'right')) / 1000
    const lost = (1000 - el.clientHeight + padding('top', 'bottom')) / 1000
    const ratio = screens[frame]
    const target = frameRect(box, slide, ratio && across > 0 ? across / ratio + lost : undefined)
    el.style.setProperty('width', target.width + 'px')
    el.style.setProperty('height', target.height + 'px')
    el.style.setProperty('--frame-unit', target.width / 100 + 'px')
    const actual = rect(el), previous = offsetOf(el)
    const offset = { x: Math.round((previous.x + target.x - actual.x) * 100) / 100, y: Math.round((previous.y + target.y - actual.y) * 100) / 100 }
    setOffset(el, offset.x, offset.y)
    return { type: 'frameCommit', ref, frame, width: target.width, height: target.height, offset }
  } finally {
    if (style === null) el.removeAttribute('style')
    else el.setAttribute('style', style)
    if (framed === null) el.removeAttribute('data-frame')
    else el.setAttribute('data-frame', framed)
  }
}
