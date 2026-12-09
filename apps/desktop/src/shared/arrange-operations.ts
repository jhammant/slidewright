import type { DeckDoc, ElementInfo, ElementRef, Op } from '@slidewright/core'
import type { GeometryCommit, Layer } from './agent-protocol'
import { geometryOps, keyed, nextSibling } from './element-ops'

/** Resolve positional refs against each intermediate splice, but publish one undo entry. */
class Batch {
  ops: Op[] = []
  constructor(public doc: DeckDoc) {}
  add(...ops: Op[]) {
    for (const op of ops) {
      this.doc = this.doc.apply(op).doc
      this.ops.push(op)
    }
  }
  stable(ref: ElementRef) {
    if (!ref.k) this.add({ type: 'ensureKey', ref })
    return this.doc.element(ref)!.ref
  }
}

function bySource(doc: DeckDoc, refs: ElementRef[]) {
  return refs.map(ref => {
    const el = doc.element(ref)
    if (!el) throw new Error('The selection has changed')
    return el
  }).sort((a, b) => a.range.start - b.range.start)
}
export function removeOps(doc: DeckDoc, refs: ElementRef[]): Op[] {
  return bySource(doc, refs).reverse().map(el => ({ type: 'removeElement', ref: el.ref }))
}

function separateGroups(batch: Batch, root: ElementInfo, groups: Map<string, string>) {
  const group = root.attrs['data-group']
  if (group !== undefined) {
    if (!groups.has(group)) groups.set(group, crypto.randomUUID())
    batch.add({ type: 'setAttr', ref: root.ref, name: 'data-group', value: groups.get(group)! })
  }
  root.children.forEach(child => separateGroups(batch, child, groups))
}

export function duplicateOps(doc: DeckDoc, refs: ElementRef[], moves: GeometryCommit[] = [], mode: 'translate' | 'left-top' = 'translate') {
  const batch = new Batch(doc), groups = new Map<string, string>()
  const copies = bySource(doc, refs).reverse().map(el => {
    batch.add(...keyed({ type: 'duplicateElement', ref: el.ref }))
    const copy = batch.stable(nextSibling(el.ref))
    separateGroups(batch, batch.doc.element(copy)!, groups)
    const move = moves.find(m => doc.element(m.ref)?.range.start === el.range.start)
    if (move?.type === 'moveCommit') batch.add(...geometryOps({ ...move, ref: copy, duplicate: false }, batch.doc.element(copy)!, mode).ops)
    return copy
  })
  return { ops: batch.ops, refs: copies.reverse().map(ref => batch.doc.element(ref)!.ref) }
}

export function pasteOps(fragments: string[], destination: DeckDoc, parent: ElementRef, index: number) {
  const batch = new Batch(destination), groups = new Map<string, string>()
  const pasted = fragments.map(fragment => {
    const html = batch.doc.prepareElementPaste(fragment, parent)
    batch.add({ type: 'insertElement', parent, index, html })
    const ref = batch.stable({ slide: parent.slide, path: [...parent.path!, index++] })
    separateGroups(batch, batch.doc.element(ref)!, groups)
    return ref
  })
  return { ops: batch.ops, refs: pasted }
}

export type Order = 'forward' | 'backward' | 'front' | 'back'
/** Work in DOM order within each parent, including when CSS paints the rows in a different order. */
function orderedRows(rows: Layer[]) {
  return [...rows].sort((a, b) => a.ref.path!.at(-1)! - b.ref.path!.at(-1)!)
}

export function canOrder(layers: Layer[], refs: ElementRef[], forward: boolean): boolean {
  const selected = new Set(refs.map(ref => ref.path?.join('.')))
  function visit(rows: Layer[]): boolean {
    const siblings = orderedRows(rows)
    return siblings.some((row, i) => {
      const next = siblings[i + (forward ? 1 : -1)]
      return (selected.has(row.ref.path!.join('.')) && !!next && !selected.has(next.ref.path!.join('.'))) || visit(row.children)
    })
  }
  return visit(layers)
}

export function orderOps(doc: DeckDoc, refs: ElementRef[], order: Order, layers: Layer[]) {
  const batch = new Batch(doc)
  const forward = order === 'forward' || order === 'front'
  if (!canOrder(layers, refs, forward)) return { ops: [], refs }
  const selected = refs.map(ref => batch.stable(ref))
  const byPath = new Map(selected.map(ref => [ref.path!.join('.'), ref]))
  // Visit children first, while their parent paths still match the layer snapshot.
  function visit(rows: Layer[]) {
    rows.forEach(row => visit(row.children))
    const siblings = orderedRows(rows)
    const picked = (row: Layer) => byPath.has(row.ref.path!.join('.'))
    const moving = siblings.filter(picked)
    if (!moving.length) return
    if (forward) moving.reverse()
    // Include holes for unlisted source nodes (such as notes) in core insertion indexes.
    const slots: (Layer | undefined)[] = []
    for (const row of siblings) slots[row.ref.path!.at(-1)!] = row
    for (const row of moving) {
      const at = siblings.indexOf(row), direction = forward ? 1 : -1
      const next = siblings[at + direction]
      if (!next || picked(next)) continue
      let to = at + direction
      if (order === 'front' || order === 'back') {
        to = forward ? siblings.length - 1 : 0
        while (picked(siblings[to]!)) to -= direction
      }
      const destination = slots.indexOf(siblings[to]!)
      const ref = byPath.get(row.ref.path!.join('.'))!
      batch.add({ type: 'moveElement', ref, parent: { slide: ref.slide, path: ref.path!.slice(0, -1) }, index: destination })
      slots.splice(slots.indexOf(row), 1)
      slots.splice(destination, 0, row)
      siblings.splice(at, 1)
      siblings.splice(to, 0, row)
    }
  }
  visit(layers)
  return { ops: batch.ops, refs: selected.map(ref => batch.doc.element(ref)!.ref) }
}
