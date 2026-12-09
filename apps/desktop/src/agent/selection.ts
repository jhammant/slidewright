import type { Layer } from '../shared/agent-protocol'
import { touches, type Rect } from './geometry'
import { blockSelector, capabilities, inline, refFor, textBlock } from './dom'

export function contentRoot(slide: Element) {
  return capabilities.contentRoot ? slide.querySelector(capabilities.contentRoot) : slide
}

export function isLayer(el: Element) {
  const slide = el.closest('section.slide[data-id]')
  return !!slide && el !== contentRoot(slide) && !!refFor(el)?.path?.length &&
    !el.closest('aside.notes,script,style,template,link,meta')
}

export function onCanvas(el: Element) {
  return isLayer(el) && !el.closest('[hidden],[data-locked]')
}

export function layerTree(root: Element): Layer[] {
  const layout = getComputedStyle(root).display
  const ordered = /flex|grid/.test(layout)
  return Array.from(root.children).filter(isLayer).map((el, index) => {
    const excerpt = el.textContent?.trim().replace(/\s+/g, ' ').slice(0, 36)
    const name = el.hasAttribute('data-lens') ? 'Lens layer' : el.getAttribute('data-k') ?? [el.localName, excerpt].filter(Boolean).join(' · ')
    const css = getComputedStyle(el)
    const positioned = !!css.position && css.position !== 'static'
    const z = positioned || ordered ? Number(css.zIndex) || 0 : 0
    const stacking = positioned || (ordered && !!css.zIndex && css.zIndex !== 'auto') ||
      (!!css.transform && css.transform !== 'none') || (!!css.opacity && Number(css.opacity) < 1)
    const phase = stacking ? 3 : css.display.startsWith('inline') ? 2 : css.float && css.float !== 'none' ? 1 : 0
    return { index, order: ordered ? Number(css.order) || 0 : 0, z, phase,
      layer: { ref: refFor(el)!, name, hidden: el.hasAttribute('hidden'), locked: el.hasAttribute('data-locked'), children: layerTree(el) } }
  }).sort((a, b) => b.z - a.z || b.phase - a.phase || b.order - a.order || b.index - a.index).map(row => row.layer)
}

export function groupMembers(el: Element, inside = false): Element[] {
  if (!onCanvas(el)) return []
  const group = !inside && el.closest('[data-group]')
  if (!group || !group.getAttribute('data-group') || !onCanvas(group)) return [el]
  const root = contentRoot(el.closest('section.slide')!)!
  return Array.from(root.querySelectorAll('[data-group]')).filter(member =>
    onCanvas(member) && member.getAttribute('data-group') === group.getAttribute('data-group'))
}

/** Moving both a parent and its child would apply the same displacement twice. */
export function selectMembers(current: Element[], picked: Element[], toggle = false) {
  const all = toggle && picked.every(el => current.includes(el))
    ? current.filter(el => !picked.includes(el)) : [...new Set([...(toggle ? current : []), ...picked])]
  return all.filter(el => !all.some(other => other !== el && other.contains(el)))
}

export function marqueeMembers(root: Element, area: Rect): Element[] {
  function hits(el: Element): Element[] {
    if (!onCanvas(el) || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return []
    const r = el.getBoundingClientRect()
    const inside = r.x >= area.x && r.y >= area.y && r.right <= area.x + area.width && r.bottom <= area.y + area.height
    if (!inside && !textBlock(el) && el.children.length) {
      const nested = Array.from(el.children).flatMap(hits)
      if (nested.length) return nested
    }
    return touches(area, r) ? groupMembers(el) : []
  }
  return Array.from(root.children).flatMap(hits)
}

/**
 * The element a click on the active slide picks: the block of text around bold or linked words,
 * a whole group, or the exact element with Cmd or Ctrl held. Null for empty slide area.
 */
export function clickTarget(event: MouseEvent, allowed: (el: Element) => boolean = onCanvas) {
  const el = event.target
  if (!(el instanceof Element) || !el.closest('section.slide[data-active]') || el.matches('section.slide') || el.closest('aside.notes')) return null
  if (!allowed(el)) return null
  if (event.metaKey || event.ctrlKey) return el
  // The insides of an interactive block are drawn by its script, so a click picks the whole block.
  const block = el.closest(blockSelector)
  if (block && allowed(block)) return block
  const group = el.closest('[data-group]')
  if (group && allowed(group)) return group
  for (let node: Element | null = el; node && !node.matches('section.slide'); node = node.parentElement) {
    if (!allowed(node)) break
    const holder = node.parentElement
    if (inline.has(node.localName) && !node.matches('[data-k]') && holder && textBlock(holder) && allowed(holder)) continue
    if (node.matches('[data-k],img,video,svg') || textBlock(node) ||
        getComputedStyle(node).backgroundImage?.includes('url(')) return node
  }
  return el.childElementCount ? null : el
}
