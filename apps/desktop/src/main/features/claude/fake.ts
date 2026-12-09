import { readFile } from 'node:fs/promises'
import { DeckDoc } from '@slidewright/core'
import { z } from 'zod'
import { atomicWrite, confined } from '../../files'
import type { ClaudeBackend, Emit, RunRequest } from './backend'

// An empty `from` writes `to` as the whole file, which can create it (for example blocks/<name>.js).
const script = z.array(z.object({ path: z.string(), from: z.string(), to: z.string() }))
const scriptedTurns = z.array(z.object({ contains: z.string(), edits: script.optional(), summary: z.string().optional() }))
export class FakeBackend implements ClaudeBackend {
  id = 'fake'
  constructor(private edits: z.infer<typeof script>, private turns: z.infer<typeof scriptedTurns> = []) {}
  static fromScript(json: string) {
    const value = JSON.parse(json)
    return Array.isArray(value) ? new FakeBackend(script.parse(value)) : new FakeBackend([], scriptedTurns.parse(value.turns))
  }
  async available() { return { ok: true, detail: 'Scripted test backend' } }
  async run(req: RunRequest, emit: Emit, signal: AbortSignal) {
    const turn = this.turns.find(t => req.prompt.includes(t.contains))
    if (!turn && req.prompt.includes('These are notes from a voice review.')) return voiceReview(req, emit)
    if (this.turns.length && !turn) throw new Error('No scripted turn matched the request.')
    for (const edit of turn?.edits ?? this.edits) {
      signal.throwIfAborted()
      emit({ type: 'activity', text: 'Editing ' + edit.path })
      if (!edit.from) { await atomicWrite(req.cwd, edit.path, edit.to); continue }
      const source = await readFile(await confined(req.cwd, edit.path), 'utf8')
      if (!source.includes(edit.from)) throw new Error('Scripted edit did not match.')
      await atomicWrite(req.cwd, edit.path, source.replace(edit.from, () => edit.to))
    }
    const summary = turn?.summary ?? 'Updated the requested content.'
    emit({ type: 'text', text: summary }); emit({ type: 'done' })
    return { summary }
  }
}

/** Voice review stand-in: prefixes the text of every element pinned by data-k with "Revised: ". */
async function voiceReview(req: RunRequest, emit: Emit) {
  const source = await readFile(await confined(req.cwd, 'slides.html'), 'utf8')
  const doc = DeckDoc.parse(source)
  const edits: number[] = []
  const lines = [...req.prompt.matchAll(/^Note (\d+) · .*\(id ([^)\s]+)\)\n(?:Said: .*\n?)((?:\[\d+\] .*\n?)*)/gm)].map(([, n, slide, pins]) => {
    const keys = [...pins!.matchAll(/ · data-k="([^"]+)" · /g)].map(m => m[1]!)
    const found = keys.flatMap(k => doc.element({ slide: slide!, k }) ?? [])
    const open = found.map(el => source.indexOf('>', el.range.start) + 1).filter(at => !/^<(img|video|br|hr|input)\b/i.test(source.slice(source.lastIndexOf('<', at), at)))
    edits.push(...open)
    return 'Note ' + n + (open.length ? ': done' : ': skipped - no keyed text element was clicked')
  })
  let next = source
  for (const at of [...new Set(edits)].sort((a, b) => b - a)) next = next.slice(0, at) + 'Revised: ' + next.slice(at)
  emit({ type: 'activity', text: 'Editing slides.html' })
  await atomicWrite(req.cwd, 'slides.html', next)
  const summary = 'Made the requested changes.\n' + lines.join('\n')
  emit({ type: 'text', text: summary }); emit({ type: 'done' })
  return { summary }
}
