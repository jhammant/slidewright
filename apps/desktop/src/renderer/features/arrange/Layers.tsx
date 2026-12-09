import { ChevronDown, ChevronRight, Eye, EyeOff, Lock, LockOpen } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ElementRef } from '@slidewright/core'
import type { Layer } from '../../../shared/agent-protocol'
import { keyed } from '../../../shared/element-ops'
import { sendToAgent } from '../../agent'
import { perform } from '../../commands'
import { useEditor } from '../../store'
import { activeDoc } from '../../elements'
import { selectionItems } from './actions'

export function Layers() {
  const tree = useEditor(s => s.layerTree), active = useEditor(s => s.active)
  const selected = selectionItems(useEditor(s => s.element))
  const [expanded, expand] = useState<string[]>([])
  const [rename, setRename] = useState<string | null>(null)
  const dragged = useRef<ElementRef | null>(null)
  useEffect(() => () => sendToAgent({ type: 'highlight', refs: [] }), [])
  if (!tree || tree.slide !== active) return null
  function attribute(row: Layer, name: string, value: string | null, label: string) {
    const ref = row.ref
    const op = { type: 'setAttr' as const, ref, name, value }
    return window.slidewright.apply(name === 'data-k' ? op : keyed(op), label)
  }
  function rows(layers: Layer[], depth: number): React.ReactNode {
    return layers.map(row => {
      const { ref, name } = row, path = ref.path!, id = path.join('.')
      const open = expanded.includes(id)
      const picked = selected.some(s => s.ref.path?.join('.') === id)
      const Expand = open ? ChevronDown : ChevronRight, Visible = row.hidden ? EyeOff : Eye, Locked = row.locked ? Lock : LockOpen
      const show = row.hidden ? 'Show' : 'Hide', lock = row.locked ? 'Unlock' : 'Lock'
      return <li key={id}><div className="layer-row" data-selected={picked} style={{ paddingLeft: depth * 10 }} draggable={rename !== id}
        onMouseEnter={() => sendToAgent({ type: 'highlight', refs: [ref] })}
        onMouseLeave={() => sendToAgent({ type: 'highlight', refs: [] })}
        onDragStart={e => { dragged.current = ref; e.dataTransfer.setData('text/plain', name); e.dataTransfer.effectAllowed = 'move' }}
        onDragEnd={() => { dragged.current = null }}
        onDragOver={e => { if (dragged.current?.path?.slice(0, -1).join('.') === path.slice(0, -1).join('.')) e.preventDefault() }}
        onDrop={e => {
          e.preventDefault()
          const from = dragged.current
          dragged.current = null
          if (!from || from.slide !== ref.slide || from.path?.slice(0, -1).join('.') !== path.slice(0, -1).join('.') || from.path?.join('.') === id) return
          perform(window.slidewright.apply(keyed({ type: 'moveElement', ref: from,
            parent: { slide: ref.slide, path: path.slice(0, -1) }, index: path.at(-1)! }), 'Reorder layer').then(() => {
            if (useEditor.getState().active === ref.slide) sendToAgent({ type: 'selectRefs',
              refs: [{ slide: ref.slide, path }], fromLayers: true })
          }))
        }}>
        {row.children.length > 0 ? <button aria-label={(open ? 'Collapse ' : 'Expand ') + name} aria-expanded={open}
          onClick={() => expand(open ? expanded.filter(x => x !== id) : [...expanded, id])}><Expand size={13} /></button> : <span className="layer-indent" />}
        {rename === id ? <input autoFocus aria-label="Layer name" defaultValue={ref.k ?? ''} onFocus={e => e.target.select()}
          onKeyDown={e => { if (e.key === 'Escape') { e.currentTarget.value = ref.k ?? ''; e.currentTarget.blur() }
            if (e.key === 'Enter') e.currentTarget.blur() }}
          onBlur={e => {
            setRename(null)
            const key = e.target.value.trim()
            if (!key || key === ref.k) return
            perform(attribute(row, 'data-k', key, 'Rename layer').then(() => {
              if (activeDoc()?.element({ slide: ref.slide, k: key })) sendToAgent({ type: 'selectRefs', refs: [{ ...ref, k: key }], fromLayers: true })
            }))
          }} /> : <button className="layer-name" aria-pressed={picked} title={name}
            onDoubleClick={() => setRename(id)} onKeyDown={e => { if (e.key === 'F2') setRename(id) }}
            onClick={e => sendToAgent({ type: 'selectRefs', refs: [ref], toggle: e.shiftKey, fromLayers: true })}>{name}</button>}
        <button aria-label={show + ' ' + name} title={show + ' in the editor and slide show'} onClick={() =>
          perform(attribute(row, 'hidden', row.hidden ? null : '', show + ' layer'))}><Visible size={14} /></button>
        <button aria-label={lock + ' ' + name} title={lock + ' on the slide'} onClick={() =>
          perform(attribute(row, 'data-locked', row.locked ? null : '', lock + ' layer'))}><Locked size={14} /></button>
      </div>{open && <ul>{rows(row.children, depth + 1)}</ul>}</li>
    })
  }
  return <section className="layers" aria-label="Layers"><h2>Layers</h2><ul>{rows(tree.layers, 0)}</ul></section>
}
