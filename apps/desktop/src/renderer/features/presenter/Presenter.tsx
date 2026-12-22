import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConsoleState, LinkStatus, PresentationDeck, PresenterCommand, BlockState } from '../../../shared/presentation'
import { elapsed, nextOnRoute, routeNeighbour, timerColour } from '../../../shared/presentation-state'
import { notesText } from '../../components/Notes'
import { presenterKey } from './keyboard'
import { Minus, Plus } from 'lucide-react'
import { useNotesSize } from './preferences'
import { PhoneSheet } from './PhoneSheet'
import { RecordStatus } from './RecordStatus'
import { Preview } from './Preview'
import { slideLinks } from './links'
import { inkKey, type InkMode } from '../../../shared/ink'
import { InkRelay, type PreviewInk } from './ink'
import './presenter.css'

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
function stopwatch(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

export function Presenter() {
  const [deck, setDeck] = useState<PresentationDeck>()
  const [consoleState, setConsole] = useState<ConsoleState>()
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [now, setNow] = useState(Date.now)
  const [target, setTarget] = useState('')
  const [font, setFont] = useNotesSize()
  const [inkMode, setInkMode] = useState<InkMode>({ drawing: false, colour: 0 })
  const [inkEdit, setInkEdit] = useState<PreviewInk['edit']>()
  const [relay] = useState(() => new InkRelay())
  const [jump, setJump] = useState('')
  const [error, setError] = useState('')
  const [link, setLink] = useState<LinkStatus>()
  const [showPhone, setShowPhone] = useState(false)
  const [blockState, setBlockState] = useState<BlockState>()
  const selected = useRef<HTMLButtonElement>(null)
  const api = window.presenter
  const command = (action: PresenterCommand) => { void api.command(action).catch(e => setError(String(e))) }
  useEffect(() => {
    const off = [api.on('link', setLink), api.on('openLink', () => setShowPhone(true)), api.on('accent', color => document.documentElement.style.setProperty('--system-accent', color)), api.on('deck', value => { setDeck(value); setThumbs(value.thumbs); document.title = value.title + ' - Presenter' }),
      api.on('state', value => { setConsole(value); setNow(Date.now()) }), api.on('thumbs', setThumbs), api.on('blockState', setBlockState),
      api.on('ink', change => relay.receive(change)), api.on('inkMode', setInkMode)]
    void api.connect().catch(e => setError(String(e)))
    // A disconnect and reconnect can leave the same LAN address between main's polls.
    const revoke = () => command({ type: 'link', action: 'stop' })
    window.addEventListener('offline', revoke)
    window.addEventListener('online', revoke)
    const interval = window.setInterval(() => setNow(Date.now()), 500)
    return () => {
      window.removeEventListener('offline', revoke)
      window.removeEventListener('online', revoke)
      off.forEach(fn => fn())
      clearInterval(interval)
    }
  }, [api])
  // Read through a ref: re-running the key effect when a jump lands would drop a half-typed slide number.
  const backTarget = useRef<string | undefined>(undefined)
  backTarget.current = consoleState?.play.backTarget
  const ink = useMemo<PreviewInk>(() => ({ relay, mode: inkMode, edit: inkEdit, send: command }), [relay, inkMode, inkEdit])
  const latestInk = useRef(ink)
  latestInk.current = ink
  function inkAction(action: ReturnType<typeof inkKey>) {
    const { mode } = latestInk.current
    if (action === 'toggle') command({ type: 'inkMode', drawing: !mode.drawing })
    else if (action === 'colour') command({ type: 'inkMode', colour: mode.colour ? 0 : 1 })
    else if (action) setInkEdit(edit => ({ action, n: (edit?.n ?? 0) + 1 }))
  }
  useEffect(() => {
    if (!deck || showPhone) return
    let digits = ''
    function key(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (e.target instanceof Element && e.target.matches('input[type=number],select')) {
        if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLElement).blur()
        return
      }
      if (e.key === 'Backspace' && !digits && backTarget.current) {
        e.preventDefault(); command({ type: 'back' }); return
      }
      const drawingKey = !digits && !e.repeat && inkKey(e.key, e.shiftKey)
      if (drawingKey) { e.preventDefault(); inkAction(drawingKey); return }
      const result = presenterKey(e.key, digits, deck!.slides)
      digits = result.digits
      setJump(digits)
      if (result.handled) e.preventDefault()
      if (result.command) command(result.command)
    }
    const reset = () => { digits = ''; setJump('') }
    window.addEventListener('keydown', key)
    window.addEventListener('blur', reset)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('blur', reset) }
  }, [deck, showPhone])
  const play = consoleState?.play
  // The keys while drawing; the toolbar may shorten them, so they are also the tooltip.
  const drawingKeys = 'D stops · X ' + (inkMode.colour ? 'accent colour' : 'contrast colour') + ' · Z undo · Shift+Z clear slide'
  useEffect(() => { selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [play?.slideId])
  const slide = play && (deck?.catalogue ?? deck?.slides)?.find(s => s.id === play.slideId)
  const routeMinutes = deck?.routes?.find(r => r.id === deck.route)?.targetMinutes
  useEffect(() => setTarget(routeMinutes ? String(routeMinutes) : ''), [deck?.route, routeMinutes])
  const links = useMemo(() => play && slideLinks(deck?.source.html[play.slideId]), [deck?.source, play?.slideId])
  const notes = useMemo(() => slide && (deck?.notesFormat === 'text' ? slide.notes : notesText(slide.notes)), [slide?.notes, deck?.notesFormat])
  if (!deck || !play || !consoleState) return <main className="presenter">{error || 'Opening presentation…'}</main>
  const next = nextOnRoute(deck, play)
  const filmstrip = deck.catalogue?.filter(s => deck.route || !s.hidden || s.id === play.slideId) ?? deck.slides
  const origin = deck.catalogue?.find(s => s.id === play.backTarget)
  const ms = elapsed(play, now)
  const firstDot = Math.max(0, Math.min(play.step - 5, play.steps - 10))
  return <main className="presenter">
    <header className="pr-header"><div className="pr-title"><h1>{deck.title}</h1>
      <span>{consoleState.rehearsal ? 'Rehearsal' : 'Presenter'}</span></div>
      <RecordStatus status={consoleState.recording} now={now} command={command} />
      {!!deck.routes?.length && <select aria-label="Presentation route" value={deck.route || ''} onChange={e => command({ type: 'route', id: e.target.value })}>
        <option value="">All slides</option>{deck.routes.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}</select>}
      <button onClick={() => command({ type: 'link', action: 'open' })}>Phone Remote…</button>
      <label className="pr-protection"><span><input type="checkbox" checked={consoleState.protected} disabled={!consoleState.supportsProtection}
        onChange={e => command({ type: 'protect', enabled: e.target.checked })} /> Hidden from screen sharing</span>
        <small>{consoleState.supportsProtection ? 'Asks the system to exclude this window from capture.' : 'Window capture protection is unavailable on this system.'}</small></label>
      <div className="pr-clock"><small>Local time</small><time>{clock.format(now)}</time></div></header>
    <section className="pr-previews">
      <div className="pr-card"><h2>Current <span aria-live="polite">{play.index < 0 ? 'Off route · ' + deck.slides.length + ' slides' : (play.index + 1) + ' of ' + deck.slides.length}</span>
        {play.blank && <strong>Stage blank</strong>}</h2>
        {slide ? <Preview title="Current slide" deck={deck} position={play} mark={command} ink={ink}
          blank={consoleState.rehearsal && play.blank} live blockState={blockState} publish={command} lens={command} /> : <div className="pr-empty">No visible slides</div>}</div>
      <div className="pr-card"><h2>Next <span>{next && (next.slideId === play.slideId ? 'Step ' + next.step : (deck.catalogue ?? deck.slides).find(s => s.id === next.slideId)?.title)}</span></h2>
        {next ? <Preview title="Next click" deck={deck} position={next} /> : <div className="pr-empty">End of deck</div>}</div>
    </section>
    <section className="pr-details">
      <div className="pr-notes"><div className="pr-row"><h2>Speaker notes</h2>
        {play.steps > 0 && <span className="pr-steps" aria-label={'Step ' + play.step + ' of ' + play.steps}>
          {Array.from({ length: Math.min(play.steps + 1, 11) }, (_, i) => <i key={firstDot + i} data-on={firstDot + i <= play.step} />)}
          Step {play.step} of {play.steps}</span>}
        <div className="pr-note-size"><button className="icon-button" aria-label="Decrease notes size" disabled={font <= 16} onClick={() => setFont(font - 2)}><Minus /></button>
        <button className="icon-button" aria-label="Increase notes size" disabled={font >= 44} onClick={() => setFont(font + 2)}><Plus /></button></div></div>
        <div className="pr-note-text" key={slide?.id} tabIndex={0} style={{ fontSize: font }}>{notes || 'No speaker notes'}</div>
        {!!links?.length && <div className="pr-links" role="group" aria-label="Links on this slide">{links.map((l, i) =>
          <button key={i} onClick={() => command(l.command)}>{l.label}</button>)}</div>}</div>
      <div className="pr-time"><div className="pr-row"><h2>Elapsed</h2>
        <label>Target <input type="number" min="1" aria-label="Target minutes" value={target} placeholder="—"
          onChange={e => setTarget(e.target.value)} /> min</label></div>
        <time data-colour={timerColour(ms, Number(target))}>{stopwatch(ms)}</time>
        <div><button disabled={play.startedAt === null} onClick={() => command({ type: 'pause' })}>{play.pausedAt === null ? 'Pause' : 'Resume'}</button>
          <button disabled={play.startedAt === null} onClick={() => command({ type: 'reset' })}>Reset</button></div></div>
    </section>
    <div className="pr-controls">
      {origin && <button onClick={() => command({ type: 'back' })}>Back to {origin.title}</button>}
      <button onClick={() => command({ type: 'prev' })} disabled={!routeNeighbour(deck, play, -1) && play.step === 0}>Previous</button>
      <button className="primary" onClick={() => command({ type: 'next' })} disabled={!next}>Next</button>
      <button aria-pressed={play.blank} onClick={() => command({ type: 'blank' })}>{play.blank ? 'Unblank' : 'Blank'}</button>
      <button aria-pressed={inkMode.drawing} aria-keyshortcuts="D" onClick={() => inkAction('toggle')}>Draw</button>
      <button aria-keyshortcuts="Shift+Z" onClick={() => inkAction('clearSlide')}>Clear ink</button>
      {inkMode.drawing && <output className="pr-drawing" title={drawingKeys}><strong>Drawing</strong> {drawingKeys}</output>}
      {consoleState.travel && !consoleState.rehearsal && <>
        <button aria-pressed={!!consoleState.map} title="Show the whole talk on the Stage (M)" onClick={() => command({ type: 'map' })}>Map</button>
        <label className="pr-travel"><input type="checkbox" checked={consoleState.travel === 'fly'}
          onChange={e => command({ type: 'travel', value: e.target.checked ? 'fly' : 'cut' })} /> Fly across the map</label></>}
      {!consoleState.rehearsal && <select aria-label="Full screen on display" value="" onChange={e => { command({ type: 'fullscreen', display: Number(e.target.value) }); e.target.blur() }}>
        <option value="" disabled>Full screen on…</option>
        {consoleState.displays.map(d => <option key={d.id} value={d.id}>Full screen on {d.name}</option>)}</select>}
      {jump && <output>Jump to {jump}</output>}{error && <span role="alert">{error}</span>}
      <button className="pr-end" onClick={() => command({ type: 'end' })}>End</button>
    </div>
    <nav className="pr-strip" aria-label="Slide strip">{filmstrip.map(s => {
      const index = deck.slides.findIndex(slide => slide.id === s.id)
      const label = index < 0 ? 'Off route' : 'Slide ' + (index + 1)
      return <button key={s.id} style={index < 0 ? { opacity: .55 } : undefined}
        aria-label={label + ', ' + s.title} aria-current={s.id === play.slideId ? 'step' : undefined}
        ref={s.id === play.slideId ? selected : undefined} onClick={() => command({ type: 'goto', id: s.id })}>
        <span>{thumbs[s.id] && <img alt="" src={'deck://' + deck.id + '/__thumb/' + s.id + '?v=' + thumbs[s.id]} />}</span>
        <small>{index < 0 ? 'Off route' : index + 1} · {s.title}</small></button>
    })}</nav>
    {showPhone && link && <PhoneSheet status={link} close={() => setShowPhone(false)} />}
  </main>
}
