import { actionUnavailable, costLine } from '../../../shared/claude'
import { create } from 'zustand'
import type { ClaudeEvent, Finding, Option, Question, Review, Scope } from '../../../shared/claude'
import { useEditor } from '../../store'
import { finishEdits } from '../../drafts'

import { actionKeys, identifyAction } from '../../features/ask/actions'
interface ChatState {
  deckId: string
  lines: { kind: string; text: string }[]
  request: string
  lastRequest: string
  scope: Scope['kind'] | null
  busy: boolean
  open: boolean
  review?: Review
  /** The version of the last proposal accepted without conflicts. */
  accepted?: string
  terminal?: boolean
  /** The chat is showing although a voice review is open. */
  voiceAside?: boolean
  bar?: boolean
  action?: string
  pinned?: Scope
  optionScope?: Scope
  options?: Option[]
  findings?: Finding[]
  showFindings?: boolean
  questions?: Question[]
  dismissed: string[]
}
const initial: ChatState = { deckId: '', dismissed: [], lines: [], request: '', lastRequest: '', scope: null, busy: false, open: false }
export const useChat = create<ChatState>(() => initial)
export function resetChat(id: string) {
  if (useChat.getState().deckId !== id) useChat.setState({ ...initial, deckId: id }, true)
}

export function selectedScope(): Scope {
  const { selected, element } = useEditor.getState()
  const { scope: kind, pinned } = useChat.getState()
  if (pinned) return pinned
  if (element && (!kind || kind === 'element')) return { kind: 'element', ref: element.ref }
  return selected.length && kind !== 'deck' ? { kind: 'slides', ids: selected } : { kind: 'deck' }
}

export function append(kind: string, text: string) {
  useChat.setState(state => {
    const lines = [...state.lines]
    if (kind === 'text' && lines.at(-1)?.kind === 'text') {
      lines[lines.length - 1] = { kind, text: lines.at(-1)!.text + text }
    } else if (kind !== 'error' || lines.at(-1)?.text !== text) lines.push({ kind, text })
    return { lines }
  })
}
export function receiveEvent(deckId: string, event: ClaudeEvent) {
  if (useChat.getState().deckId !== deckId) return
  if (event.type === 'copySaved' && useChat.getState().review?.version === event.version) {
    useChat.setState({ review: undefined, options: undefined, terminal: false, open: false })
    useEditor.setState({ notice: 'Created ' + event.path })
    return
  }
  // The finished list can arrive before the last streamed option, so an option is only ever added once.
  if (event.type === 'option') useChat.setState(state => state.options?.some(option => option.review.id === event.option.review.id)
    ? {} : { options: [...state.options ?? [], event.option] })
  else if (event.type === 'usage') append('usage', event.input + ' input · ' + event.output + ' output tokens')
  else if (event.type === 'cost') append('usage', costLine(event.usd, event.billing))
  else if ('text' in event) append(event.type, event.text)
}
const message = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
export async function ask(request: string, scope = selectedScope(), action = identifyAction(request), like?: string) {
  const deck = useEditor.getState().deck!
  const reason = actionUnavailable(deck, scope, action)
  if (reason) { useEditor.setState({ notice: reason }); return }
  const id = deck.id
  resetChat(id)
  if (!request.trim() || useChat.getState().busy) return
  if (action && ['draw', 'translate', 'cut', 'shorter'].includes(action) && actionKeys[request] === action) {
    try { await finishEdits() }
    catch (error) { useEditor.setState({ notice: message(error) }); return }
    if (id !== useEditor.getState().deck?.id) return
    useChat.setState({ bar: true, action: request, scope: scope.kind, pinned: scope })
    return
  }
  if (action === 'shorter' || action === 'translate' || action === 'review' || action === 'questions') scope = { kind: 'deck' }
  useEditor.setState({ tab: 'claude', inspector: true, sorter: false })
  useChat.setState({ bar: false, action: undefined, busy: true, request: '', lastRequest: request, pinned: scope, scope: scope.kind })
  append('user', request)
  try {
    await finishEdits()
    const { active, step, allSteps } = useEditor.getState()
    if (action === 'review' || action === 'questions') {
      const result = await window.slidewright.claudeInspect(id, action, request)
      if (id === useChat.getState().deckId) useChat.setState(result.kind === 'review' ? { findings: result.findings, dismissed: [], showFindings: true } : { questions: result.questions })
    } else if (action === 'options') {
      const previous = useChat.getState().options
      useChat.setState({ optionScope: scope, options: [] })
      try {
        const options = await window.slidewright.claudeOptions(id, scope, like)
        if (id === useChat.getState().deckId) useChat.setState({ options, open: true })
      } catch (error) {
        if (id === useChat.getState().deckId) useChat.setState({ options: previous })
        throw error
      }
    } else {
      useChat.setState({ open: true })
      const review = await window.slidewright.claudeAsk(id, request, scope, { active, step, allSteps }, action)
      if (id === useChat.getState().deckId) useChat.setState({ review })
    }
  } catch (error) { if (id === useChat.getState().deckId) append('error', message(error)) }
  finally { if (id === useChat.getState().deckId) useChat.setState({ busy: false }) }
}
export async function resolveReview(keys?: string[], overrides: Record<string, string> = {}) {
  const { deckId, busy, review } = useChat.getState()
  if (busy) return
  useChat.setState({ busy: true })
  try {
    await finishEdits()
    const updated = keys && review ? await window.slidewright.claudeAccept(deckId, review.version, keys, overrides)
      : await window.slidewright.claudeDiscard(deckId)
    if (deckId !== useChat.getState().deckId) return
    useChat.setState({ review: updated || undefined, options: undefined, terminal: false, open: Boolean(updated),
      accepted: keys && !updated ? review?.version : undefined })
    if (updated) append('activity', 'The live deck changed. Review the marked conflicts.')
    else append('activity', keys ? 'Accepted selected changes.' : 'Discarded proposal.')
  } catch (error) { if (deckId === useChat.getState().deckId) append('error', message(error)) }
  finally { if (deckId === useChat.getState().deckId) useChat.setState({ busy: false }) }
}
