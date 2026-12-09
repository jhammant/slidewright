import type { ElementInfo, ElementRef, Op } from '@slidewright/core'
import type { GeometryCommit } from './agent-protocol'

export function keyed(op: Op & { ref: ElementRef }): Op[] {
  return op.ref.k ? [op] : [{ type: 'ensureKey', ref: op.ref }, op]
}

export function nextSibling(ref: ElementRef): ElementRef {
  const path = ref.path!
  return { slide: ref.slide, path: [...path.slice(0, -1), path.at(-1)! + 1] }
}

const inlineDisplay = 'data-sw-original-display'
const geometry = ['translate', 'left', 'top', 'width', 'height']

export function styleOps(el: ElementInfo, props: Record<string, string | null>, inlineBox = false): Op[] {
  const { ref } = el
  const ops: Op[] = ref.k ? [] : [{ type: 'ensureKey', ref }]
  if (geometry.some(p => Object.hasOwn(props, p))) {
    const keepBox = geometry.some(p => Object.hasOwn(props, p) ? props[p] !== null : !!el.style[p])
    if (keepBox && inlineBox && !Object.hasOwn(el.attrs, inlineDisplay)) {
      ops.push({ type: 'setAttr', ref, name: inlineDisplay, value: el.style.display ?? '' })
      props = { ...props, display: 'inline-block' }
    } else if (!keepBox && Object.hasOwn(el.attrs, inlineDisplay)) {
      ops.push({ type: 'setAttr', ref, name: inlineDisplay, value: null })
      if (el.style.display === 'inline-block') props = { ...props, display: el.attrs[inlineDisplay] || null }
    }
  }
  ops.push({ type: 'setStyle', ref, props })
  return ops
}

export function geometryOps(msg: GeometryCommit, el: ElementInfo, mode: 'translate' | 'left-top' = 'translate') {
  const { ref } = msg
  let target = ref
  const ops: Op[] = []
  const props: Record<string, string> = {}
  const move = msg.type === 'moveCommit'
  const duplicate = move && msg.duplicate
  if (duplicate) {
    ops.push({ type: 'duplicateElement', ref })
    target = nextSibling(ref)
  }
  const offset = move ? msg : msg.offset
  if (offset) {
    if (![offset.x, offset.y].every(Number.isFinite)) throw new Error('Invalid position')
    // Absolutely placed decks are hand-written in whole pixels; keep them that way.
    if (mode === 'left-top') { props.left = Math.round(offset.x) + 'px'; props.top = Math.round(offset.y) + 'px' }
    else props.translate = Math.round(offset.x * 100) / 100 + 'px ' + Math.round(offset.y * 100) / 100 + 'px'
  }
  if (!move) {
    if (![msg.width, msg.height].every(n => Number.isFinite(n) && n > 0)) throw new Error('Invalid size')
    props.width = msg.width + 'px'
    props.height = msg.height + 'px'
  }
  ops.push(...styleOps({ ...el, ref: target }, props, msg.inlineBox))
  return { ops, target, label: (duplicate ? 'Duplicate and move ' : move ? 'Move ' : 'Resize ') + (el.k ?? el.tag) }
}

export function insertionPoint(slide: string, elements: ElementInfo[]) {
  const container = elements.find(el => ['main', 'div', 'section', 'article', 'aside'].includes(el.tag) &&
    (el.tag === 'main' || el.attrs.role === 'main' || el.k === 'content' ||
      el.attrs.class?.split(/\s+/).some(c => c === 'content' || c === 'main-content')))
  const children = container?.children ?? elements
  const index = (children.at(-1)?.ref.path?.at(-1) ?? -1) + 1
  return { parent: container?.ref ?? { slide, path: [] }, index }
}
