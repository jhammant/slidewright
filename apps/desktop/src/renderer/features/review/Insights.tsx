import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Finding } from '../../../shared/claude'
import { ask, useChat } from '../../panels/claude/chat'
import { choose, useEditor } from '../../store'
import { perform } from '../../commands'

const key = (f: Finding) => JSON.stringify([f.slide, f.kind, f.reason])
export function ReviewFindings() {
  const { findings, dismissed, busy } = useChat()
  const deck = useEditor(s => s.deck)!
  const visible = findings?.filter(f => !dismissed.includes(key(f))) ?? []
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  const close = () => useChat.setState({ showFindings: false })
  function fix(items: Finding[]) {
    close()
    void ask(items.map(f => f.slide + ' · ' + f.reason).join('\n'),
      { kind: 'slides', ids: [...new Set(items.map(f => f.slide))] }, 'fix')
  }
  return <dialog ref={dialog} className="claude-insights findings-dialog" aria-label="Deck review" onCancel={close}>
    <header><h2>Deck review</h2><button className="icon-button" aria-label="Close deck review" onClick={close}><X /></button></header>
    {!visible.length && <p>No outstanding findings.</p>}
    {[...new Set(visible.map(f => f.slide))].map(id => <section key={id}>
      <button onClick={() => { choose(id); close() }}>{deck.slides.find(s => s.id === id)?.title || id}</button>
      {visible.filter(f => f.slide === id).map((f, i) => <article key={i}><small>{f.severity} · {f.kind}</small><p>{f.reason}</p>
        <div className="claude-buttons"><button disabled={busy} onClick={() => fix([f])}>Fix</button>
          <button disabled={busy} onClick={() => fix(visible.filter(v => v.kind === f.kind))}>Fix all of this kind</button>
          <button onClick={() => useChat.setState({ dismissed: [...dismissed, key(f)] })}>Dismiss</button></div></article>)}</section>)}
  </dialog>
}

export function Insights() {
  const { findings, dismissed, questions, busy } = useChat()
  const deck = useEditor(s => s.deck)!
  const [saved, setSaved] = useState(false)
  const count = findings?.filter(f => !dismissed.includes(key(f))).length
  return <>{findings && <button onClick={() => useChat.setState({ showFindings: true })}>Review findings ({count})</button>}
    {questions && <section className="claude-insights" aria-label="Likely questions"><h2>Likely questions</h2>
      {questions.map((q, i) => <article key={i}><h3>{q.question}</h3><p>{q.answer}</p><button onClick={() => choose(q.slide)}>Go to {q.slide}</button></article>)}
      <button disabled={busy} onClick={() => perform(window.slidewright.claudeSaveQuestions(deck.id).then(() => setSaved(true)))}>Save to notes/questions.md</button>
      {saved && <p role="status">Saved to notes/questions.md</p>}</section>}</>
}
