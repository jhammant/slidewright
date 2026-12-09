import { saveUiValue } from '../../../shared/ui-storage'
import { lintSlideSource } from '@slidewright/core'
import { validateDeckStyles } from '../../../shared/deck-styles'
import { useRef, useState } from 'react'
import { useEditor } from '../../store'

interface Draft { original: string | null; text: string }

/** Keep a draft per deck folder and slide, including across navigation and window close. */
function SourceEditor({ storageKey, session, slide, source, path }: {
  storageKey: string; session: string; source: string | null; slide?: string; path?: string
}) {
  const [draft, setDraft] = useState<Draft | null>(() => {
    try {
      const raw = localStorage.getItem(storageKey)
      const stored = raw && JSON.parse(raw)
      return (typeof stored?.original === 'string' || stored?.original === null) && typeof stored.text === 'string' && stored.text !== source ? stored : null
    } catch { return null }
  })
  const [problems, setProblems] = useState<string[]>([])
  const [applying, setApplying] = useState(false)
  const gutter = useRef<HTMLPreElement>(null)
  const text = draft?.text ?? source ?? ''
  const changed = !!draft && draft.original !== source && text !== source
  function save(next: Draft | null) {
    setDraft(next)
    try {
      saveUiValue(storageKey, next && JSON.stringify(next))
      if (path) void window.slidewright.editing?.('styles', !!next)
    } catch { setProblems(['Draft storage is full. Keep this pane open until you apply or discard the edit.']) }
  }
  async function apply() {
    if (!draft || applying || changed) return
    const cssProblem = path && validateDeckStyles(text)
    if (cssProblem) { setProblems([cssProblem]); return }
    const issues = slide ? lintSlideSource(text, slide) : []
    setProblems(issues.map(i => 'Line ' + i.line + ' · ' + i.message))
    if (issues.some(i => i.severity === 'error')) return
    setApplying(true)
    try {
      if (path) await window.slidewright.applyDeckStyles(session, path, draft.original, text)
      else await window.slidewright.applySlideSource(session, slide!, draft.original!, text)
      // Another pane may have reopened this slide and edited its draft while Apply was in flight.
      if (localStorage.getItem(storageKey) === JSON.stringify(draft)) save(null)
      else setDraft(null)
    } catch (error) { setProblems([String(error)]) }
    finally { setApplying(false) }
  }
  return <section className="slide-source" aria-label={path ? 'Deck Styles' : 'Slide Source'}>
    <header><h2>{path ? 'Deck Styles · ' + path : 'Slide Source · ' + slide}</h2>{draft && <span>Unapplied</span>}
      <button disabled={!draft || applying} onClick={() => { save(null); setProblems([]) }}>Discard draft</button>
      <button disabled={!draft || applying || changed} onClick={() => void apply()}>Apply</button></header>
    <div className="source-code"><pre aria-hidden="true" ref={gutter}>{text.split('\n').map((_, i) => i + 1).join('\n')}</pre>
      <textarea aria-label={path ? 'Deck CSS' : 'Slide HTML'} spellCheck={false} wrap="off" value={text} readOnly={applying}
        onChange={e => {
          setProblems([])
          save(e.target.value === source ? null : { original: draft ? draft.original : source, text: e.target.value })
        }}
        onScroll={e => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop }}
        onKeyDown={e => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void apply() }
        }} /></div>
    {changed && <p role="alert">The {path ? 'stylesheet' : 'slide'} changed since you started this draft. Copy any edits you want to keep before discarding it.</p>}
    {!!problems.length && <ul aria-label="Source problems" role="alert">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
  </section>
}

export function stylesDraftKey(folder: string, path: string) {
  return 'slidewright:styles:' + JSON.stringify([folder, path])
}

export function SlideSource() {
  const { deck, active, html, slideSource, deckStyles } = useEditor()
  if (deckStyles && deck?.stylesheet) {
    const { path, source } = deck.stylesheet
    const key = stylesDraftKey(deck.folder ?? deck.id, path)
    return <SourceEditor key={key} storageKey={key} session={deck.id} path={path} source={source} />
  }
  if (!slideSource || !deck || !active) return null
  const key = 'slidewright:source:' + JSON.stringify([deck.folder ?? deck.id, active])
  return <SourceEditor key={key} storageKey={key} session={deck.id} slide={active} source={html[active]!} />
}
