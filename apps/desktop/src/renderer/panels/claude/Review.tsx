import { useState } from 'react'
import { sourceDiff } from '../../../shared/source-diff'
import type { Part, Review as ProposalReview } from '../../../shared/claude'
import { useEditor } from '../../store'
import { resolveReview, useChat } from './chat'
import { Compare } from '../../components/Compare'

/** The last click step in a slide's markup, so a large comparison shows the whole slide as its thumbnails do. */
export function lastStep(html: string) {
  let last = 0
  for (const match of html.matchAll(/\sdata-s(?:-end)?\s*=\s*["']?(\d+)/g)) last = Math.max(last, Number(match[1]))
  return last
}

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
  const pair = (id: string, exists: boolean, after?: string) => {
    const live = deck.slides.find(s => s.id === id)
    const atEnd = (steps: number) => deck.dialect ? '' : '/' + steps
    const work = origin + '/__ai/' + review.id
    return <Compare title={live?.title ?? id} size={deck.manifest.size!} note={!live ? 'New slide' : !exists ? 'Removed' : undefined}
      before={live && { label: 'Before', name: 'Before ' + id, placeholder: 'Rendering…',
        image: deck.thumbs[id] && origin + '/__thumb/' + id + '?v=' + deck.thumbs[id] }}
      after={!exists ? undefined : { label: 'After', name: 'After ' + id, image: work + '/__thumb/' + id + '.png?v=' + review.version }}
      large={{ before: origin + '/__page?mode=edit#' + id + atEnd(live?.stepCount ?? 0),
        after: work + '/__page?mode=edit&v=' + review.version + '#' + id + atEnd(after === undefined ? live?.stepCount ?? 0 : lastStep(after)) }} />
  }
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
      {p.slide && pair(p.slide, p.after !== undefined, p.after)}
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
