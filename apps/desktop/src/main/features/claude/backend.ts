import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages'
import type { ClaudeEvent, Scope } from '../../../shared/claude'

export interface Conversation { sessionId?: string; history: BetaMessageParam[] }
export interface RunRequest {
  cwd: string
  model: string
  system: string
  prompt: string
  scope: Scope
  images: { file: string; bytes: Buffer; html?: string }[]
  render?: (ids: string[]) => Promise<{ images: RunRequest['images']; issues: import('./visual').Report[] }>
  documents?: { name: string; bytes: Buffer }[]
  conversation: Conversation
}
export type Emit = (event: ClaudeEvent) => void
export interface RunResult { summary: string; sessionId?: string }
export interface ClaudeBackend {
  id: string
  available(): Promise<{ ok: boolean; detail: string }>
  run(request: RunRequest, onEvent: Emit, signal: AbortSignal): Promise<RunResult>
}
