import type { ElementRef, Op } from '@slidewright/core'
import { arrange, type Alignment } from '../../../agent/geometry'
import type { GeometryCommit, Layer, Selection } from '../../../shared/agent-protocol'
import { keyed } from '../../../shared/element-ops'
import { sendToAgent } from '../../agent'
import { activeDoc } from '../../elements'
import { useEditor } from '../../store'
import { duplicateOps, orderOps, removeOps, type Order } from '../../../shared/arrange-operations'

export function selectionItems(element = useEditor.getState().element) {
  return element?.members ?? (element ? [element] : [])
}
export function selectRefs(refs: ElementRef[], fromLayers = false) {
  if (refs.some(ref => ref.slide !== useEditor.getState().active)) return
  sendToAgent({ type: 'selectRefs', refs, fromLayers })
}
export async function moveMany(moves: GeometryCommit[], label: string) {
  const doc = activeDoc()
  if (!doc || !moves.length) return
  const deck = useEditor.getState().deck!
  if (moves.some(m => m.type === 'moveCommit' && m.duplicate)) {
    const copy = duplicateOps(doc, moves.map(m => m.ref), moves, deck.dialect?.move)
    await window.slidewright.apply(copy.ops, 'Duplicate and move elements')
    if (deck.id === useEditor.getState().deck?.id) selectRefs(copy.refs)
  } else {
    await window.slidewright.geometry(deck.id, moves, label)
  }
}
export function align(kind: Alignment, label: string) {
  const items = selectionItems(), size = useEditor.getState().deck?.manifest.size
  if (!items.length || !size) return
  const shifts = arrange(items.map(s => s.rect), items[0]!.slideRect ?? { x: 0, y: 0, ...size }, kind)
  return moveMany(items.map((s, i) => ({ type: 'moveCommit', ref: s.ref, inlineBox: s.inlineBox,
    x: s.offset.x + shifts[i]!.x, y: s.offset.y + shifts[i]!.y })), label)
}
export function sharedValue(items: Selection[], read: (item: Selection) => string) {
  const value = read(items[0]!)
  return items.every(item => read(item) === value) ? value : 'Mixed'
}

export async function changeSelection(action: Order | 'group' | 'ungroup' | 'lock' | 'unlock' | 'Duplicate' | 'Delete' | 'Cut', label: string) {
  const doc = activeDoc(), refs = selectionItems().map(s => s.ref)
  if (!doc || !refs.length) return
  const deckId = useEditor.getState().deck?.id
  let after: ElementRef[] | undefined
  let ops: Op[]
  switch (action) {
    case 'forward': case 'backward': case 'front': case 'back': {
      const result = orderOps(doc, refs, action, useEditor.getState().layerTree?.layers ?? [])
      ops = result.ops
      after = result.refs
      break
    }
    case 'Duplicate': {
      const copy = duplicateOps(doc, refs)
      ops = copy.ops
      after = copy.refs
      break
    }
    case 'Delete': case 'Cut': ops = removeOps(doc, refs); after = []; break
    default: {
      const group = action === 'group' || action === 'ungroup'
      const value = action === 'group' ? crypto.randomUUID() : action === 'lock' ? '' : null
      let targets = refs
      if (action === 'ungroup') {
        const groups = new Set(refs.map(ref => doc.element(ref)?.attrs['data-group']).filter(id => id !== undefined))
        const matching: ElementRef[] = []
        function collect(rows: Layer[]) {
          for (const row of rows) {
            const id = doc!.element(row.ref)?.attrs['data-group']
            if (id !== undefined && groups.has(id)) matching.push(row.ref)
            collect(row.children)
          }
        }
        collect(useEditor.getState().layerTree?.layers ?? [])
        targets = matching
      }
      ops = targets.flatMap(ref => keyed({ type: 'setAttr', ref, name: group ? 'data-group' : 'data-locked', value }))
      if (action === 'lock') after = []
    }
  }
  if (!ops.length) return
  if (action === 'Delete' && deckId) await window.slidewright.applyDelete(deckId, ops, label)
  else await window.slidewright.apply(ops, label)
  if (after && deckId === useEditor.getState().deck?.id && refs[0]?.slide === useEditor.getState().active) selectRefs(after)
}
