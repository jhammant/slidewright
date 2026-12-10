import type { ElementRef } from '@slidewright/core'
export { patchSlides } from '../shared/patch-slides'

type AgentCapabilities = Pick<import('../shared/dialect').DialectDeck['capabilities'], 'contentRoot' | 'runtimeNodes' | 'move' | 'preview' | 'steps'>
export const capabilities: Partial<AgentCapabilities> = JSON.parse(decodeURIComponent(document.currentScript?.getAttribute('data-capabilities') ?? '%7B%7D'))
export function stageElement() {
  return document.querySelector<HTMLElement>('main.deck,[data-deck-stage]') ?? document.querySelector('section.slide[data-id]')?.parentElement
}
function ignored(el: Element) { return capabilities.runtimeNodes?.some(selector => el.closest(selector)) }
function children(el: Element) { return Array.from(el.children).filter(child => !ignored(child)) }
export const inline = new Set('b strong i em u span a br code sup sub'.split(' '))
/** A block of running text: it has words, and everything inside it is inline markup. */
export function textBlock(node: Element) {
  return Boolean(node.textContent?.trim()) && Array.from(node.querySelectorAll('*')).every(child => inline.has(child.localName))
}
export function refFor(element: Element): ElementRef | null {
  const slide = element.closest('section.slide[data-id]')
  if (!slide || ignored(element) || (capabilities.contentRoot && !slide.querySelector(capabilities.contentRoot)?.contains(element))) return null
  const path: number[] = []
  let node = element
  while (node !== slide) {
    const parent = node.parentElement!
    path.unshift(children(parent).indexOf(node))
    node = parent
  }
  const k = element.getAttribute('data-k')
  return { slide: slide.getAttribute('data-id')!, path, ...(k !== null && { k }) }
}

export function resolveRef(root: ParentNode, ref: ElementRef) {
  let node: Element | undefined = Array.from(root.querySelectorAll('section.slide')).find(s => s.getAttribute('data-id') === ref.slide)
  if (!node) return
  if (ref.k !== undefined) {
    if (node.getAttribute('data-k') === ref.k) return node
    const root = capabilities.contentRoot ? node.querySelector(capabilities.contentRoot) : node
    if (root?.getAttribute('data-k') === ref.k) return root
    return Array.from(root?.querySelectorAll('[data-k]') ?? []).find(el => el.getAttribute('data-k') === ref.k && !ignored(el))
  }
  for (const i of ref.path ?? []) node = node && children(node)[i]
  return node
}

/** The layout box of an element. A tilted or framed element is measured without its tilt, so the
 * selection outline and resize handles follow the box that width, height and translate change. */
export function layoutRect(el: Element) {
  if (!(el instanceof HTMLElement || el instanceof SVGElement) || !el.matches('[data-frame], [style*="--tilt-"]')) return el.getBoundingClientRect()
  const style = el.getAttribute('style')
  el.style.setProperty('transform', 'none', 'important')
  const rect = el.getBoundingClientRect()
  if (style === null) el.removeAttribute('style')
  else el.setAttribute('style', style)
  return rect
}

/** The corners of a tilted element as drawn, in screen pixels from the top left of its untilted layout box. */
export function tiltedCorners(el: Element) {
  if (!(el instanceof HTMLElement) || !el.offsetWidth || !el.matches('[data-frame], [style*="--tilt-"]')) return
  const css = getComputedStyle(el)
  if (css.transform === 'none') return
  const matrix = new DOMMatrix(css.transform)
  const scale = layoutRect(el).width / el.offsetWidth
  const [ox = 0, oy = 0] = css.transformOrigin.split(' ').map(parseFloat)
  const flat = [[0, 0], [el.offsetWidth, 0], [el.offsetWidth, el.offsetHeight], [0, el.offsetHeight]]
  const corners = flat.map(([x = 0, y = 0]) => {
    const p = matrix.transformPoint(new DOMPoint(x - ox, y - oy))
    return { x: (p.x / p.w + ox) * scale, y: (p.y / p.w + oy) * scale }
  })
  // A frame's perspective alone moves nothing: only a turned element is outlined as drawn.
  return corners.some((p, i) => Math.hypot(p.x - flat[i]![0]! * scale, p.y - flat[i]![1]! * scale) > .5) ? corners : undefined
}

/** Interactive blocks and web embeds are selected whole. Their insides are never edited on the canvas. */
export const blockSelector = '[data-block], iframe[data-embed]'

/** While Try it is on, pointer and key input inside a block belongs to the block. */
export function trying(target: EventTarget | null) {
  return document.documentElement.dataset.blocks === 'live' && target instanceof Element && !!target.closest(blockSelector)
}

export function editable(el: Element) {
  return el instanceof HTMLElement && !el.closest(blockSelector) && !el.matches('section,aside,script,style,iframe,img,video,audio,br,hr,input,button,select,textarea,object,embed,canvas,[data-camera]') &&
    Array.from(el.querySelectorAll('*')).every(child => inline.has(child.localName))
}

/** Only original inline nodes may retain their original attributes. Pasted markup gains none. */
export function originalAttributes(el: Element) {
  const attrs = new WeakMap<Element, [string, string][]>()
  for (const child of el.querySelectorAll('*')) attrs.set(child, Array.from(child.attributes, a => [a.name, a.value]))
  return attrs
}

export function cleanInline(el: Element, originals: ReturnType<typeof originalAttributes>) {
  function copy(node: Node, output: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      output.appendChild(document.createTextNode(node.textContent || ''))
      return
    }
    if (!(node instanceof Element) || node.matches('script,style,template,iframe,object')) return
    let target = output
    if (inline.has(node.localName)) {
      const clean = document.createElement(node.localName)
      for (const [name, value] of originals.get(node) ?? []) {
        if (/^on/i.test(name) || (name === 'href' && /^\s*(?:javascript|data|vbscript):/i.test(value))) continue
        clean.setAttribute(name, value)
      }
      target = output.appendChild(clean)
    } else if (node.matches('div,p') && output.hasChildNodes()) output.appendChild(document.createElement('br'))
    for (const child of node.childNodes) copy(child, target)
  }
  const wrapper = document.createElement('div')
  for (const child of el.childNodes) copy(child, wrapper)
  return wrapper.innerHTML
}
