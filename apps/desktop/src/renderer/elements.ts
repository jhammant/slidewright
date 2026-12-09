import { DeckDoc, type ElementRef, type ElementInfo, type Op } from '@slidewright/core'
import { insertionPoint, keyed, styleOps } from '../shared/element-ops'
import { canOrder } from '../shared/arrange-operations'
import { changeSelection, selectionItems } from './features/arrange/actions'
import { sendToAgent } from './agent'
import { useEditor } from './store'

let cached: { source: string; doc: DeckDoc } | undefined
export function activeDoc() {
  const { active, html } = useEditor.getState()
  const source = active && html[active]
  if (!source) return
  if (cached?.source !== source) cached = { source, doc: DeckDoc.parse(source) }
  return cached.doc
}

export function selectRef(ref: ElementRef | null) {
  if (!ref || ref.slide === useEditor.getState().active) sendToAgent({ type: 'select', ref })
}

export async function style(ref: ElementRef, props: Record<string, string | null>, label: string) {
  const doc = activeDoc(), items = selectionItems()
  const selected = items.some(s => s.ref.slide === ref.slide &&
    (ref.k ? s.ref.k === ref.k : s.ref.path?.join('.') === ref.path?.join('.')))
  const targets = selected ? items : [{ ref, inlineBox: false }]
  const ops = targets.flatMap(s => {
    const el = doc?.element(s.ref)
    if (!el) throw new Error('The selected element has changed')
    return styleOps(el, props, s.inlineBox)
  })
  return window.slidewright.apply(ops, label)
}

export function stepOps(el: ElementInfo, step: number | null, end = el.stepEnd, fx = el.fx): Op[] {
  const stepEnd = step && end && end <= step && el.step ? step + end - el.step : end
  return keyed({ type: 'setStep', ref: el.ref, step, stepEnd: step && stepEnd && stepEnd > step ? stepEnd : null,
    fx: step ? fx : null })
}

export function stepGroups(elements: ElementInfo[], count: number) {
  const groups: ElementInfo[][] = Array.from({ length: count + 1 }, () => [])
  function visit(el: ElementInfo, inherited: number) {
    const step = Math.max(el.step ?? 0, inherited)
    groups[step]?.push(el)
    el.children.forEach(child => visit(child, step))
  }
  elements.forEach(el => visit(el, 0))
  return groups
}

export function reorderStepOps(slide: string, elements: ElementInfo[], order: number[]): Op[] {
  const after = new Map(order.map((old, index) => [old, index + 1]))
  const crossings = stepGroups(elements, order.length).flat().filter(el =>
    el.step && el.stepEnd && after.get(el.stepEnd)! <= after.get(el.step)!)
  // Hold these cues at the last click so core can permute every step, including a hide-only last click.
  // Restore their original duration at the new start. Only the final document is published.
  const ops = crossings.flatMap(el => keyed({ type: 'setStep', ref: el.ref, step: order.length, fx: el.fx }))
  ops.push({ type: 'reorderSteps', slide, order })
  for (const el of crossings) {
    const step = after.get(el.step!)!
    ops.push({ type: 'setStep', ref: el.ref, step, stepEnd: step + el.stepEnd! - el.step!, fx: el.fx })
  }
  return ops
}

export function onePerItem(el: ElementInfo, count: number): Op[] {
  return el.children.flatMap((child, i) => stepOps(child, count + i + 1))
}

export const elementActions = ['Duplicate', 'Delete', 'Bring forward', 'Send backward', 'Appear on a new step',
  'Remove from steps', 'Reset position and size'] as const
export type ElementAction = typeof elementActions[number]

export function canArrange(forward: boolean) {
  return canOrder(useEditor.getState().layerTree?.layers ?? [], selectionItems().map(s => s.ref), forward)
}

export function protectedPosition(el: ElementInfo) {
  const caps = useEditor.getState().deck?.dialect
  return caps?.move === 'left-top' && (caps.positioned.includes(el.ref.slide + '/' + el.ref.path!.join('.')) ||
    !!el.k && caps.positioned.includes(el.ref.slide + '/' + el.k))
}

export async function elementAction(action: ElementAction) {
  const selection = useEditor.getState().element
  const doc = activeDoc()
  const el = selection && doc?.element(selection.ref)
  if (!el || !doc) return
  const ref = el.ref
  let ops: Op[]
  switch (action) {
    case 'Duplicate': case 'Delete': return changeSelection(action, action + ' · ' + (el.k ?? el.tag))
    case 'Bring forward': case 'Send backward': return changeSelection(action === 'Bring forward' ? 'forward' : 'backward', action)
    case 'Appear on a new step': ops = stepOps(el, doc.slide(ref.slide)!.stepCount + 1); break
    case 'Remove from steps': ops = stepOps(el, null); break
    case 'Reset position and size':
      if (selectionItems().some(item => { const source = doc.element(item.ref); return source && protectedPosition(source) })) return
      return style(ref, useEditor.getState().deck?.dialect?.move === 'left-top' ? { left: null, top: null, width: null, height: null } : { translate: null, width: null, height: null }, action)
  }
  await window.slidewright.apply(ops, action + ' · ' + (el.k ?? el.tag))
}

export async function insertText() {
  const slide = useEditor.getState().active
  const doc = activeDoc()
  if (!slide || !doc) return
  const { parent, index } = insertionPoint(slide, doc.elements(slide))
  const ref = { slide, path: [...parent.path!, index] }
  await window.slidewright.apply([{ type: 'insertElement', parent, index, html: '<p>Text box</p>' },
    { type: 'ensureKey', ref }], 'Insert text box')
  sendToAgent({ type: 'beginTextEdit', ref })
}

export async function imageAction(target: ElementRef | null, file?: File) {
  const { deck, active } = useEditor.getState()
  if (!deck || !active) return
  const data = file && { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
  const ref = await window.slidewright.image(deck.id, active, target, data)
  if (ref && useEditor.getState().deck?.id === deck.id && useEditor.getState().active === active) selectRef(ref)
}
