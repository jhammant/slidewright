import type { ElementRef } from '@slidewright/core'
import { noRoutes, routesAvailable } from './routes'

export const models = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] as const
export interface Preferences { backend: 'auto' | 'claude-code' | 'api-key'; cliPath: string; model: string }
export interface ClaudeSettings extends Preferences { hasKey: boolean; detected: string; version: string }
/** Who pays for a Claude Code request: the user's Claude plan, an API key, or not reported. */
export type Billing = 'plan' | 'key' | 'unknown'
/** One line saying what a request cost. On a plan nothing is charged: the dollar figure is only its size at API prices. */
export function costLine(usd: number, billing: Billing) {
  const price = '$' + (usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2))
  if (billing === 'plan') return 'Included in your Claude plan: no charge. (' + price + ' at API prices.)'
  if (billing === 'key') return price + ', charged to your API key.'
  return 'About ' + price + ' at API prices.'
}
export type Scope = { kind: 'deck' } | { kind: 'slides'; ids: string[] } | { kind: 'element'; ref: ElementRef }
export interface SlideView { active: string | null; step: number; allSteps: boolean }
export type ClaudeEvent = { type: 'copySaved'; version: string; path: string }
  | { type: 'activity' | 'text' | 'error'; text: string }
  | { type: 'usage'; input: number; output: number } | { type: 'cost'; usd: number; billing: Billing } | { type: 'done' } | { type: 'option'; option: Option } | { type: 'built'; slide: BuiltSlide }
export interface Part {
  key: string
  title: string
  slide?: string
  description: string
  before?: string
  after?: string
  conflict?: string // fingerprint of the live version which needs approval
}
/** What Claude said it did with one voice review note. */
export interface NoteOutcome { note: string; done: boolean; reason: string }
export interface Review {
  id: string
  version: string
  problems?: string[]
  copy?: string
  parts: Part[]
  previews: string[]
  outcomes?: NoteOutcome[]
}
export interface ClaudeRequests {
  claudeSettings(): Promise<ClaudeSettings>
  claudeConfigure(settings: Preferences, key?: string | null): Promise<ClaudeSettings>
  claudeTest(path: string): Promise<{ detected: string; version: string }>
  claudeAsk(deckId: string, prompt: string, scope: Scope, view?: SlideView, action?: string): Promise<Review>
  claudeContext(id: string, active: string | null, ref: ElementRef | null): Promise<void>
  claudeOptions(id: string, scope: Scope, like?: string): Promise<Option[]>
  claudeDiscardOptions(id: string): Promise<void>
  claudePick(id: string, version: string): Promise<Review>
  claudeInspect(id: string, kind: Insight['kind'], detail: string): Promise<Insight>
  claudeSaveQuestions(id: string): Promise<void>
  claudeOutline(brief: Brief): Promise<OutlineItem[]>
  claudeBuild(outline: OutlineItem[]): Promise<BuiltSlide[]>
  claudeSaveCopy(id: string, version: string): Promise<string | null>
  claudeCancelCreate(): Promise<void>
  claudeStop(deckId: string): Promise<void>
  claudeDiscard(deckId: string): Promise<void>
  claudeAccept(deckId: string, version: string, keys: string[], overrides: Record<string, string>): Promise<Review | null>
  claudeReviewTerminal(id: string): Promise<Review>
  claudeHandoff(deckId: string, prompt: string, scope: Scope): Promise<void>
}

export interface Finding { slide: string; kind: string; severity: 'high' | 'medium' | 'low'; reason: string }
export interface Question { slide: string; question: string; answer: string }
export interface OutlineItem { title: string; point: string; layout: string }
export interface Brief { topic: string; audience: string; minutes: number; source: string; theme: 'default' | 'current'
  files: { name: string; bytes: Uint8Array }[] }
export interface Option { label: string; review: Review }
export interface BuiltSlide { id: string; title: string; work: string; version: string; deck: string; problems: string[] }
export type Insight = { kind: 'review'; findings: Finding[] } | { kind: 'questions'; questions: Question[] }

export const cutDuration = /\b(\d+(?:\.\d+)?)[ -]*(?:minutes?|mins?)\s+cut\b/i

export function cutMinutes(request: string) {
  const match = cutDuration.exec(request) ?? /\b(\d+(?:\.\d+)?)\s*[- ]?\s*(?:minutes?|mins?)\b/i.exec(request)
  return match ? Number(match[1]) : Number(request.trim())
}

/** Prompt shortcuts request a specific write, so enforce the same dialect policy as the inspector. */
export function actionUnavailable(deck: import('./ipc').DeckState | null, scope: Scope, action?: string) {
  if (action === 'rebuild-pdf' && scope.kind !== 'deck' && (scope.kind !== 'slides' || scope.ids.length !== 1 ||
    !deck?.slides.some(slide => slide.id === scope.ids[0] && slide.classes.includes('pdf-page')))) return 'Select one imported PDF page.'
  const caps = deck?.dialect
  if (action === 'shorter' && !routesAvailable(deck)) return noRoutes
  if ((action === 'block' || action === 'change-block') && caps?.id !== 'slidewright') return 'Interactive blocks require a Slidewright deck.'
  if (action === 'block' && (scope.kind !== 'slides' || scope.ids.length !== 1)) return 'Choose one slide for the block.'
  if (action === 'change-block' && scope.kind !== 'element') return 'Select the block to change.'
  if (action === 'add' && (scope.kind === 'deck' || (scope.kind === 'slides' && scope.ids.length !== 1))) return 'Choose one slide to add to.'
  if (!caps) return
  if (!caps.copy) return 'This dialect cannot make a Claude working copy.'
  if (action === 'notes' && !caps.writeNotes) return 'Speaker notes are read-only for this dialect.'
  const ids = scope.kind === 'element' ? [scope.ref.slide] : scope.kind === 'slides' ? scope.ids : deck.slides.map(s => s.id)
  if (action === 'steps' && ids.some(id => !caps.editableSteps.includes(id))) return 'This slide has scripted steps.'
}
