import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Maximize2 } from 'lucide-react'
import { useEditor } from '../store'
import { percentAt, setCompareMode, useCompareMode, wipeKey, type CompareMode } from './compare-state'
import './compare.css'

/** One side of a comparison: a still picture, a live deck page, or a short note while neither is ready. */
export interface CompareSide {
  /** Shown on the picture, such as "Before", "After", a version's time or "Now". */
  label: string
  /** Accessible name of the picture or page. */
  name: string
  image?: string
  page?: string
  placeholder?: string
}

interface Props {
  /** Names the large view. */
  title: string
  /** Absent for a slide that is new (no before) or removed (no after). */
  before?: CompareSide
  after?: CompareSide
  /** The deck's design size. */
  size: { width: number; height: number }
  /** Live pages for the large view, sharp at any size. Without them the large view enlarges the same sides. */
  large?: { before?: string; after?: string }
  /** A word about a one-sided comparison, such as "New slide". */
  note?: string
  className?: string
}

function Media({ side }: { side: CompareSide }) {
  if (side.page) return <iframe key={side.page} title={side.name} src={side.page} sandbox="allow-scripts allow-same-origin" inert tabIndex={-1} />
  if (side.image) return <img alt={side.name} src={side.image} draggable={false} />
  return <span className="compare-placeholder">{side.placeholder}</span>
}

interface PictureProps {
  before?: CompareSide
  after?: CompareSide
  mode: CompareMode
  ratio: string
  position: number
  move(value: number): void
  open?(): void
}

function Picture({ before, after, mode, ratio, position, move, open }: PictureProps) {
  const slider = useRef<HTMLDivElement>(null)
  const only = before && after ? undefined : before ?? after
  if (only) return <div className="compare-picture" style={{ aspectRatio: ratio }} onDoubleClick={open}>
    <Media side={only} /><span className={'compare-label ' + (only === before ? 'start' : 'end')}>{only.label}</span>
  </div>
  if (!before || !after) return null
  if (mode === 'sideBySide') return <div className="compare-pair">{[before, after].map(side =>
    <figure key={side.label}><figcaption>{side.label}</figcaption>
      <div className="compare-picture" style={{ aspectRatio: ratio }} onDoubleClick={open}><Media side={side} /></div>
    </figure>)}</div>
  return <div className="compare-picture wipe" style={{ aspectRatio: ratio, '--wipe': position + '%' } as CSSProperties}
    onDoubleClick={open}
    onPointerDown={e => {
      if (e.button !== 0) return
      e.currentTarget.setPointerCapture?.(e.pointerId)
      move(percentAt(e.clientX, e.currentTarget.getBoundingClientRect()))
      slider.current?.focus({ preventScroll: true })
    }}
    onPointerMove={e => {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) move(percentAt(e.clientX, e.currentTarget.getBoundingClientRect()))
    }}>
    <div className="compare-layer"><Media side={after} /></div>
    <div className="compare-layer compare-before"><Media side={before} /></div>
    <span className="compare-label start">{before.label}</span>
    <span className="compare-label end">{after.label}</span>
    <div ref={slider} className="compare-divider" role="slider" tabIndex={0} aria-label="Before and after"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={position} aria-valuetext={position + '% ' + before.label + ', ' + (100 - position) + '% ' + after.label}
      onKeyDown={e => {
        const next = wipeKey(e.key, position)
        if (next === undefined) return
        e.preventDefault()
        e.stopPropagation()
        move(next)
      }} />
  </div>
}

function Bar({ both, note, open }: { both: boolean; note?: string; open?(): void }) {
  const mode = useCompareMode(s => s.mode)
  return <div className="compare-bar">
    {both && <div className="compare-switch" role="group" aria-label="Comparison view">
      <button type="button" aria-pressed={mode === 'wipe'} onClick={() => setCompareMode('wipe')}>Wipe</button>
      <button type="button" aria-pressed={mode === 'sideBySide'} onClick={() => setCompareMode('sideBySide')}>Side by side</button>
    </div>}
    {note && <small>{note}</small>}
    {open && <button type="button" className="compare-open" onClick={open}><Maximize2 size={12} aria-hidden />Open large</button>}
  </div>
}

function Large({ title, before, after, size, position, close }: Pick<Props, 'title' | 'before' | 'after' | 'size'> & { position: number; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const mode = useCompareMode(s => s.mode)
  const fit = useEditor(s => s.fitScale)
  const [at, move] = useState(position)
  useEffect(() => {
    const sheet = dialog.current!
    sheet.showModal?.()
    return () => sheet.close?.()
  }, [])
  // React passes a dialog's cancel to its React ancestors, such as the sheet this opened from: keep it here.
  return <dialog ref={dialog} className="compare-large" aria-label={'Before and after: ' + title}
    style={{ '--large-width': size.width * fit + 'px', '--slide-ratio': size.width / size.height } as CSSProperties}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); e.stopPropagation(); close() }}>
    <header><h2>{title}</h2><Bar both={!!before && !!after} /><button type="button" onClick={close}>Close</button></header>
    <Picture before={before} after={after} mode={mode} ratio={size.width + ' / ' + size.height} position={at} move={move} />
  </dialog>
}

/** A before and after of one slide: a wipe with a divider the user drags, or the two side by side. */
export function Compare({ title, before, after, size, large, note, className }: Props) {
  const mode = useCompareMode(s => s.mode)
  const [position, move] = useState(50)
  const [enlarged, setEnlarged] = useState(false)
  const open = () => setEnlarged(true)
  const enlarge = (side: CompareSide | undefined, page: string | undefined) => side && (page ? { ...side, image: undefined, page } : side)
  return <div className={'compare' + (className ? ' ' + className : '')}>
    <Bar both={!!before && !!after} note={note} open={open} />
    <Picture before={before} after={after} mode={mode} ratio={size.width + ' / ' + size.height} position={position} move={move} open={open} />
    {enlarged && <Large title={title} size={size} position={position} close={() => setEnlarged(false)}
      before={enlarge(before, large?.before)} after={enlarge(after, large?.after)} />}
  </div>
}
