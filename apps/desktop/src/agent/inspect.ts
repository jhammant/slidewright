import { capabilities, editable, refFor } from './dom'
import { designRect } from './geometry'
import type { Selection } from '../shared/agent-protocol'

export function scaleOf(main: HTMLElement) {
  return main.offsetWidth ? main.getBoundingClientRect().width / main.offsetWidth || 1 : 1
}

// Non-replaced inline boxes ignore CSS translate, width and height in a browser.
export function needsInlineBox(el: Element) {
  return el instanceof HTMLElement && !el.matches('img,video,audio,canvas,iframe,input,textarea,select,object,embed') &&
    getComputedStyle(el).display === 'inline'
}

export function offsetOf(el: Element) {
  if (capabilities.move === 'left-top') {
    const css = getComputedStyle(el)
    const position = (value: string, offset: number) => value?.endsWith('px') ? parseFloat(value) : offset || 0
    return { x: position(css.left, (el as HTMLElement).offsetLeft), y: position(css.top, (el as HTMLElement).offsetTop) }
  }
  const tokens = getComputedStyle(el).translate?.split(/\s+/) ?? []
  const px = (value = '', size: number) => (parseFloat(value) || 0) * (value.endsWith('%') ? size / 100 : 1)
  return { x: px(tokens[0], el.clientWidth), y: px(tokens[1], el.clientHeight) }
}

export function setOffset(el: HTMLElement | SVGElement, x: number, y: number) {
  if (capabilities.move === 'left-top') {
    el.style.left = x + 'px'
    el.style.top = y + 'px'
  } else el.style.translate = x + 'px ' + y + 'px'
}

const properties = ['font-size', 'font-weight', 'font-style', 'text-align', 'color', 'line-height',
  'letter-spacing', 'opacity', 'background-color', 'padding', 'border-radius', 'border-top-width',
  'border-top-color', 'border-top-style', 'border-style', 'object-fit', 'background-size', 'width', 'height']

export function describe(el: Element | null, main: HTMLElement): Selection | null {
  const ref = el && refFor(el)
  if (!el || !ref) return null
  const css = getComputedStyle(el)
  const theme = getComputedStyle(main)
  const swatches = Array.from({ length: theme.length }, (_, i) => theme.item(i)).filter(name => name.startsWith('--') &&
    globalThis.CSS?.supports?.('color', theme.getPropertyValue(name).trim()))
  return { ref, tag: el.localName, text: el.textContent ?? '', leaf: !el.childElementCount,
    slideRect: designRect(el.closest('section.slide')!.getBoundingClientRect(), main.getBoundingClientRect(), scaleOf(main)),
    rect: designRect(el.getBoundingClientRect(), main.getBoundingClientRect(), scaleOf(main)),
    inlineBox: needsInlineBox(el), offset: offsetOf(el), image: el.matches('img,video') || css.backgroundImage?.includes('url('),
    editable: editable(el), styles: Object.fromEntries(properties.map(p => [p, css.getPropertyValue(p)])),
    swatches: Object.fromEntries(swatches.map(name => [name, css.getPropertyValue(name).trim()])) }
}
