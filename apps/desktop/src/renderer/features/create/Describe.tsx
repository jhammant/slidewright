import { DataNotice } from '../../panels/claude/DataNotice'
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, FilePlus2, Sparkles, Trash2, X } from 'lucide-react'
import type { Brief, BuiltSlide, OutlineItem } from '../../../shared/claude'
import { useEditor } from '../../store'
import { useChat } from '../../panels/claude/chat'
import { perform } from '../../commands'

export function Describe() {
  const mode = useEditor(s => s.creation)
  return mode ? <Wizard choose={mode === 'choose'} /> : null
}

function Wizard({ choose }: { choose: boolean }) {
  const [brief, setBrief] = useState<Brief>({ topic: '', audience: '', minutes: 10, source: '', theme: 'default', files: [] })
  const [outline, setOutline] = useState<OutlineItem[]>()
  const [slides, setSlides] = useState<BuiltSlide[]>([])
  const [active, setActive] = useState(0)
  const [built, setBuilt] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [activity, setActivity] = useState('')
  const [scopeLine, setScopeLine] = useState('')
  const [usage, setUsage] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const deck = useEditor(s => s.deck)
  const chatBusy = useChat(s => s.busy)
  const api = window.slidewright
  useEffect(() => {
    dialog.current?.showModal?.()
    return api.on('claudeEvent', ({ deckId, event }) => {
      if (deckId !== 'create') return
      if (event.type === 'built') { setSlides(previous => [...previous, event.slide]); setActive(Number(event.slide.id.slice(6)) - 1) }
      if (event.type === 'activity') {
        if (/ · \d+ images?$/.test(event.text)) setScopeLine(event.text)
        else setActivity(event.text)
      }
      if (event.type === 'usage') setUsage(event.input + ' input · ' + event.output + ' output tokens')
    })
  }, [])
  async function run(operation: () => Promise<void>) {
    setError(''); setBusy(true)
    try { await operation() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  function close() { useEditor.setState({ creation: null }) }
  async function cancel() {
    if (!choose) await api.claudeCancelCreate()
    close()
  }
  async function attach(files: File[]) {
    if (files.some(f => !/\.(txt|md|pdf|html)$/i.test(f.name))) throw new Error('Choose Markdown, text, HTML or PDF files.')
    const attachments = await Promise.all(files.map(async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })))
    setBrief(b => ({ ...b, files: [...b.files, ...attachments] }))
  }
  function move(i: number, delta: number) {
    if (!outline) return
    const next = [...outline]
    next.splice(i + delta, 0, ...next.splice(i, 1))
    setOutline(next)
  }
  const current = slides[active]
  return <dialog ref={dialog} className={'describe-deck' + (slides.length ? ' building' : '')} aria-label="New deck" onCancel={e => {
    e.preventDefault(); if (!busy) void run(cancel)
  }}>
    <header><h2>{slides.length || built ? 'Review your deck' : outline ? 'Edit the outline' : choose ? 'New deck' : 'Describe it'}</h2>
      <button className="icon-button" aria-label="Close" disabled={busy} onClick={() => void run(cancel)}><X /></button></header>
    {choose && <div className="new-deck-choices">
      <button disabled={busy} onClick={() => void run(async () => { await api.newDeck(); close() })}><FilePlus2 />Blank deck</button>
      <button disabled={busy || chatBusy} onClick={() => useEditor.setState({ creation: 'describe' })}><Sparkles />Describe it</button>
    </div>}
    {!choose && !outline && <form onSubmit={e => { e.preventDefault(); void run(async () => { setOutline(await api.claudeOutline(brief)); setActivity('') }) }}>
      <fieldset disabled={busy} className="brief-fields"><label>What is the talk about?<textarea required value={brief.topic} onChange={e => setBrief({ ...brief, topic: e.target.value })} /></label>
      <label>Audience<input value={brief.audience} onChange={e => setBrief({ ...brief, audience: e.target.value })} /></label>
      <div className="claude-buttons"><label>Minutes<input required type="number" min="0.1" step="any" value={brief.minutes}
        onChange={e => setBrief({ ...brief, minutes: Number(e.target.value) })} /></label>
      <p>Describe it creates a Slidewright deck.</p>
      <label>Theme<select value={brief.theme} onChange={e => setBrief({ ...brief, theme: e.target.value as Brief['theme'] })}>
        <option value="default">Default theme</option>{deck && <option value="current" disabled={!!deck.dialect && deck.dialect.id !== 'slidewright'}>Current Slidewright theme</option>}</select></label></div>
      <label>Source material<textarea value={brief.source} onChange={e => setBrief({ ...brief, source: e.target.value })} /></label>
      <label className="source-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy) void run(() => attach(Array.from(e.dataTransfer.files))) }}>
        Drop source files or choose files<input type="file" accept=".md,.txt,.html,.pdf" multiple onChange={e => {
          const files = Array.from(e.target.files ?? []); void run(() => attach(files))
        }} /></label>
      {brief.files.map((f, i) => <div key={i}>{f.name} <button type="button" onClick={() => setBrief({ ...brief, files: brief.files.filter((_, j) => i !== j) })}>Remove</button></div>)}
      <DataNotice />
      <div className="claude-buttons"><button className="primary" disabled={busy}>Generate outline</button>
        <button type="button" disabled={busy} onClick={() => perform(api.settings('Claude'))}>Claude settings</button></div></fieldset>
    </form>}
    {outline && !slides.length && !built && <fieldset disabled={busy}><ol>{outline.map((s, i) => <li key={i}>
      {(['title','point','layout'] as const).map(field => <label key={field}>{field}<input aria-label={'Slide ' + (i + 1) + ' ' + field}
        value={s[field]} onChange={e => setOutline(outline.map((o, j) => i === j ? { ...o, [field]: e.target.value } : o))} /></label>)}
      <div className="claude-buttons"><button className="icon-button" aria-label="Move up" disabled={!i} onClick={() => move(i, -1)}><ArrowUp /></button>
        <button className="icon-button" aria-label="Move down" disabled={i === outline.length - 1} onClick={() => move(i, 1)}><ArrowDown /></button>
        <button className="icon-button" aria-label="Delete slide" onClick={() => setOutline(outline.filter((_, j) => i !== j))}><Trash2 /></button></div></li>)}</ol>
      <button onClick={() => setOutline([...outline, { title: '', point: '', layout: 'body' }])}>Add slide</button>
      <button className="primary" disabled={!outline.length || outline.some(s => Object.values(s).some(v => !v.trim()))}
        onClick={() => void run(async () => { setSlides(await api.claudeBuild(outline)); setBuilt(true) })}>Build</button></fieldset>}
    {slides.length > 0 && <div className="build-preview"><nav aria-label="Draft slide navigator">{slides.map((s, i) =>
      <button key={s.id} aria-pressed={active === i} onClick={() => setActive(i)}>{i + 1} · {s.title}</button>)}</nav>
      {current && <figure><img alt={current.title} src={'deck://' + current.deck + '/__ai/' + current.work + '/__thumb/' + current.id + '.png'} />
        <figcaption>{current.problems.join(' · ')}</figcaption></figure>}</div>}
    {!busy && slides.length > 0 && <div className="claude-buttons"><button onClick={() => { setSlides([]); setBuilt(false) }}>Back to outline</button>
      {built && <button className="primary" onClick={() => void run(async () => {
        const path = await api.claudeSaveCopy('create', slides.at(-1)!.version)
        if (path) { useEditor.setState({ notice: 'Created ' + path + '. Delete this folder to undo deck creation.' }); close() }
      })}>Accept and save deck…</button>}</div>}
    {busy && <div className="claude-buttons"><span role="status">{activity || 'Working…'}</span>
      <button onClick={() => void api.claudeStop('create')}>Stop</button></div>}
    {scopeLine && <small>{scopeLine}</small>} {usage && <small>{usage}</small>}{error && <p role="alert">{error}</p>}
  </dialog>
}
