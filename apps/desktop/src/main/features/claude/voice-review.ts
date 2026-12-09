import { DeckDoc } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { z } from 'zod'
import type { NoteOutcome, Review } from '../../../shared/claude'
import type { Pin, VoiceNote } from '../../../shared/voice-review'
import type { DeckSession } from '../../session'
import type { Emit } from './backend'
import { renderSlides } from './preview'
import { template } from './prompt'
import { checkEdit, prepare, runTurn, type Chat } from './turn'

const text = z.string().max(5000)
const pin = z.object({
  n: z.int().positive(), at: z.number(), slide: z.string().min(1), step: z.int().nonnegative(), label: z.string().max(200),
  tag: z.string().max(40).optional(), point: z.object({ x: z.number(), y: z.number() }),
  ref: z.object({ slide: z.string(), k: z.string().optional(), path: z.array(z.int().nonnegative()).optional() }).optional()
})
const notes = z.object({ notes: z.array(z.object({ id: z.string().min(1), slide: z.string().min(1), text, pins: z.array(pin) })).min(1).max(300) })

/** The renderer sends the notes it shows, as JSON in the request. */
export function parseVoiceNotes(request: string): VoiceNote[] {
  try { return notes.parse(JSON.parse(request)).notes }
  catch { throw new Error('Add a note before asking for changes.') }
}

function where(pin: Pin, doc: DeckDoc, size: { width: number; height: number }) {
  const point = 'point ' + Math.round(pin.point.x) + ', ' + Math.round(pin.point.y) + ' of ' + size.width + ' × ' + size.height
  if (!pin.ref) return 'no element there, ' + point
  if (pin.ref.k !== undefined) return 'data-k="' + pin.ref.k + '"'
  const el = doc.element(pin.ref)
  if (!el) return 'the element has changed since the click; use the label and the ' + point
  const opening = doc.source.slice(el.range.start, Math.min(el.range.end, doc.source.indexOf('>', el.range.start) + 1))
  const words = el.text.split(/\s+/).filter(Boolean).slice(0, 8).join(' ')
  return '<' + el.tag + '> at position ' + (el.ref.path ?? []).map(i => i + 1).join('.') + ' in the slide, opening tag ' +
    (opening.length > 200 ? opening.slice(0, 199) + '…' : opening) + (words ? ', starting “' + words + '”' : '')
}

/** One block per note: the slide, what was said with its [n] markers, and how to find every clicked element. */
export function describeNotes(list: VoiceNote[], doc: DeckDoc, size: { width: number; height: number }) {
  const slides = doc.slides()
  return list.map((note, i) => {
    const slide = slides.find(s => s.id === note.slide)
    const heading = slide ? 'slide ' + (slide.index + 1) + ' “' + slide.title + '”' : 'a slide that no longer exists'
    return ['Note ' + (i + 1) + ' · ' + heading + ' (id ' + note.slide + ')',
      'Said: ' + (note.text.trim() || '(nothing, only clicks)'),
      ...note.pins.map(p => '[' + p.n + '] ' + p.label + ' · ' + where(p, doc, size) + ' · step ' + p.step)].join('\n')
  }).join('\n\n')
}

/** Claude ends with one line per note. A note it did not report on stays in the list. */
export function parseOutcomes(summary: string, list: VoiceNote[]): NoteOutcome[] {
  const said = new Map<number, { done: boolean; reason: string }>()
  for (const match of summary.matchAll(/^[ \t*_-]*Note (\d+)[*_]*[ \t]*:[*_ \t]*(done|skipped)\b[*_]*[ \t]*[-–—:,]?[ \t]*(.*)$/gim)) {
    said.set(Number(match[1]), { done: match[2]!.toLowerCase() === 'done', reason: match[3]!.trim() })
  }
  return list.map((note, i) => ({ note: note.id, ...said.get(i + 1) ?? { done: false, reason: 'Claude did not report on this note.' } }))
}

/**
 * The whole deck is in scope so that a note such as "make every heading sentence case" can be
 * done, with a contact sheet of the deck and a full-size picture of every slide that has a note.
 */
export async function voiceReviewTurn(session: DeckSession, chat: Chat, list: VoiceNote[], signal: AbortSignal, emit: Emit): Promise<Review> {
  const adapter = await session.openCopy(nodeFiles(chat.work.dir), chat.work.dir)
  const doc = DeckDoc.parse(await adapter.slides.read())
  const req = await prepare(session, chat, { kind: 'deck' }, template('voice-review', { notes: describeNotes(list, doc, adapter.size) }), signal, emit)
  const ids = [...new Set(list.map(n => n.slide))].filter(id => doc.slide(id))
  const shots = await renderSlides(session, chat.work, ids, signal)
  req.images.push(...shots.map(shot => ({ ...shot, file: 'shots/' + shot.file })))
  emit({ type: 'activity', text: 'Slides with notes · ' + shots.length + (shots.length === 1 ? ' image' : ' images') })
  const summary = await runTurn(chat, req, signal, emit)
  chat.documents = undefined
  const review = await checkEdit(session, chat, req, signal, emit)
  return { ...review, outcomes: parseOutcomes(summary, list) }
}
