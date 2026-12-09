import type { ElementRef } from '@slidewright/core'
import type { FromAgent } from '../shared/agent-protocol'
import { bounds, handles, designRect, snapResize, snapMove, type Handle, type Rect, type Point } from './geometry'
import { needsInlineBox, offsetOf, scaleOf, setOffset } from './inspect'
import { contentRoot, groupMembers, isLayer, marqueeMembers, onCanvas } from './selection'
import { capabilities, layoutRect, refFor, trying } from './dom'

type Styled = HTMLElement | SVGElement
const round = (n: number) => Math.round(n * 100) / 100
interface Member {
  el: Styled; ref: ElementRef; before: string | null; original: Rect; offset: Point; inlineBox: boolean; copy?: Styled
}
interface Gesture {
  last?: Point; members: Member[]; original: Rect; start: Point; targets: Rect[]; handle?: Handle;
  click?: Element[]; toggleClick?: boolean; duplicate: boolean; moved: boolean; pointer: number; commit?: FromAgent
}

export function manipulate(main: HTMLElement, layer: HTMLElement, box: HTMLElement,
  selected: () => Element[], target: (e: MouseEvent) => Element | null,
  pick: (els: Element[], toggle?: boolean) => void, draw: (els: Element[]) => void, editing: () => boolean,
  post: (message: FromAgent) => void) {
  const rect = (el: Element) => designRect(layoutRect(el), main.getBoundingClientRect(), scaleOf(main))
  for (const handle of handles) {
    const dot = document.createElement('span')
    dot.dataset.handle = handle
    dot.style.cssText = 'position:absolute;width:9px;height:9px;background:white;border:1px solid #235b9d;box-sizing:border-box;transform:translate(-50%,-50%);pointer-events:auto;touch-action:none;cursor:' + handle + '-resize'
    dot.style.left = handle.includes('w') ? '0' : handle.includes('e') ? '100%' : '50%'
    dot.style.top = handle.includes('n') ? '0' : handle.includes('s') ? '100%' : '50%'
    box.append(dot)
  }
  const guides = ['x','y'].map(axis => {
    const line = document.createElement('div')
    line.style.cssText = 'position:absolute;display:none;background:#ce3380;' +
      (axis === 'x' ? 'top:0;bottom:0;width:1px' : 'left:0;right:0;height:1px')
    line.dataset.snapGuide = axis
    layer.append(line)
    return line
  })
  const marquee = document.createElement('div')
  marquee.style.cssText = 'position:absolute;display:none;border:1px solid #3976c5;background:#3976c518'
  layer.append(marquee)
  let area: { start: Point; pointer: number; root: Element; toggle: boolean; rect?: Rect } | undefined
  let drag: Gesture | undefined
  let suppressClick = false
  function finish(commit: boolean) {
    if (area) {
      const { root, rect, toggle, pointer } = area
      area = undefined
      if (layer.hasPointerCapture?.(pointer)) layer.releasePointerCapture(pointer)
      marquee.style.display = 'none'
      if (commit) {
        const hits = rect ? marqueeMembers(root, rect) : []
        pick(hits, toggle)
      }
      suppressClick = true
    }
    const g = drag
    if (!g) return
    drag = undefined
    if (layer.hasPointerCapture?.(g.pointer)) layer.releasePointerCapture(g.pointer)
    guides.forEach(line => { line.style.display = 'none' })
    for (const member of g.members) {
      member.copy?.remove()
      if (g.moved) {
        if (member.before === null) member.el.removeAttribute('style')
        else member.el.setAttribute('style', member.before)
      }
    }
    if (commit && !g.moved && g.click) pick(g.click, g.toggleClick)
    draw(selected())
    if (commit && g.commit) post(g.commit)
    suppressClick = true
  }
  document.addEventListener('pointerdown', e => {
    suppressClick = false
    if (e.button !== 0 || editing() || drag || area || trying(e.target)) return
    const control = e.target instanceof HTMLElement && box.contains(e.target) ? e.target : null
    const el = control ? selected()[0] : target(e)
    const start = { x: e.clientX, y: e.clientY }
    const slide = main.querySelector('section.slide[data-active]')
    const root = slide && contentRoot(slide)
    if (!root) return
    if (!control && (!(e.target instanceof Element) || !root.contains(e.target))) return
    if (!main.hasAttribute('tabindex')) main.tabIndex = -1
    main.focus({ preventScroll: true })
    if (!el) {
      area = { start, pointer: e.pointerId, root, toggle: e.shiftKey }
      e.preventDefault()
      return
    }
    if (!onCanvas(el)) return
    e.preventDefault()
    const picked = groupMembers(el, e.metaKey || e.ctrlKey)
    const inSelection = picked.every(member => selected().includes(member))
    // Defer removing a selected member until release. Shift-drag still constrains the whole selection.
    if (!control && !inSelection) pick(picked, e.shiftKey)
    const handle = control?.dataset.handle as Handle | undefined
    const members = selected().filter((node): node is Styled =>
      (node instanceof HTMLElement || node instanceof SVGElement) && onCanvas(node)).map(node => ({
      el: node, ref: refFor(node)!, original: rect(node), before: node.getAttribute('style'),
      inlineBox: needsInlineBox(node), offset: offsetOf(node)
    }))
    if (!members.length || members.length !== selected().length || (!control && !picked.some(n => selected().includes(n)))) {
      suppressClick = true
      return
    }
    drag = { members, original: bounds(members.map(m => m.original)), start, handle,
      click: !control && inSelection ? picked : undefined, toggleClick: e.shiftKey,
      targets: [rect(slide!), ...Array.from(root.querySelectorAll('*')).filter(node =>
        isLayer(node) && !node.closest('[hidden]') && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' && !members.some(m => m.el.contains(node))).map(rect)],
      duplicate: e.altKey && !handle, moved: false, pointer: e.pointerId }
  })
  main.addEventListener('dragstart', e => { if (drag) e.preventDefault() })
  document.addEventListener('selectstart', e => { if (drag && !editing()) e.preventDefault() })
  document.addEventListener('pointermove', e => {
    if (area?.pointer === e.pointerId) {
      const { start } = area
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 3 && !area.rect) return
      layer.setPointerCapture(e.pointerId)
      area.rect = { x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY),
        width: Math.abs(start.x - e.clientX), height: Math.abs(start.y - e.clientY) }
      const { x, y, width, height } = area.rect
      Object.assign(marquee.style, { display: 'block', left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' })
      return
    }
    if (drag?.pointer !== e.pointerId) return
    updateDrag(drag, { x: e.clientX, y: e.clientY }, e.shiftKey, e.ctrlKey)
    e.preventDefault()
  })
  function updateDrag(g: Gesture, point: Point, constrain: boolean, suspended: boolean) {
    g.last = point
    const scale = scaleOf(main)
    const delta = { x: (point.x - g.start.x) / scale, y: (point.y - g.start.y) / scale }
    if (!g.moved && Math.hypot(delta.x, delta.y) * scale < 3) return
    if (!g.moved) {
      layer.setPointerCapture(g.pointer)
      if (g.duplicate) for (const m of g.members) {
        m.copy = m.el.cloneNode(true) as Styled
        m.el.after(m.copy)
      }
    }
    g.moved = true
    const m = g.members[0]!
    const node = m.copy ?? m.el
    let snap: { guideX?: number; guideY?: number }
    if (g.handle) {
      if (m.inlineBox) node.style.display = 'inline-block'
      const resized = snapResize(g.original, g.handle, delta, g.targets, constrain || node.matches('img,video'), scale, suspended)
      const next = resized.rect
      snap = resized
      const css = getComputedStyle(node)
      const contentBox = css.boxSizing === 'content-box'
      const inset = (axis: string[]) => contentBox ? axis.reduce((sum, side) => sum +
        (parseFloat(css.getPropertyValue('padding-' + side)) || 0) +
        (parseFloat(css.getPropertyValue('border-' + side + '-width')) || 0), 0) : 0
      const width = round(Math.max(1, next.width - inset(['left','right'])))
      const height = round(Math.max(1, next.height - inset(['top','bottom'])))
      node.style.width = width + 'px'
      node.style.height = height + 'px'
      const actual = rect(node), previous = offsetOf(node)
      const offset = { x: round(previous.x + next.x - actual.x), y: round(previous.y + next.y - actual.y) }
      setOffset(node, offset.x, offset.y)
      g.commit = { type: 'resizeCommit', ref: m.ref, inlineBox: m.inlineBox, width, height,
        ...((capabilities.move === 'left-top' || Math.abs(offset.x - m.offset.x) + Math.abs(offset.y - m.offset.y) > .02) && { offset }) }
    } else {
      const movement = snapMove(g.original, delta, g.targets, constrain, scale, suspended)
      snap = movement
      const moves = g.members.map(member => {
        const node = member.copy ?? member.el
        if (member.inlineBox) node.style.display = 'inline-block'
        const actual = rect(node), previous = offsetOf(node)
        const x = round(previous.x + member.original.x + movement.x - actual.x)
        const y = round(previous.y + member.original.y + movement.y - actual.y)
        setOffset(node, x, y)
        return { type: 'moveCommit' as const, ref: member.ref, inlineBox: member.inlineBox, x, y, duplicate: g.duplicate }
      })
      g.commit = moves.length === 1 ? moves[0] : { type: 'moveMany', moves }
    }
    const stage = main.getBoundingClientRect()
    ;[snap.guideX, snap.guideY].forEach((pos, i) => {
      const line = guides[i]!
      line.style.display = pos === undefined ? 'none' : 'block'
      if (pos !== undefined) line.style[i ? 'top' : 'left'] = (i ? stage.y : stage.x) + pos * scale + 'px'
    })
    draw(g.members.map(m => m.copy ?? m.el))
  }
  function modifiers(e: KeyboardEvent) {
    if (drag?.moved && drag.last && (e.key === 'Control' || e.key === 'Shift')) {
      updateDrag(drag, drag.last, e.shiftKey, e.ctrlKey)
    }
  }
  document.addEventListener('keydown', modifiers)
  document.addEventListener('keyup', modifiers)
  document.addEventListener('pointerup', e => { if (drag?.pointer === e.pointerId || area?.pointer === e.pointerId) finish(true) })
  layer.addEventListener('lostpointercapture', () => finish(false))
  document.addEventListener('pointercancel', () => finish(false))
  window.addEventListener('blur', () => finish(false))
  return {
    get active() { return !!drag || !!area },
    cancel() { finish(false) },
    consumeClick() { const consumed = suppressClick; suppressClick = false; return consumed }
  }
}
