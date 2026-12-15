import { create } from 'zustand'
import type { ElementRef } from '@slidewright/core'
import { actionUnavailable, type NoteOutcome } from '../../../shared/claude'
import type { FromAgent, ToAgent } from '../../../shared/agent-protocol'
import type { VoiceEvent, VoiceState } from '../../../shared/voice'
import { saveUiValue } from '../../../shared/ui-storage'
import { buildNotes, notesMarkdown, sessionPins, type Pin, type VoiceNote } from '../../../shared/voice-review'
import { sendToAgent } from '../../agent'
import { finishEdits } from '../../drafts'
import { append, resetChat, useChat } from '../../panels/claude/chat'
import { atStep, selection, shownStep, useEditor } from '../../store'

export const localeKey = 'slidewright.voice.locale'
const microphoneKey = 'slidewright.voice.microphone'

/** A microphone by device id. Its name is kept so the panel can say when it is not connected. */
export interface Microphone { id: string; name: string }

/** The chosen microphone, or undefined for the system default. */
export function savedMicrophone(): Microphone | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(microphoneKey) ?? 'null')
    if (value && typeof value === 'object' && 'id' in value && 'name' in value &&
        typeof value.id === 'string' && value.id && typeof value.name === 'string') return { id: value.id, name: value.name }
  } catch { /* an unreadable choice means the system default */ }
  return undefined
}
export function saveMicrophone(choice: Microphone | null) {
  saveUiValue(microphoneKey, choice && JSON.stringify(choice))
}

interface VoiceStore {
  deck: string
  state: VoiceState | null
  partial: string
  level: number
  /** When this stretch of listening began, for the elapsed time. */
  since?: number
  /** When typing into the note field began, so clicks made just before typing attach to it. */
  typing?: number
  focus?: number
  confirming: boolean
  /** The proposal made from these notes, and what Claude said it did with each note. */
  proposal?: string
  outcomes: NoteOutcome[]
}
const initial: VoiceStore = { deck: '', state: null, partial: '', level: 0, confirming: false, outcomes: [] }
export const useVoice = create<VoiceStore>(() => initial)

const api = () => window.slidewright
const message = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
const report = (error: unknown) => useEditor.setState({ notice: message(error) })
const run = (work: () => Promise<unknown>) => { void work().catch(report) }

export const capturing = (state: VoiceState | null) => !!state && ['starting', 'listening', 'paused'].includes(state.phase)
export const reviewOpen = (state: VoiceState | null) => !!state && state.phase !== 'draft'
export const currentNotes = (state: VoiceState | null) => state ? buildNotes(state.session) : []
const wordCount = (notes: VoiceNote[]) => notes.reduce((n, note) => n + note.text.replace(/\[\d+\]/g, '').split(/\s+/).filter(Boolean).length, 0)

export function receiveVoice(event: VoiceEvent) {
  if (event.deck !== useVoice.getState().deck) return
  if ('state' in event) {
    const listening = event.state?.phase === 'listening' || event.state?.phase === 'starting'
    useVoice.setState(s => ({ state: event.state, ...(!capturing(event.state) && { partial: '', level: 0 }),
      ...(event.state?.phase !== s.state?.phase && { confirming: false }),
      since: listening ? s.since ?? Date.now() : event.state?.phase === 'paused' ? s.since : undefined,
      ...(!event.state && { outcomes: [], proposal: undefined, focus: undefined }) }))
    return
  }
  const speech = event.speech
  if (speech.type === 'partial') useVoice.setState({ partial: speech.text })
  else if (speech.type === 'final' || speech.type === 'stopped' || speech.type === 'error') useVoice.setState({ partial: '', level: 0 })
  else if (speech.type === 'level') useVoice.setState({ level: speech.rms })
}

/** Loads the review, or the saved draft, of the deck this window shows. */
export function loadVoice(deck: string) {
  useVoice.setState({ ...initial, deck }, true)
  if (!deck || !api().voiceLoad) return
  run(async () => {
    const state = await api().voiceLoad()
    if (useVoice.getState().deck === deck) useVoice.setState({ state })
  })
}

function where() {
  const state = useEditor.getState()
  if (!state.active) throw new Error('Choose a slide first.')
  return { slide: state.active, step: shownStep(state) }
}

export async function startVoice() {
  await finishEdits()
  useEditor.setState({ tab: 'claude', inspector: true, sorter: false, element: null })
  useVoice.setState({ since: undefined, outcomes: [] })
  await api().voiceStart(where(), localStorage.getItem(localeKey) ?? undefined, savedMicrophone()?.id)
}

export function toggleVoice() {
  // With the chat in front of an open review, the button first brings the review back.
  if (reviewOpen(useVoice.getState().state) && useChat.getState().voiceAside) { useChat.setState({ voiceAside: false }); return }
  useChat.setState({ voiceAside: false })
  return capturing(useVoice.getState().state) ? api().voiceStop() : startVoice()
}

export const voiceActions = {
  pause: () => run(() => api().voicePause()),
  resume: () => run(() => api().voiceResume()),
  /** Saves the choice and switches the review to it at once. */
  microphone(choice: Microphone | null) {
    saveMicrophone(choice)
    run(() => api().voiceMicrophone(choice?.id ?? null))
  },
  done: () => run(() => api().voiceStop()),
  keepTalking: () => run(startVoice),
  continueDraft: () => run(() => api().voiceContinue()),
  discard: () => run(() => api().voiceDiscard()),
  cancel() {
    if (wordCount(currentNotes(useVoice.getState().state)) > 5) useVoice.setState({ confirming: true })
    else voiceActions.discard()
  },
  type(text: string) {
    const startedAt = useVoice.getState().typing
    useVoice.setState({ typing: undefined })
    run(() => api().voiceType(text, startedAt))
  },
  unpin: (n: number) => run(() => api().voiceUnpin(n)),
  edit: (id: string, text: string) => run(() => api().voiceEdit({ type: 'text', id, text })),
  merge: (id: string) => run(() => api().voiceEdit({ type: 'merge', id })),
  remove: (id: string) => run(() => api().voiceEdit({ type: 'delete', id })),
  /** Shows the slide and step of a pin and rings its badge. */
  reveal(pin: Pin) {
    if (!useEditor.getState().deck?.patch.order.includes(pin.slide)) return
    // One update, so following a pin records one visit.
    useEditor.setState(s => { const chosen = { ...s, ...selection(s, pin.slide) }; return { ...chosen, ...atStep(chosen, pin.step) } })
    useVoice.setState({ focus: pin.n })
  },
  copy() {
    const { deck } = useEditor.getState()
    const notes = useVoice.getState().state?.session.saved ?? []
    if (!deck) return
    run(async () => {
      await api().copyId(notesMarkdown(notes, deck))
      useEditor.setState({ notice: 'Copied the notes as Markdown.' })
    })
  },
  handoff() {
    const { deck } = useEditor.getState()
    const notes = useVoice.getState().state?.session.saved ?? []
    if (!deck || useChat.getState().busy) return
    run(async () => {
      await finishEdits()
      useChat.setState({ busy: true })
      try {
        await api().claudeHandoff(deck.id, 'Make the changes asked for in these voice review notes.\n\n' + notesMarkdown(notes, deck), { kind: 'deck' })
        if (deck.id === useEditor.getState().deck?.id) useChat.setState({ terminal: true, open: true })
      } finally { if (deck.id === useEditor.getState().deck?.id) useChat.setState({ busy: false }) }
    })
  }
}

/** One Claude turn for every note, through the usual proposal review. */
export async function makeChanges() {
  const { deck, active, step, allSteps } = useEditor.getState()
  const notes = useVoice.getState().state?.session.saved ?? []
  if (!deck || !notes.length) return
  const reason = actionUnavailable(deck, { kind: 'deck' }, 'voice-review')
  if (reason) { useEditor.setState({ notice: reason }); return }
  resetChat(deck.id)
  if (useChat.getState().busy) return
  useChat.setState({ busy: true, open: true, pinned: { kind: 'deck' }, scope: 'deck' })
  useVoice.setState({ outcomes: [], proposal: undefined })
  append('user', 'Make these changes · ' + notes.length + (notes.length === 1 ? ' note' : ' notes'))
  try {
    await finishEdits()
    const review = await api().claudeAsk(deck.id, JSON.stringify({ notes }), { kind: 'deck' }, { active, step, allSteps }, 'voice-review')
    if (deck.id !== useChat.getState().deckId) return
    useChat.setState({ review })
    useVoice.setState({ proposal: review.version, outcomes: review.outcomes ?? [] })
  } catch (error) { if (deck.id === useChat.getState().deckId) append('error', message(error)) }
  finally { if (deck.id === useChat.getState().deckId) useChat.setState({ busy: false }) }
}

/** Accepting the proposal clears the notes Claude did. Skipped notes stay to be reworded and sent again. */
useChat.subscribe(chat => {
  const { proposal, outcomes, state } = useVoice.getState()
  if (!proposal || chat.review?.version === proposal) return
  useVoice.setState({ proposal: undefined })
  if (chat.accepted !== proposal || !state) return
  const done = new Set(outcomes.filter(o => o.done).map(o => o.note))
  const left = state.session.saved.filter(note => !done.has(note.id))
  useVoice.setState({ outcomes: outcomes.filter(o => !o.done) })
  if (!left.length) { voiceActions.discard(); return }
  run(async () => { for (const id of done) await api().voiceEdit({ type: 'delete', id }) })
})

/** What the canvas needs: pointing while capturing, and the badges while a review is open. */
export function voiceAgentMessages(): ToAgent[] {
  const { state, focus } = useVoice.getState()
  const pins = reviewOpen(state) ? sessionPins(state!.session).map(({ n, slide, ref, point }) => ({ n, slide, ref, point })) : []
  return [{ type: 'pointing', value: capturing(state) }, { type: 'pins', pins, focus }]
}
let sent = ''
useVoice.subscribe(() => {
  const messages = voiceAgentMessages()
  const key = JSON.stringify(messages)
  if (key !== sent) { sent = key; messages.forEach(sendToAgent) }
})

/** A click while pointing. The Stage has already checked the reference belongs to the active slide. */
export function receivePin(msg: Extract<FromAgent, { type: 'pin' | 'unpin' }>, validRef: (ref: ElementRef) => boolean) {
  if (msg.type === 'unpin') {
    if (Number.isSafeInteger(msg.n) && msg.n > 0) voiceActions.unpin(msg.n)
    return
  }
  const state = useVoice.getState().state
  if (!capturing(state) || typeof msg.label !== 'string' || !msg.point || ![msg.point.x, msg.point.y].every(Number.isFinite) ||
      (msg.ref !== null && !validRef(msg.ref)) || (msg.tag !== undefined && typeof msg.tag !== 'string')) return
  const { slide, step } = where()
  run(() => api().voicePin({ slide, step, label: msg.label.slice(0, 200), point: msg.point,
    ...(msg.ref && { ref: msg.ref }), ...(msg.tag && { tag: msg.tag.slice(0, 40) }) }))
}

/** Every slide and step change while capturing is a visit, whatever route is showing. */
useEditor.subscribe((s, prev) => {
  if (!s.active || !capturing(useVoice.getState().state) || (s.active === prev.active && shownStep(s) === shownStep(prev))) return
  run(() => api().voiceVisit({ slide: s.active!, step: shownStep(s) }))
})
