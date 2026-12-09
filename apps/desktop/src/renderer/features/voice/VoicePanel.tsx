import { useEffect, useRef, useState } from 'react'
import { actionUnavailable } from '../../../shared/claude'
import type { SpeechProblem } from '../../../shared/voice'
import { notesBySlide, slideHeading, type Pin, type VoiceNote } from '../../../shared/voice-review'
import { useChat } from '../../panels/claude/chat'
import { Review } from '../../panels/claude/Review'
import { registry } from '../../registry'
import { useEditor } from '../../store'
import { capturing, currentNotes, makeChanges, useVoice, voiceActions } from './store'
import { MicrophoneSelect } from './VoiceMicrophone'
import './voice.css'

const problems: Record<SpeechProblem, string> = {
  missing: 'This copy of Slidewright cannot transcribe speech.',
  'needs-macos-26': 'Speech needs macOS 26 or later.',
  'unsupported-os': 'Speech needs macOS 26 or later.',
  'unsupported-device': 'This Mac cannot transcribe speech on device.',
  'unsupported-locale': 'Speech is not available in the chosen language. Choose another in Settings.',
  'model-unavailable': 'The speech language model could not be installed. macOS downloads it when the Mac is online.',
  'microphone-denied': 'Slidewright is not allowed to use the microphone. Allow it in System Settings.',
  'speech-denied': 'Slidewright is not allowed to use speech recognition. Allow it in System Settings.',
  'no-input': 'No sound is reaching Slidewright. Check the microphone in System Settings.',
  'bad-file': 'Speech stopped working.',
  failed: 'Speech stopped working.'
}
const retry: SpeechProblem[] = ['model-unavailable', 'microphone-denied', 'speech-denied', 'no-input', 'failed']

function Problem({ problem }: { problem: SpeechProblem }) {
  const privacy = problem === 'microphone-denied' ? 'microphone' : problem === 'speech-denied' ? 'speech' : undefined
  return <div className="voice-problem" role="alert"><p>{problems[problem]} You can type your notes instead.</p>
    <div className="claude-buttons">
      {privacy && <button onClick={() => void window.slidewright.voicePrivacy(privacy)}>Open System Settings</button>}
      {retry.includes(problem) && <button onClick={() => { voiceActions.pause(); voiceActions.resume() }}>Try speech again</button>}
    </div></div>
}

function Chip({ pin }: { pin: Pin }) {
  return <button type="button" className="voice-chip" title={pin.label} aria-label={'Pin ' + pin.n + ': ' + pin.label + '. Show on the slide'}
    onClick={() => voiceActions.reveal(pin)}>{pin.n}</button>
}

function Spoken({ note }: { note: VoiceNote }) {
  return <p>{note.text.split(/(\[\d+\])/).map((part, i) => {
    const pin = /^\[(\d+)\]$/.exec(part) && note.pins.find(p => '[' + p.n + ']' === part)
    return pin ? <Chip key={i} pin={pin} /> : part
  })}{!note.text && note.pins.map(p => <Chip key={p.n} pin={p} />)}</p>
}

function Elapsed({ since }: { since?: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0
  return <span className="voice-elapsed" aria-label="Elapsed time">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
}

function TypeNote() {
  const [text, setText] = useState('')
  return <form className="voice-type" onSubmit={e => {
    e.preventDefault()
    if (text.trim()) voiceActions.type(text)
    setText('')
  }}><input aria-label="Type a note" placeholder="Type a note and press Enter" value={text} onChange={e => {
    if (!useVoice.getState().typing) useVoice.setState({ typing: Date.now() })
    setText(e.target.value)
  }} /></form>
}

function Confirm() {
  return <div className="voice-confirm" role="alertdialog" aria-label="Discard this review"><p>Discard this review and its notes?</p>
    <div className="claude-buttons"><button onClick={voiceActions.discard}>Discard</button>
      <button className="primary" onClick={() => useVoice.setState({ confirming: false })}>Keep</button></div></div>
}

function Listening() {
  const { state, partial, level, since, confirming } = useVoice()
  const deck = useEditor(s => s.deck)!
  const phase = state!.phase
  const groups = notesBySlide(currentNotes(state), deck)
  const typed = !!state!.problem
  // Another microphone is the remedy when no sound arrives, so the choice stays for that problem.
  const choosable = !typed || state!.problem === 'no-input'
  return <>
    {phase === 'starting' ? <p role="status">{state!.progress !== undefined ? <>Getting the language model ready… <progress value={state!.progress} max={1} /></> : 'Starting the microphone…'}</p> :
      <div className="voice-status">
        {!typed && phase === 'listening' && <meter aria-label="Microphone level" min={0} max={1} value={level} />}
        <span>{phase === 'paused' ? 'Paused. The microphone is off. Clicks still pin.' : typed ? 'Typing notes. Click the slide to pin things.' : 'Listening. Click the slide to pin what you mean.'}</span>
        <Elapsed since={since} />
      </div>}
    {choosable && <div className="voice-microphone"><MicrophoneSelect label="Microphone" inUse={state!.microphone} onChoose={voiceActions.microphone} /></div>}
    <div className="voice-transcript" aria-live="polite" aria-label="Transcript">
      {groups.map(({ slide, notes }) => <section key={slide}><h3>{slideHeading(slide, deck)}</h3>{notes.map(note => <Spoken key={note.id} note={note} />)}</section>)}
      {partial && <p className="voice-partial">{partial}</p>}
      {!groups.length && !partial && <p className="voice-hint">Talk through the slides. Move between them as you go.</p>}
    </div>
    <TypeNote />
    {confirming ? <Confirm /> :
      <div className="claude-buttons">
        {!typed && phase !== 'starting' && (phase === 'paused' ? <button onClick={voiceActions.resume}>Resume</button> : <button onClick={voiceActions.pause}>Pause</button>)}
        <button className="primary" onClick={voiceActions.done}>Done</button>
        <button onClick={voiceActions.cancel}>Cancel</button>
      </div>}
  </>
}

function NoteCard({ note, index, first }: { note: VoiceNote; index: number; first: boolean }) {
  const skipped = useVoice(s => s.outcomes.find(o => o.note === note.id && !o.done))
  return <article className="voice-note" aria-label={'Note ' + index}>
    <textarea aria-label={'Note ' + index + ' text'} rows={2} defaultValue={note.text} key={note.text}
      onBlur={e => { if (e.target.value !== note.text) voiceActions.edit(note.id, e.target.value) }} />
    {note.pins.length > 0 && <ul className="voice-pins" aria-label={'Pins in note ' + index}>{note.pins.map(p => <li key={p.n}>
      <Chip pin={p} /><span>{p.label}</span>
      <button className="voice-remove" aria-label={'Remove pin ' + p.n} title="Remove pin" onClick={() => voiceActions.unpin(p.n)}>×</button></li>)}</ul>}
    {skipped && <p className="voice-skipped">Skipped: {skipped.reason}</p>}
    <div className="claude-buttons">
      <button onClick={() => voiceActions.remove(note.id)}>Delete</button>
      <button disabled={first} onClick={() => voiceActions.merge(note.id)}>Merge with previous</button>
    </div>
  </article>
}

function Notes() {
  const notes = useVoice(s => s.state!.session.saved)
  const outcomes = useVoice(s => s.outcomes)
  const deck = useEditor(s => s.deck)!
  const { busy, review, lines } = useChat()
  const top = useRef<HTMLDivElement>(null)
  const reason = actionUnavailable(deck, { kind: 'deck' }, 'voice-review')
  const handoff = registry().find(c => c.id === 'handoff')?.enabled
  let index = 0
  const done = outcomes.filter(o => o.done).length
  return <div ref={top} className="voice-notes">
    {notes.length ? notesBySlide(notes, deck).map(({ slide, notes: list }) => <section key={slide}>
      <h3>{slideHeading(slide, deck)}</h3>
      {list.map((note, i) => <NoteCard key={note.id} note={note} index={++index} first={i === 0} />)}
    </section>) : <p className="voice-hint">No notes yet. Choose Keep talking, or type a note while listening.</p>}
    <div className="claude-buttons">
      <button className="primary" disabled={!notes.length || busy || !!reason} title={reason} onClick={() => void makeChanges()}>Make these changes</button>
      <button disabled={busy} onClick={voiceActions.keepTalking}>Keep talking</button>
      <button disabled={!notes.length} onClick={voiceActions.copy}>Copy as Markdown</button>
      {handoff && <button disabled={!notes.length || busy} onClick={voiceActions.handoff}>Hand off to Claude Code</button>}
      <button disabled={busy} onClick={voiceActions.cancel}>Discard</button>
    </div>
    {!reason && notes.length > 0 && !review && <p className="voice-hint">Claude sees the whole deck, so a note can ask for a change on every slide, and a picture of each slide with a note.</p>}
    {busy && <div className="claude-log" role="log" aria-label="Claude conversation">{lines.slice(-4).map((l, i) => <p key={i} className={'line-' + l.kind}>{l.text}</p>)}
      <button onClick={() => void window.slidewright.claudeStop(deck.id)}>Stop</button></div>}
    {!busy && lines.at(-1)?.kind === 'error' && <p className="line-error" role="alert">{lines.at(-1)!.text}</p>}
    {review && outcomes.length > 0 && <section className="voice-outcomes" aria-label="What Claude did">
      <p>{done} of {outcomes.length} {outcomes.length === 1 ? 'note' : 'notes'} done.</p>
      <ul>{outcomes.map(o => {
        const position = notes.findIndex(n => n.id === o.note) + 1
        return <li key={o.note}>Note {position}: {o.done ? 'done' : 'skipped' + (o.reason ? ', ' + o.reason : '')}</li>
      })}</ul></section>}
    {review && <Review key={review.version} review={review} revise={() => top.current?.querySelector('textarea')?.focus()} />}
  </div>
}

export function VoicePanel() {
  const { state, confirming } = useVoice()
  if (!state) return null
  return <section className="voice-panel" aria-label="Voice review">
    <h2>Voice review</h2>
    <p className="voice-privacy">Transcribed on this Mac. Nothing is sent until you choose Make these changes.</p>
    {state.problem && capturing(state) && <Problem problem={state.problem} />}
    {capturing(state) ? <Listening /> : <Notes />}
    {confirming && !capturing(state) && <Confirm />}
  </section>
}

/** Shown in the Claude tab when the deck opens with a review left from last time. */
export function VoiceDraft() {
  const state = useVoice(s => s.state)
  if (state?.phase !== 'draft') return null
  const count = state.session.saved.length
  return <aside className="voice-draft" aria-label="Unfinished voice review"><p>Unfinished voice review · {count} {count === 1 ? 'note' : 'notes'}</p>
    <div className="claude-buttons"><button className="primary" onClick={voiceActions.continueDraft}>Continue</button>
      <button onClick={voiceActions.discard}>Discard</button></div></aside>
}
