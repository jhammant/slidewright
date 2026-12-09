import { actionUnavailable } from '../../../shared/claude'
import { X } from 'lucide-react'
import { DataNotice } from '../../panels/claude/DataNotice'
import { useEffect, useRef, useState } from 'react'
import type { Scope } from '../../../shared/claude'
import { ask, selectedScope, useChat } from '../../panels/claude/chat'
import { useEditor } from '../../store'
import { actionKeys, detailLabels, needsDetail, suggestions } from './actions'
import { activeDoc } from '../../elements'
import { routesAvailable } from '../../../shared/routes'

export function openAsk(action?: string) {
  useChat.setState({ bar: true, action, scope: null, pinned: undefined })
}

export function AskBar() {
  const { active, deck, selected, element } = useEditor()
  const { action, busy } = useChat()
  const [choice, setChoice] = useState<string>(() => selectedScope().kind)
  const [text, setText] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const box = useRef<HTMLDialogElement>(null)
  const key = action ? actionKeys[action] : undefined
  const block = !!element && activeDoc()?.element(element.ref)?.attrs['data-block'] !== undefined
  // A new block or an addition goes on the current slide; a block change is scoped to the selected block.
  const scope: Scope = (key === 'block' || key === 'add') && active ? { kind: 'slides', ids: [active] } :
    key === 'change-block' && element ? { kind: 'element', ref: element.ref } :
    choice === 'element' && element ? { kind: 'element', ref: element.ref } :
    choice === 'slide' && active ? { kind: 'slides', ids: [active] } : choice === 'slides' && selected.length ?
      { kind: 'slides', ids: selected } : { kind: 'deck' }
  useEffect(() => {
    const dialog = box.current!
    if (dialog.showModal) dialog.showModal(); else dialog.open = true
    const frame = document.querySelector('iframe[title="Slide preview"]')?.getBoundingClientRect()
    const tile = [...document.querySelectorAll<HTMLElement>('[data-slide-id]')].find(el => el.dataset.slideId === active)?.getBoundingClientRect()
    const scale = frame && deck ? frame.width / deck.manifest.size!.width : 1
    const anchor = frame && element ? { left: frame.left + element.rect.x * scale, bottom: frame.top + (element.rect.y + element.rect.height) * scale } : tile
    dialog.style.left = Math.max(8, Math.min(anchor?.left ?? innerWidth / 2 - 220, innerWidth - dialog.offsetWidth - 8)) + 'px'
    dialog.style.top = Math.max(8, Math.min(anchor?.bottom ?? 72, innerHeight - dialog.offsetHeight - 8)) + 'px'
    field.current?.focus()
  }, [])
  const send = () => {
    if (key && needsDetail.includes(key) && !text.trim()) return
    if (!text.trim() && !action) return
    void ask(text.trim() || action!, scope, key)
  }
  return <dialog ref={box} className="ask-bar" aria-label="Ask Claude" onCancel={() => useChat.setState({ bar: false })}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') useChat.setState({ bar: false }) }}>
    <form onSubmit={e => { e.preventDefault(); send() }}>
      <header><select aria-label="Claude scope" value={choice} onChange={e => { setChoice(e.target.value); useChat.setState({ action: undefined }) }}>
        {element && <option value="element">{element.tag} · {element.ref.k ?? 'Element'}</option>}
        {selected.length > 0 && <option value="slides">{selected.length === 1 ? 'Slide · ' + (deck?.slides.find(s => s.id === active)?.title ?? active) : selected.length + ' selected slides'}</option>}
        {active && selected.length !== 1 && <option value="slide">Current slide</option>}
        <option value="deck">Whole deck</option></select>
        <button type="button" className="icon-button" aria-label="Close prompt" onClick={() => useChat.setState({ bar: false })}><X /></button></header>
      <label>{action || 'Ask Claude'}<textarea ref={field} rows={2} aria-label="Message Claude" value={text}
        placeholder={action ? detailLabels[actionKeys[action]!] : 'What would you like to change?'}
        onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} /></label>
      <DataNotice />
      <div className="claude-actions">{suggestions(scope, element?.image, routesAvailable(deck), block).map(label => <button type="button" key={label} title={actionUnavailable(deck, scope, actionKeys[label])} disabled={busy || !!actionUnavailable(deck, scope, actionKeys[label])}
        onClick={() => {
          if (detailLabels[actionKeys[label]!]) { useChat.setState({ action: label }); field.current?.focus() }
          else void ask(label, scope)
        }}>{label}</button>)}</div>
      {busy ? <button type="button" onClick={() => void window.slidewright.claudeStop(deck!.id)}>Stop</button> :
        <button className="primary" disabled={!text.trim() && (!action || needsDetail.includes(actionKeys[action]!))}>Send</button>}
    </form>
  </dialog>
}
