import { useEditor } from '../../store'
import { activeDoc, selectRef } from '../../elements'
import { editingLens, lensLayer } from './lens'
import './lens.css'

/** On a slide with a lens layer: a chip that selects it, or ends editing it. */
export function LensChip() {
  const active = useEditor(s => s.active)
  const element = useEditor(s => s.element)
  useEditor(s => s.active && s.html[s.active])
  const native = useEditor(s => s.deck?.dialect?.id === 'slidewright')
  const doc = activeDoc()
  const layer = native && active && doc ? lensLayer(doc, active) : undefined
  if (!layer) return null
  return <div className="lens-chip">{editingLens(layer, element)
    ? <><span>Editing the lens layer</span><button onClick={() => selectRef(null)}>Done</button></>
    : <button onClick={() => selectRef(layer.ref)}>Has a lens layer</button>}</div>
}
