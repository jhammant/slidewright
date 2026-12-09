import { DeckDoc, excludeFromRoute, parseManifest, updateRoute } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { z } from 'zod'
import { atomicWrite } from '../../files'
import { validateRoutes } from '../../dialects/loader'
import type { DeckSession } from '../../session'
import type { Emit } from './backend'
import { structured } from './insights'
import { template } from './prompt'
import { checkEdit, prepare, runTurn, type Chat } from './turn'
import { readWorkingFiles } from './workcopy'

export async function shorterCut(session: DeckSession, chat: Chat, minutes: number, request: string, signal: AbortSignal, emit: Emit) {
  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('Enter a positive number of minutes.')
  const files = await readWorkingFiles(chat.work)
  // A plug-in deck reads and writes its route list and slides through its own adapter on the working copy.
  const plugin = session.deck.routes && await session.openCopy(nodeFiles(chat.work.dir), chat.work.dir)
  const json = plugin ? '' : files.get('deck.json')!.toString()
  const routes = plugin ? validateRoutes(await plugin.routes!.read()) : parseManifest(json).routes ?? []
  let doc = DeckDoc.parse(plugin ? await plugin.slides.read() : files.get('slides.html')!.toString())
  const req = await prepare(session, chat, { kind: 'deck' }, template('shorter', { detail: String(minutes) }) + '\nSpeaker request: ' + request, signal, emit)
  const answer = await runTurn(chat, req, signal, emit, true)
  const text = z.string().trim().min(1)
  const cut = structured(z.object({ title: text, omit: z.array(z.object({ id: text, reason: text })) }), answer)
  const current = await readWorkingFiles(chat.work)
  if (current.size !== files.size || [...files].some(([key, bytes]) => !current.get(key)?.equals(bytes))) {
    throw new Error('The shorter-cut proposal must contain only a route selection.')
  }
  const visible = doc.slides().filter(s => !s.hidden)
  const omitted = new Set(cut.omit.map(item => item.id))
  if (omitted.size !== cut.omit.length || cut.omit.some(item => !visible.some(s => s.id === item.id)) ||
      visible.every(s => omitted.has(s.id))) throw new Error('The proposed route needs a valid selection of slides.')
  const base = 'cut-' + String(minutes).replace(/[^0-9a-z-]/g, '-')
  let id = base
  for (let i = 2; routes.some(r => r.id === id); i++) id = base + '-' + i
  for (const slide of visible) if (omitted.has(slide.id)) doc = doc.apply(excludeFromRoute(slide, id, true)).doc
  const route = { id, title: cut.title, targetMinutes: minutes }
  if (plugin) {
    await plugin.slides.write(doc.source)
    await plugin.routes!.write([...routes, route])
  } else {
    await atomicWrite(chat.work.dir, 'deck.json', updateRoute(json, id, route))
    await atomicWrite(chat.work.dir, 'slides.html', doc.source)
  }
  const review = await checkEdit(session, chat, req, signal, emit, undefined, false)
  for (const part of review.parts) {
    const omission = cut.omit.find(item => item.id === part.slide)
    if (omission) part.description = 'Leave out · ' + omission.reason
  }
  return review
}
