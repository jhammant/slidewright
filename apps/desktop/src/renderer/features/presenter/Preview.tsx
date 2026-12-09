import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import type { BlockState, Lens, Mark, PageCommand, Position, PresentationDeck } from '../../../shared/presentation'
import { validInkChange } from '../../../shared/ink'
import type { PreviewInk } from './ink'

interface Props {
  title: string
  deck: PresentationDeck
  position: Position
  blank?: boolean
  mark?: (message: Mark) => void
  /** Show the talk's ink here and draw it with the pointer while drawing is on. */
  ink?: PreviewInk
  /** Run interactive blocks here and relay what the presenter does with them. */
  live?: boolean
  blockState?: BlockState
  publish?: (message: BlockState) => void
  /** Move the Stage's lens layer with the pointer over this preview. */
  lens?: (message: Lens) => void
}

/** At most one lens update per this many milliseconds crosses to the Stage. */
const lensInterval = 40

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

export function Preview({ title, deck, position, blank = false, mark, ink, live, blockState, publish, lens }: Props) {
  const [rects, setRects] = useState<Rect[]>([])
  const frame = useRef<HTMLIFrameElement>(null)
  const drag = useRef<{ id: number; pen: boolean; slide: string } | null>(null)
  const pen = !!ink?.mode.drawing
  const origin = 'deck://' + deck.id
  const url = origin + '/__page?mode=present&control=preview&r=' + deck.reload + (deck.route ? '&route=' + encodeURIComponent(deck.route) : '') + (live ? '&blocks=live' : '')
  function post(message: PageCommand) { frame.current?.contentWindow?.postMessage(message, origin) }
  function sync() { post({ type: 'sync', route: deck.route, source: deck.source, revision: deck.revision, position, blank }) }
  const latestInk = useRef(ink)
  latestInk.current = ink
  /** A page that has just loaded has no ink yet. */
  function replayInk() {
    const current = latestInk.current
    if (!current) return
    post({ type: 'inkMode', ...current.mode })
    for (const change of current.relay.replay()) post({ type: 'ink', change })
  }
  useLayoutEffect(() => {
    const ready = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow || event.data?.type !== 'ready') return
      sync()
      replayInk()
    }
    window.addEventListener('message', ready)
    sync()
    return () => window.removeEventListener('message', ready)
  }, [deck, position, blank])
  useLayoutEffect(() => { post({ type: 'goto', id: position.slideId, step: position.step }) }, [position.slideId, position.step])
  useLayoutEffect(() => { post({ type: 'blank', enabled: blank }) }, [blank])
  useLayoutEffect(() => { if (ink) post({ type: 'inkMode', ...ink.mode }) }, [ink?.mode])
  useLayoutEffect(() => { if (ink?.edit) post({ type: 'inkEdit', action: ink.edit.action }) }, [ink?.edit])
  useEffect(() => ink?.relay.listen(change => post({ type: 'ink', change })), [ink?.relay])
  useEffect(() => {
    if (!ink) return
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow || event.data?.type !== 'ink' || !validInkChange(event.data.change)) return
      ink.relay.record(event.data.change)
      ink.send(event.data)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [ink, origin])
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
  const aim = useRef<{ point: Lens['point']; timer?: number; sent: boolean }>({ point: null, sent: false })
  const lensed = !!lens && /\sdata-lens[\s=>]/.test(deck.source.html[position.slideId] ?? '')
  function sendLens() {
    const state = aim.current
    window.clearTimeout(state.timer)
    state.timer = undefined
    const message: Lens = { type: 'lens', point: state.point }
    state.sent = !!state.point
    post(message)
    lens?.(message)
  }
  function hover(event: PointerEvent<HTMLDivElement> | null) {
    if (!lensed || (event && pen)) return
    const rect = event?.currentTarget.getBoundingClientRect()
    const coord = (n: number) => Math.min(1, Math.max(0, n))
    aim.current.point = event && rect ? { x: coord((event.clientX - rect.left) / rect.width), y: coord((event.clientY - rect.top) / rect.height) } : null
    if (!event) sendLens()
    else if (aim.current.timer === undefined) aim.current.timer = window.setTimeout(sendLens, lensInterval)
  }
  // Leaving a lens slide, or picking up the pen, puts the Stage's lens away, so it does not reappear at an old position.
  useEffect(() => () => {
    if (aim.current.sent || aim.current.timer !== undefined) { aim.current.point = null; sendLens() }
  }, [position.slideId, lensed, pen])
  function point(event: PointerEvent<HTMLDivElement>, phase: 'down' | 'move' | 'up') {
    if (!mark) return
    if (phase === 'down') {
      if (drag.current || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, pen, slide: position.slideId }
    }
    const gesture = drag.current
    if (!gesture || gesture.id !== event.pointerId) return
    if (gesture.slide !== position.slideId) { drag.current = null; return }
    const rect = event.currentTarget.getBoundingClientRect()
    const coord = (n: number) => Math.min(1, Math.max(0, n))
    const x = coord((event.clientX - rect.left) / rect.width), y = coord((event.clientY - rect.top) / rect.height)
    if (gesture.pen) post({ type: 'inkPointer', phase, x, y })
    else {
      const message: Mark = { type: 'mark', tool: 'pointer', phase, x, y }
      post(message)
      mark(message)
    }
    if (phase === 'up') drag.current = null
  }
  return <div className="pr-viewport"><div className={'pr-slide' + (live ? ' live' : '')} style={{ aspectRatio: deck.size.width / deck.size.height,
    width: 'min(100cqw, ' + (100 * deck.size.width / deck.size.height) + 'cqh)' }}>
    <iframe ref={frame} title={title} tabIndex={-1} sandbox="allow-scripts allow-same-origin" src={url} onLoad={sync} />
    {mark && <div className={'pr-gesture' + (pen ? ' pen' : '')} aria-label="Point or draw on the current slide"
      style={live && !pen && rects.length ? { clipPath: holes(rects) } : undefined}
      onPointerDown={e => point(e, 'down')} onPointerMove={e => { hover(e); point(e, 'move') }} onPointerLeave={() => hover(null)}
      onPointerUp={e => point(e, 'up')} onLostPointerCapture={e => point(e, 'up')} onPointerCancel={e => point(e, 'up')} />}
  </div></div>
}
