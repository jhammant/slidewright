import { actionUnavailable } from '../../../shared/claude'
import { DataNotice } from './DataNotice'
import { useEffect, useRef } from 'react'
import type { Scope } from '../../../shared/claude'
import { command, perform } from '../../commands'
import { finishEdits } from '../../drafts'
import { useEditor } from '../../store'
import { ask, resolveReview, selectedScope, useChat } from './chat'
import { Insights } from '../../features/review/Insights'
import { actionKeys, detailLabels, suggestions } from '../../features/ask/actions'
import { routesAvailable } from '../../../shared/routes'
import { Review } from './Review'
import { ExternalLink, Settings2 } from 'lucide-react'
import './claude.css'
import { Rich } from './Rich'
import { VoiceDraft, VoicePanel } from '../../features/voice/VoicePanel'
import { reviewOpen, useVoice } from '../../features/voice/store'

export function ClaudePanel() {
  const { deck, element, selected } = useEditor()
  const { lines, review, request, busy, open, options, bar, terminal, voiceAside } = useChat()
  const field = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const scope = selectedScope()
  const voice = useVoice(s => reviewOpen(s.state))
  useEffect(() => {
    if (deck?.dialect?.copy === false || reviewOpen(useVoice.getState().state)) return
    let active = true
    perform(window.slidewright.claudeSettings().then(next => {
      if (!active) return
      if ((next.backend === 'api-key' && !next.hasKey) || (next.backend === 'claude-code' && !next.detected) ||
          (!next.detected && !next.hasKey)) perform(window.slidewright.settings('Claude'))
    }))
    field.current?.focus()
    return () => { active = false }
  }, [])
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [lines])
  if (!deck) return null
  if (voice && !voiceAside) return <VoicePanel />
  if (deck.dialect?.copy === false) return <><VoiceDraft /><p className="panel-hint">Claude edits and translation require a dialect that can make a working copy.</p></>
  return <div className="claude-panel">
    <div className="claude-bar"><select aria-label="Claude scope" value={scope.kind}
      onChange={e => useChat.setState({ scope: e.target.value as Scope['kind'], pinned: undefined })}>
      <option value="deck">Whole deck</option><option value="slides" disabled={!selected.length}>Selected slides ({scope.kind === 'slides' ? scope.ids.length : selected.length})</option>
      <option value="element" disabled={!element}>This element</option></select>
      <button className="icon-button" aria-label="Claude settings" onClick={() => perform(window.slidewright.settings('Claude'))}><Settings2 /></button></div>
    <VoiceDraft />
    {voice && <aside className="voice-draft" aria-label="Voice review open"><p>A voice review is open.</p>
      <div className="claude-buttons"><button onClick={() => useChat.setState({ voiceAside: false })}>Back to voice review</button></div></aside>}
    <DataNotice />
    <div className="claude-actions">{suggestions(scope, element?.image, routesAvailable(deck)).map(label => <button key={label} title={actionUnavailable(deck, scope, actionKeys[label])} disabled={busy || !!actionUnavailable(deck, scope, actionKeys[label])} onClick={() => detailLabels[actionKeys[label]!] && !['notes','review'].includes(actionKeys[label]!) ?
      useChat.setState({ bar: true, action: label }) : void ask(label)}>{label}</button>)}</div>
    {lines.length > 0 && <div ref={log} className="claude-log" role="log" aria-label="Claude conversation">{lines.map((l, i) =>
      l.kind === 'text' ? <div key={i} className="line-text"><Rich text={l.text} /></div> :
      <p key={i} className={'line-' + l.kind}>{l.kind === 'user' && <strong>You </strong>}{l.text}</p>)}</div>}
    <Insights />
    {review && <Review key={review.version} review={review} revise={() => field.current?.focus()} />}
    {!bar && <form onSubmit={e => { e.preventDefault(); void ask(request) }}>
      <textarea ref={field} aria-label="Message Claude" placeholder={open ? 'Ask for changes…' : 'What would you like to change?'}
        rows={3} value={request} onChange={e => useChat.setState({ request: e.target.value })} onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void ask(request) }
        }} />
      <div className="claude-buttons">{busy ? <button type="button" onClick={() => perform(window.slidewright.claudeStop(deck.id))}>Stop</button> :
        <button className="primary" disabled={!request.trim()}>Send</button>}
        {open && !busy && !review && <button type="button" onClick={() => void resolveReview()}>Discard</button>}</div>
    </form>}
    <button className="claude-handoff" disabled={busy || Boolean(options)} onClick={() => {
      if (!terminal) { perform(command('handoff')); return }
      useChat.setState({ busy: true })
      perform(finishEdits().then(() => window.slidewright.claudeReviewTerminal(deck.id)).then(review => {
        if (deck.id === useEditor.getState().deck?.id) useChat.setState({ review, terminal: false })
      }).finally(() => { if (deck.id === useEditor.getState().deck?.id) useChat.setState({ busy: false }) }))
    }}>{terminal ? 'Review terminal changes' : <>Continue in Claude Code <ExternalLink size={13} /></>}</button>
  </div>
}
