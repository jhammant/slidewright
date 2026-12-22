/**
 * Record talk: what the Slides window records and how far it has got. Main owns one recording per
 * presentation and drives it from the page's reports; the Presenter shows its phase and time.
 */
export type RecordingPhase = 'starting' | 'recording' | 'paused' | 'stopping' | 'stopped' | 'interrupted' | 'failed'
export interface RecordingState {
  phase: RecordingPhase
  /** Recorded time before `since`, in milliseconds. */
  recordedMs: number
  /** When the current stretch of recording began, or null while not recording. */
  since: number | null
  error?: string
}
/** The page reports started, paused, resumed, stopped and failed. Main adds stop (asked) and interrupted (the page went away). */
export type RecordingEvent = { type: 'started' | 'paused' | 'resumed' | 'stop' | 'stopped' | 'interrupted' } |
  { type: 'failed'; message: string }
export interface RecordingSettings { microphone?: string; height: 720 | 1080 }
/** What the Presenter receives. `at` is when main took the snapshot, so the time keeps running between updates. */
export interface RecordingStatus { phase: RecordingPhase; recordedMs: number; running: boolean; at: number; error?: string }

export const recordingFps = 30
export const fragmentMs = 1000
export const recordingHeights = [1080, 720] as const

export function startRecording(): RecordingState {
  return { phase: 'starting', recordedMs: 0, since: null }
}

/** True while the page may still send video: the recording has not ended one way or another. */
export function recordingOpen(state: RecordingState | undefined) {
  return !!state && ['starting', 'recording', 'paused', 'stopping'].includes(state.phase)
}

export function recordedMs(state: RecordingState, now: number) {
  return state.recordedMs + (state.since === null ? 0 : Math.max(0, now - state.since))
}

function settle(state: RecordingState, now: number): RecordingState {
  return { ...state, recordedMs: recordedMs(state, now), since: null }
}

/** Events that do not apply in the current phase leave the state unchanged. */
export function reduceRecording(state: RecordingState, event: RecordingEvent, now: number): RecordingState {
  if (!recordingOpen(state)) return state
  switch (event.type) {
    case 'started': return state.phase === 'starting' ? { ...state, phase: 'recording', since: now } : state
    case 'paused': return state.phase === 'recording' ? { ...settle(state, now), phase: 'paused' } : state
    case 'resumed': return state.phase === 'paused' ? { ...state, phase: 'recording', since: now } : state
    case 'stop': return state.phase === 'stopping' ? state : { ...settle(state, now), phase: 'stopping' }
    case 'stopped': return { ...settle(state, now), phase: 'stopped' }
    case 'interrupted': return { ...settle(state, now), phase: 'interrupted' }
    case 'failed': return { ...settle(state, now), phase: 'failed', error: event.message }
  }
}

export function recordingStatus(state: RecordingState, now: number): RecordingStatus {
  return { phase: state.phase, recordedMs: recordedMs(state, now), running: state.since !== null, at: now,
    ...(state.error && { error: state.error }) }
}

/** The output picture: the chosen height, the deck's shape, both sides even as H.264 needs. */
export function recordingSize(deck: { width: number; height: number }, height: number) {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
  return { width: even(height * deck.width / deck.height), height: even(height) }
}

/** `<deck title> - talk.mp4`, with characters that file systems refuse replaced. */
export function talkFileName(title: string) {
  const safe = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120).trim()
  return (safe || 'Untitled deck') + ' - talk.mp4'
}

/** Recordings kept in the deck's .slidewright folder: `talk-<UTC stamp>.mp4`. */
export function keptTalkName(date: Date) {
  return 'talk-' + date.toISOString().slice(0, 19).replace(/:/g, '-') + '.mp4'
}

/** The time a kept recording was started, read back from its name. */
export function keptTalkDate(name: string) {
  const match = /^talk-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.mp4$/.exec(name)
  return match ? new Date(match[1] + 'T' + match[2] + ':' + match[3] + ':' + match[4] + 'Z') : undefined
}

export function stopwatch(ms: number) {
  const seconds = Math.floor(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  const rest = Math.floor(seconds / 60) % 60 + ':' + String(seconds % 60).padStart(2, '0')
  return hours ? hours + ':' + rest.padStart(5, '0') : rest
}
