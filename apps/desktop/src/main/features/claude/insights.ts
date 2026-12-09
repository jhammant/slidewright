import { z } from 'zod'
import type { Finding, Insight } from '../../../shared/claude'
import type { DeckSession } from '../../session'
import { template } from './prompt'
import { prepare, runTurn, type Chat } from './turn'
import type { Emit } from './backend'
import { inspectSlides } from './visual'

export function structured<T>(schema: z.ZodType<T>, answer: string) {
  const text = answer.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, '')
  try { return schema.parse(JSON.parse(text)) } catch { throw new Error('Claude returned an incomplete or invalid structured response. Try the request again.') }
}

export async function insights(session: DeckSession, chat: Chat, kind: Insight['kind'], detail: string, signal: AbortSignal, emit: Emit): Promise<Insight> {
  const slides = session.state.slides
  const slide = z.string().refine(id => slides.some(s => s.id === id))
  const text = z.string().trim().min(1)
  const req = await prepare(session, chat, { kind: 'deck' }, template(kind, { detail }), signal, emit)
  const local: Finding[] = []
  if (kind === 'review') {
    const checked = await inspectSlides(session, chat.work, slides.map(s => s.id), signal)
    for (const issue of checked.allIssues) local.push({ slide: issue.slide || slides[0]?.id || '', kind: issue.message.includes('overflows') ? 'overflow' : 'lint',
      severity: issue.severity === 'error' ? 'high' : 'medium', reason: issue.message })
    for (const s of slides) if (!s.notes.trim()) local.push({ slide: s.id, kind: 'missing-notes', severity: 'low', reason: 'This slide has no speaker notes.' })
    req.prompt += '\nThe app has already reported these findings: ' + JSON.stringify(local)
  }
  const answer = await runTurn(chat, req, signal, emit, true)
  if (kind === 'questions') return { kind, questions: structured(z.array(z.object({ slide, question: text, answer: text })).length(10), answer) }
  const findings = structured(z.array(z.object({ slide, kind: text, reason: text, severity: z.enum(['high', 'medium', 'low']) })), answer)
  return { kind, findings: [...local, ...findings].sort((a, b) => slides.findIndex(s => s.id === a.slide) - slides.findIndex(s => s.id === b.slide)) }
}
