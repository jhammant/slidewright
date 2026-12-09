import type { ElementInfo } from '@slidewright/core'
import { activeDoc, selectRef } from '../../elements'
import { insertionPoint } from '../../../shared/element-ops'
import { useEditor } from '../../store'

/** The first free key of the form camera, camera-2, camera-3… on the slide. */
export function cameraKey(elements: ElementInfo[]) {
  const keys = new Set<string>()
  const visit = (list: ElementInfo[]) => list.forEach(el => { if (el.k) keys.add(el.k); visit(el.children) })
  visit(elements)
  let n = 1
  while (keys.has(n === 1 ? 'camera' : 'camera-' + n)) n++
  return n === 1 ? 'camera' : 'camera-' + n
}

/** A square camera element in the lower-right corner, a fifth of the slide wide. */
export function cameraMarkup(size: { width: number; height: number }, key: string) {
  const side = Math.round(size.width / 5)
  const margin = Math.round(size.width / 30)
  return '<div data-camera data-k="' + key + '" style="position: absolute; right: ' + margin + 'px; bottom: ' + margin +
    'px; width: ' + side + 'px; height: ' + side + 'px"></div>'
}

export async function insertCamera() {
  const { deck, active } = useEditor.getState()
  const doc = activeDoc()
  if (!deck || !active || !doc) return
  const elements = doc.elements(active)
  const { parent, index } = insertionPoint(active, elements)
  const k = cameraKey(elements)
  await window.slidewright.apply({ type: 'insertElement', parent, index, html: cameraMarkup(deck.manifest.size ?? { width: 1920, height: 1080 }, k) }, 'Insert camera')
  if (useEditor.getState().active === active) selectRef({ slide: active, k })
}
