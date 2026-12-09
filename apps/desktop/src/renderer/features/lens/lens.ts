import type { DeckDoc, ElementInfo } from '@slidewright/core'
import type { Selection } from '../../../shared/agent-protocol'
import { selectionItems } from '../arrange/actions'

export const lensStarter = '<div data-lens><p>Write what the lens reveals here.</p></div>'

/** The slide's lens layer: its first direct child marked data-lens. */
export function lensLayer(doc: DeckDoc, slide: string) {
  return doc.elements(slide).find(el => Object.hasOwn(el.attrs, 'data-lens'))
}

/** A new layer goes before the speaker notes, which stay the slide's last child. */
export function lensIndex(doc: DeckDoc, slide: string) {
  const used = new Set(doc.elements(slide).map(el => el.ref.path![0]))
  let index = 0
  while (used.has(index)) index++
  return index
}

/** The selection is the lens layer or lies wholly inside it. */
export function editingLens(layer: ElementInfo, element: Selection | null) {
  const root = layer.ref.path!
  return !!element && selectionItems(element).every(item => root.every((n, i) => item.ref.path?.[i] === n))
}

/** Keyed elements a lens layer can cover: anything on the slide outside the layer itself. */
export function lensTargets(doc: DeckDoc, layer: ElementInfo) {
  const targets: { k: string; label: string }[] = []
  const own = layer.ref.path!.join('.')
  function visit(el: ElementInfo) {
    if (el.ref.path!.join('.') === own) return
    if (el.k) targets.push({ k: el.k, label: el.k + ' · ' + el.tag })
    el.children.forEach(visit)
  }
  doc.elements(layer.ref.slide).forEach(visit)
  return targets
}
