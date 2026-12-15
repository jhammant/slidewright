import { useEffect, useRef, useState } from 'react'
import { History, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { versionReasons, type VersionInfo, type VersionSlide } from '../../../shared/history'
import type { DeckState } from '../../../shared/ipc'
import { useEditor } from '../../store'
import { Compare } from '../../components/Compare'
import './history.css'

function describe({ changed, added, removed }: VersionInfo['summary']) {
  const parts = []
  if (changed) parts.push(changed + (changed === 1 ? ' slide changed' : ' slides changed'))
  if (added) parts.push(added + ' added')
  if (removed) parts.push(removed + ' removed')
  return parts.join(', ') || 'No slide changes'
}
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' })
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

function SlidePair({ deck, version, time: then, slide }: { deck: DeckState; version: string; time: number; slide: VersionSlide }) {
  const page = (which: string, v: string | number) =>
    'deck://' + deck.id + '/__history/' + which + '/__page?mode=edit&steps=all&v=' + v + '#' + encodeURIComponent(slide.id)
  return <Compare title={slide.title} size={deck.manifest.size!} className="history-pair"
    note={slide.status === 'added' ? 'Not in this version' : slide.status === 'removed' ? 'Not in the deck now' : undefined}
    before={slide.status === 'added' ? undefined : { label: time.format(then), name: 'Then — ' + slide.title, page: page(version, version) }}
    after={slide.status === 'removed' ? undefined : { label: 'Now', name: 'Now — ' + slide.title, page: page('current', deck.revision) }} />
}

export function HistorySheet({ deck, mode }: { deck: DeckState; mode: 'save' | 'browse' }) {
  const api = window.slidewright
  const dialog = useRef<HTMLDialogElement>(null)
  const [versions, setVersions] = useState<VersionInfo[]>([])
  const [version, setVersion] = useState('')
  const [slides, setSlides] = useState<VersionSlide[]>([])
  const [slide, setSlide] = useState('')
  const [name, setName] = useState('')
  const [naming, setNaming] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState<string[]>([])
  const [refresh, setRefresh] = useState(0)
  const selected = versions.find(v => v.id === version)
  const active = slides.find(s => s.id === slide)
  const close = () => useEditor.setState({ historySheet: null })

  useEffect(() => {
    const sheet = dialog.current!
    sheet.showModal()
    return () => { sheet.close(); void api.historyClose(deck.id).catch(() => {}) }
  }, [api, deck.id])
  useEffect(() => {
    if (mode !== 'browse') return
    let disposed = false
    async function list() {
      try {
        const next = await api.historyList(deck.id)
        if (disposed) return
        setVersions(next)
        setVersion(prev => next.some(v => v.id === prev) ? prev : next[0]?.id ?? '')
      } catch (e) { if (!disposed) setError(String(e)) }
    }
    void list()
    const timer = setInterval(() => void list(), 5000)
    return () => { disposed = true; clearInterval(timer) }
  }, [api, deck.id, mode, refresh])
  const description = selected && describe(selected.summary)
  useEffect(() => {
    let disposed = false
    setSlides([])
    setSlide('')
    if (version) void api.historySlides(deck.id, version).then(next => {
      if (!disposed) setSlides(next)
    }, e => { if (!disposed) setError(String(e)) })
    return () => { disposed = true }
  }, [api, deck.id, version, description, deck.reload])

  async function act(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await work() } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  async function saveName() {
    if (mode === 'save') {
      await api.historySave(deck.id, name)
      useEditor.setState({ notice: 'Version saved.' })
      close()
    } else {
      await api.historyName(deck.id, version, name)
      setNaming(false)
      setRefresh(n => n + 1)
    }
  }
  async function restore(one?: string) {
    const absent = await api.historyRestore(deck.id, version, one)
    if (absent.length) { setMissing(absent); setRefresh(n => n + 1) }
    else { useEditor.setState({ notice: one ? 'Slide restored.' : 'Version restored.' }); close() }
  }
  const title = mode === 'save' ? 'Save a Version' : 'Version History'
  return <dialog ref={dialog} aria-label={title} className={'history-sheet ' + (mode === 'browse' ? 'history-browser' : '')}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <header><History size={18} /><h1>{title}</h1></header>
    {(mode === 'save' || naming) && <form onSubmit={e => { e.preventDefault(); void act(saveName) }}>
      <label>Version name (optional)<input autoFocus value={name} maxLength={200} onChange={e => setName(e.target.value)} /></label>
      <button type="button" disabled={busy} onClick={mode === 'save' ? close : () => setNaming(false)}>Cancel</button>
      <button className="primary" disabled={busy}>Save</button>
    </form>}
    {mode === 'browse' && !naming && <>
      <div className="history-body"><nav aria-label="Versions">
        {versions.map((v, i) => <div key={v.id}>
          {(!i || day.format(v.time) !== day.format(versions[i - 1]!.time)) && <h2>{day.format(v.time)}</h2>}
          <button aria-pressed={version === v.id} disabled={busy} onClick={() => { setVersion(v.id); setError('') }}>
            <time dateTime={new Date(v.time).toISOString()}>{time.format(v.time)}</time>
            <strong>{v.name || versionReasons[v.reason]}</strong><small>{describe(v.summary)}</small>
          </button></div>)}
        {!versions.length && <p>No saved versions.</p>}
      </nav><section className="history-detail" aria-label="Slides in version">
        {active && selected && <SlidePair key={version + '/' + active.id} deck={deck} version={version} time={selected.time} slide={active} />}
        <div className="history-grid">{slides.map(s => {
          const base = 'deck://' + deck.id
          const src = s.status === 'added' ? (deck.thumbs[s.id] && base + '/__thumb/' + s.id + '?v=' + deck.thumbs[s.id]) :
            base + '/__history/' + version + '/__thumb/' + s.id + '.png'
          return <button key={s.id} aria-pressed={slide === s.id} disabled={busy} onClick={() => setSlide(s.id)}>
            {src && <img loading="lazy" alt="" src={src} />}<span>{s.title}</span>
            {s.status !== 'unchanged' && <small>{s.status}</small>}
          </button>
        })}</div>
      </section></div>
      <div className="history-actions">
        <button disabled={busy || !selected} onClick={() => { setName(selected?.name ?? ''); setNaming(true) }}><Pencil size={14} />Name…</button>
        <button disabled={busy || !selected} onClick={() => void act(async () => {
          if (await api.confirmDelete('Delete this version?')) { await api.historyDelete(deck.id, version); setRefresh(n => n + 1) }
        })}><Trash2 size={14} />Delete Version</button>
        <button disabled={busy || !active || active.status === 'added'} onClick={() => void act(() => restore(slide))}>Restore This Slide</button>
        <button className="primary" disabled={busy || !selected} onClick={() => void act(() => restore())}><RotateCcw size={14} />Restore This Version</button>
        <button disabled={busy} onClick={close}>Close</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
    {!!missing.length && <section aria-label="Missing files"><h2>Restored with missing files</h2>
      <ul>{missing.map(path => <li key={path}>{path}</li>)}</ul></section>}
  </dialog>
}
