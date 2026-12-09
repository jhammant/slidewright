import { useEffect, useRef } from 'react'
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, rectSortingStrategy, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { SlideInfo } from '@slidewright/core'
import { choose, useEditor } from '../store'
import { RouteControls } from './Routes'
import { routesAvailable } from '../../shared/routes'
import { reorder } from '../commands'
import { LiveThumb } from '../features/thumbs/LiveThumb'
import { endGlance, pointerLeaves, pointerRests, scrub, setDragging, stepAt, useGlance } from '../features/thumbs/store'

function Thumbnail({ slide }: { slide: SlideInfo }) {
  const { id, index, title, hidden, stepCount } = slide
  const session = useEditor(s => s.deck!.id)
  const version = useEditor(s => s.deck!.thumbs[id])
  const aspect = useEditor(s => s.deck!.manifest.size!)
  const omitted = useEditor(s => slide.excludedRoutes?.includes(s.route))
  const selected = useEditor(s => s.selected.includes(id))
  const active = useEditor(s => s.active === id)
  const live = useGlance(s => s.id === id)
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!active) return
    button.current?.scrollIntoView?.({ block: 'nearest' })
    if (document.activeElement?.closest('.slide-list')) button.current?.focus({ preventScroll: true })
  }, [active])
  return <button ref={node => { setNodeRef(node); button.current = node }} {...listeners} type="button"
    className={'slide-tile' + ((hidden || omitted) ? ' hidden-slide' : '') + (isDragging ? ' dragging' : '')}
    data-slide-id={id} aria-pressed={selected} aria-label={'Slide ' + (index + 1) + ', ' + title + (hidden ? ', hidden' : omitted ? ', left out' : '')}
    tabIndex={active ? 0 : -1}
    style={{ transform: CSS.Transform.toString(transform), transition }}
    onPointerEnter={e => { if (e.pointerType === 'mouse' && !e.buttons) pointerRests(id) }}
    onPointerLeave={() => pointerLeaves(id)}
    onPointerMove={e => {
      if (!live || !stepCount || e.buttons) return
      const box = e.currentTarget.querySelector('.thumb')!.getBoundingClientRect()
      scrub(id, stepAt((e.clientX - box.left) / box.width, stepCount))
    }}
    onClick={e => choose(id, e.shiftKey, e.metaKey || e.ctrlKey)}
    onDoubleClick={() => { choose(id); useEditor.setState({ sorter: false }) }}
    onContextMenu={e => {
      e.preventDefault()
      if (!selected) choose(id)
      useEditor.setState({ element: null, context: { x: e.clientX, y: e.clientY, stage: false } })
    }}
    onKeyDown={e => {
      if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        useEditor.setState({ element: null, context: { x: rect.left + 10, y: rect.top + 10, stage: false } })
      }
      if (e.key === 'Enter' && useEditor.getState().sorter) { e.preventDefault(); useEditor.setState({ sorter: false }) }
    }}>
    <span className="thumb" style={{ aspectRatio: aspect.width + '/' + aspect.height }}>
      {version ? <img src={'deck://' + session + '/__thumb/' + encodeURIComponent(id) + '?v=' + version} alt="" draggable="false" />
        : <span>{title}</span>}
      {live && <LiveThumb session={session} id={id} steps={stepCount} version={version} />}
    </span>
    <span className="caption"><span className="number">{index + 1}</span><span>{title}</span>{hidden ? <small>Hidden</small> : omitted && <small>Left out</small>}</span>
  </button>
}

export function Navigator() {
  const deck = useEditor(s => s.deck)!
  const sorter = useEditor(s => s.sorter)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  useEffect(() => endGlance, [deck.id, sorter])
  return <nav className={sorter ? 'sorter' : 'navigator'} aria-label={sorter ? 'Slide sorter' : 'Slide navigator'}>
    <header><h2>{sorter ? 'Slide sorter' : 'Slides'}</h2><span>{deck.slides.length}</span>
    </header>
    {routesAvailable(deck) && <RouteControls />}
    <div className="slide-list"><DndContext sensors={sensors} collisionDetection={closestCenter}
      onDragStart={() => setDragging(true)} onDragCancel={() => setDragging(false)}
      onDragEnd={({ active, over }) => {
        setDragging(false)
        if (!over || over.id === active.id) return
        const state = useEditor.getState()
        const ids = state.selected.includes(String(active.id)) ? state.selected : [String(active.id)]
        if (!state.selected.includes(String(active.id))) choose(String(active.id))
        const group = new Set(ids)
        const order = deck.patch.order
        const overIndex = order.indexOf(String(over.id))
        if (group.has(String(over.id))) return
        const at = order.slice(0, overIndex).filter(id => !group.has(id)).length
        reorder(ids, at + Number(order.indexOf(String(active.id)) < overIndex))
      }}>
      <SortableContext items={deck.patch.order} strategy={sorter ? rectSortingStrategy : verticalListSortingStrategy}>
        {deck.slides.map(slide => <Thumbnail key={slide.id} slide={slide} />)}
      </SortableContext>
    </DndContext></div>
  </nav>
}
