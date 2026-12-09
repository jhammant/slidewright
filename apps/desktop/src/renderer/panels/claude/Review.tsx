import { useState } from 'react'
import { sourceDiff } from '../../../shared/source-diff'
import type { Part, Review as ProposalReview } from '../../../shared/claude'
import { useEditor } from '../../store'
import { resolveReview, useChat } from './chat'

function Source({ part }: { part: Part }) {
  const [open, setOpen] = useState(false)
  if (part.before === part.after) return null
  return <details onToggle={e => setOpen(e.currentTarget.open)}><summary>Source diff</summary>
    {open && sourceDiff(part.before, part.after).map((hunk, i) => <pre key={i}>
      <del>{hunk.removed.map(line => '− ' + line.replace(/\r?\n$/, '')).join('\n')}</del>{'\n'}
      <ins>{hunk.added.map(line => '+ ' + line.replace(/\r?\n$/, '')).join('\n')}</ins>
    </pre>)}</details>
}

export function Review({ review, revise }: { review: ProposalReview; revise(): void }) {
  const deck = useEditor(s => s.deck)!
  const busy = useChat(s => s.busy)
  const [selected, setSelected] = useState(() => new Set(review.parts.filter(p => !p.conflict).map(p => p.key)))
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const approved = review.parts.filter(p => selected.has(p.key) && (!p.conflict || overrides[p.key] === p.conflict)).map(p => p.key)
  const origin = 'deck://' + deck.id
  const pair = (id: string, existsAfter: boolean) => <div className="claude-pair">
    <figure>{deck.thumbs[id] ? <img alt={'Before ' + id} src={origin + '/__thumb/' + id + '?v=' + deck.thumbs[id]} /> :
      <span>{deck.patch.order.includes(id) ? 'Rendering…' : 'New slide'}</span>}<figcaption>Live</figcaption></figure>
    <figure>{existsAfter ? <img alt={'After ' + id} src={origin + '/__ai/' + review.id + '/__thumb/' + id + '.png?v=' + review.version} /> :
      <span>Removed</span>}<figcaption>Proposed</figcaption></figure>
  </div>
  async function saveTranslation() {
    if (useChat.getState().busy) return
    useChat.setState({ busy: true })
    try {
      await window.slidewright.claudeSaveCopy(deck.id, review.version)
    } catch (error) { useEditor.setState({ notice: error instanceof Error ? error.message : String(error) }) }
    finally { useChat.setState({ busy: false }) }
  }
  function toggle(p: Part, checked: boolean) {
    const next = new Set(selected)
    if (checked) next.add(p.key); else next.delete(p.key)
    setSelected(next)
    if (p.conflict && checked) setOverrides({ ...overrides, [p.key]: p.conflict })
  }
  return <section className="claude-review" aria-label="Proposed changes">
    <h2>{review.parts.length ? 'Review changes' : 'No changes to review'}</h2>
    {review.problems?.length ? <ul aria-label="Remaining problems">{review.problems.map((p, i) => <li key={i}>{p}</li>)}</ul> : null}
    {review.parts.map(p => <article key={p.key}>
      <label><input type="checkbox" disabled={!!review.copy} checked={approved.includes(p.key)} onChange={e => toggle(p, e.target.checked)} />
        <strong>{p.title}</strong></label>
      <small>{p.description}</small>
      {p.conflict && <p className="claude-conflict">Changed in the live deck. Select to use Claude’s version.</p>}
      {p.slide && pair(p.slide, p.after !== undefined)}
      {p.slide && p.after && /\sdata-block\s*=/.test(p.after) && <iframe className="claude-try" title={'Try ' + p.title}
        sandbox="allow-scripts allow-same-origin" src={origin + '/__ai/' + review.id + '/__page?mode=edit&blocks=live&v=' + review.version + '#' + p.slide}
        style={{ aspectRatio: deck.manifest.size!.width + ' / ' + deck.manifest.size!.height }} />}
      <Source part={p} />
    </article>)}
    {review.previews.filter(id => !review.parts.some(p => p.slide === id)).map(id => <article key={id}>
      <strong>{deck.slides.find(s => s.id === id)?.title ?? id}</strong>{pair(id, true)}
    </article>)}
    <div className="claude-buttons">{review.copy ? <button className="primary" disabled={busy} onClick={() => void saveTranslation()}>Accept translated copy</button> : <button className="primary" disabled={busy || !approved.length} onClick={() => void resolveReview(approved, overrides)}>Accept selected</button>}
      <button disabled={busy} onClick={() => void resolveReview()}>Discard</button>
      <button disabled={busy} onClick={revise}>Ask for changes</button></div>
  </section>
}
