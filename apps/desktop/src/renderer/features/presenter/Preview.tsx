import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import type { BlockState, Mark, PageCommand, Position, PresentationDeck } from '../../../shared/presentation'

interface Props {
  title: string
  deck: PresentationDeck
  position: Position
  blank?: boolean
  pen?: boolean
  mark?: (message: Mark) => void
  clearCount?: number
  /** Run interactive blocks here and relay what the presenter does with them. */
  live?: boolean
  blockState?: BlockState
  publish?: (message: BlockState) => void
}

type Rect = { x: number; y: number; width: number; height: number }
/** Cut holes in the pointing layer over each block so the presenter can operate it; the pen covers everything. */
function holes(rects: Rect[]) {
  const pct = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 100 + '%'
  const points = ['0 0', '100% 0', '100% 100%', '0 100%', '0 0']
  for (const r of rects) {
    const [left, top, right, bottom] = [pct(r.x), pct(r.y), pct(r.x + r.width), pct(r.y + r.height)]
    points.push(left + ' ' + top, right + ' ' + top, right + ' ' + bottom, left + ' ' + bottom, left + ' ' + top, '0 0')
  }
  return 'polygon(evenodd, ' + points.join(', ') + ')'
}

export function Preview({ title, deck, position, blank = false, pen, mark, clearCount, live, blockState, publish }: Props) {
  const [rects, setRects] = useState<Rect[]>([])
  const frame = useRef<HTMLIFrameElement>(null)
  const drag = useRef<{ id: number; tool: 'pen' | 'pointer'; slide: string } | null>(null)
  const origin = 'deck://' + deck.id
  const url = origin + '/__page?mode=present&control=preview&r=' + deck.reload + (deck.route ? '&route=' + encodeURIComponent(deck.route) : '') + (live ? '&blocks=live' : '')
  function post(message: PageCommand) { frame.current?.contentWindow?.postMessage(message, origin) }
  function sync() { post({ type: 'sync', route: deck.route, source: deck.source, revision: deck.revision, position, blank }) }
  useLayoutEffect(() => {
    const ready = (event: MessageEvent) => {
      if (event.origin === origin && event.source === frame.current?.contentWindow && event.data?.type === 'ready') sync()
    }
    window.addEventListener('message', ready)
    sync()
    return () => window.removeEventListener('message', ready)
  }, [deck, position, blank])
  useLayoutEffect(() => { post({ type: 'goto', id: position.slideId, step: position.step }) }, [position.slideId, position.step])
  useLayoutEffect(() => { post({ type: 'blank', enabled: blank }) }, [blank])
  useLayoutEffect(() => { post({ type: 'clear' }) }, [clearCount])
  useLayoutEffect(() => { if (blockState) post(blockState) }, [blockState])
  useEffect(() => {
    if (!live) return
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return
      if (event.data?.type === 'blocks' && Array.isArray(event.data.rects)) setRects(event.data.rects)
      if (event.data?.type === 'blockState') publish?.(event.data)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [live, origin, publish])
  function point(event: PointerEvent<HTMLDivElement>, phase: 'down' | 'move' | 'up') {
    if (!mark) return
    if (phase === 'down') {
      if (drag.current || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, tool: pen ? 'pen' : 'pointer', slide: position.slideId }
    }
    const gesture = drag.current
    if (!gesture || gesture.id !== event.pointerId) return
    if (gesture.slide !== position.slideId) { drag.current = null; return }
    const rect = event.currentTarget.getBoundingClientRect()
    const coord = (n: number) => Math.min(1, Math.max(0, n))
    const message: Mark = { type: 'mark', tool: gesture.tool, phase,
      x: coord((event.clientX - rect.left) / rect.width), y: coord((event.clientY - rect.top) / rect.height) }
    post(message)
    mark(message)
    if (phase === 'up') drag.current = null
  }
  return <div className="pr-viewport"><div className={'pr-slide' + (live ? ' live' : '')} style={{ aspectRatio: deck.size.width / deck.size.height,
    width: 'min(100cqw, ' + (100 * deck.size.width / deck.size.height) + 'cqh)' }}>
    <iframe ref={frame} title={title} tabIndex={-1} sandbox="allow-scripts allow-same-origin" src={url} onLoad={sync} />
    {mark && <div className={'pr-gesture' + (pen ? ' pen' : '')} aria-label="Point or draw on the current slide"
      style={live && !pen && rects.length ? { clipPath: holes(rects) } : undefined}
      onPointerDown={e => point(e, 'down')} onPointerMove={e => point(e, 'move')}
      onPointerUp={e => point(e, 'up')} onLostPointerCapture={e => point(e, 'up')} onPointerCancel={e => point(e, 'up')} />}
  </div></div>
}
