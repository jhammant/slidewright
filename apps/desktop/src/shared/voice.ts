import type { SpeechEvent, speechAvailability, speechLocales } from '../main/features/voice/speech'
import type { Pin, Visit, VoiceSession } from './voice-review'

/**
 * starting: the speech helper is getting ready. listening and paused: clicks pin.
 * notes: talking has finished and the notes can be edited. draft: a saved review found when the deck opened.
 */
export type VoicePhase = 'starting' | 'listening' | 'paused' | 'notes' | 'draft'
/** Why the review is in typed mode. */
export type SpeechProblem = Extract<SpeechEvent, { type: 'error' }>['code'] | 'missing' | 'needs-macos-26' | 'unsupported-device'
export interface VoiceState { session: VoiceSession; phase: VoicePhase; problem?: SpeechProblem; progress?: number }
export type VoiceEvent = { deck: string } & ({ state: VoiceState | null } | { speech: SpeechEvent })
export type NoteEdit = { type: 'text'; id: string; text: string } | { type: 'merge' | 'delete'; id: string }
export type Where = Omit<Visit, 'at'>
export type PinTarget = Omit<Pin, 'n' | 'at'>

export interface VoiceRequests {
  /** Starts a review, or carries on talking after Done or from a draft. */
  voiceStart(where: Where, locale?: string): Promise<void>
  voicePause(): Promise<void>
  voiceResume(): Promise<void>
  /** Done: stops listening and turns what was said into notes. */
  voiceStop(): Promise<void>
  /** A typed note. Typing began at `startedAt`, Unix epoch milliseconds. */
  voiceType(text: string, startedAt?: number): Promise<void>
  voiceVisit(where: Where): Promise<void>
  voicePin(target: PinTarget): Promise<void>
  voiceUnpin(n: number): Promise<void>
  voiceEdit(edit: NoteEdit): Promise<void>
  /** The review, from memory or from the saved draft of this deck. */
  voiceLoad(): Promise<VoiceState | null>
  /** Opens a saved draft as notes. */
  voiceContinue(): Promise<void>
  /** Stops listening, deletes the draft and closes the review. */
  voiceDiscard(): Promise<void>
  voiceAvailability: typeof speechAvailability
  voiceLocales: typeof speechLocales
  voicePrivacy(kind: 'microphone' | 'speech'): Promise<void>
}
