import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DeckDoc, lintDeck } from '@slidewright/core'
import { z } from 'zod'
import type { Brief, BuiltSlide, OutlineItem } from '../../../shared/claude'
import { DeckSession } from '../../session'
import { themeEntries, themeFolder } from '../../dialects/slidewright'
import { atomicWrite } from '../../files'
import { structured } from './insights'
import { template } from './prompt'
import { edit, prepare, runTurn, type Chat } from './turn'
import type { Emit } from './backend'
import type { Report } from './visual'
import { snapshotFiles } from './workcopy'

const text = z.string().trim().min(1)
const outlineSchema = z.array(z.object({ title: text, point: text, layout: text })).min(1)
const briefSchema = z.object({ topic: text, audience: z.string(), minutes: z.number().positive(), source: z.string(),
  theme: z.enum(['default', 'current']), files: z.array(z.object({ name: z.string().regex(/\.(pdf|md|html|txt)$/i), bytes: z.instanceof(Uint8Array) })) })
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export async function draftSession(raw: Brief, templates: string, current: () => DeckSession) {
  const brief = briefSchema.parse(raw)
  if (brief.theme === 'current' && current().dialect.id !== 'slidewright') throw new Error('New decks use a Slidewright theme.')
  const dir = await mkdtemp(join(tmpdir(), 'slidewright-outline-'))
  try {
    const theme = brief.theme === 'current' ? themeFolder(await current().files.read('deck.json')) : 'default'
    if (theme !== 'default') {
      const session = current()
      for (const path of await themeEntries(session.files, theme)) {
        if (await session.files.exists(path)) await atomicWrite(dir, path, Buffer.from(await session.files.readBytes(path)))
      }
    }
    await atomicWrite(dir, 'deck.json', JSON.stringify({ format: 'slidewright/1', title: brief.topic, theme, durationMinutes: brief.minutes }, null, 2) + '\n')
    await atomicWrite(dir, 'slides.html', '')
    return await DeckSession.open(dir, { templates })
  } catch (error) { await rm(dir, { recursive: true, force: true }); throw error }
}

export async function outlineFor(session: DeckSession, chat: Chat, brief: Brief, signal: AbortSignal, emit: Emit) {
  const docs = brief.files.filter(f => /\.pdf$/i.test(f.name)).map(f => ({ name: basename(f.name), bytes: Buffer.from(f.bytes) }))
  const sources = brief.files.filter(f => !/\.pdf$/i.test(f.name)).map(f => basename(f.name) + '\n' + Buffer.from(f.bytes).toString())
  const description = JSON.stringify({ topic: brief.topic, audience: brief.audience, minutes: brief.minutes, source: brief.source, sources })
  const req = await prepare(session, chat, { kind: 'deck' }, template('outline', { brief: description }), signal, emit)
  const result = await runTurn(chat, { ...req, documents: docs }, signal, emit, true)
  return { outline: structured(outlineSchema, result), description, docs }
}

export async function buildOutline(session: DeckSession, chat: Chat, raw: OutlineItem[], description: string, signal: AbortSignal, emit: Emit) {
  const outline = outlineSchema.parse(raw)
  let source = ''
  const built: BuiltSlide[] = []
  for (const [index, item] of outline.entries()) {
    signal.throwIfAborted()
    const id = 'slide-' + (index + 1)
    const layoutClass = /^[a-z][a-z0-9-]*$/.test(item.layout) ? ' ' + item.layout : ''
    const placeholder = '<section class="slide' + layoutClass + '" data-id="' + id + '" data-title="' + escape(item.title) + '">\n  <h2 data-k="title">' +
      escape(item.title) + '</h2>\n  <p data-k="point">' + escape(item.point) + '</p>\n</section>\n'
    await atomicWrite(chat.work.dir, 'slides.html', source + placeholder)
    emit({ type: 'activity', text: 'Building slide ' + (index + 1) + ' of ' + outline.length })
    const review = await edit(session, chat, template('build', { id, brief: description, outline: JSON.stringify(outline) }),
      { kind: 'slides', ids: [id] }, signal, emit, undefined, doc => {
        const issues: Report[] = []
        const generated = doc.slide(id)
        if (!generated) issues.push({ slide: id, severity: 'error', message: 'Build the approved slide with its original id.' })
        if (!generated?.notes) issues.push({ slide: id, severity: 'error', message: 'Speaker notes are missing.' })
        let section = generated ? doc.slideHtml(id) : placeholder.trimEnd()
        if (generated && generated.title !== item.title) {
          section = DeckDoc.parse(section).apply({ type: 'setSlideAttr', id, name: 'data-title', value: item.title }).doc.source
        }
        return { source: source + section + '\n', issues }
      })
    source = chat.proposal!.after.source
    const slide = { id, title: item.title, deck: session.id, work: chat.work.id, version: review.version, problems: review.problems ?? [] }
    built.push(slide)
    emit({ type: 'built', slide })
  }
  return built
}

export async function saveNewFolder(path: string, files: Map<string, Buffer>, dialect?: import('../../../shared/dialect').Dialect) {
  const source = snapshotFiles(files)
  const deck = dialect && await dialect.open(source, { path })
  const errors = (deck ? await deck.lint?.(await deck.slides.read()) ?? [] : await lintDeck(source)).filter(issue => issue.severity === 'error')
  if (errors.length) throw new Error(errors.map(e => e.message).join('\n'))
  await mkdir(path) // Never merge with, or overwrite, an existing destination.
  try {
    for (const [name, bytes] of files) await atomicWrite(path, name, bytes)
    await atomicWrite(path, '.gitignore', '.slidewright/\n')
  } catch (error) { await rm(path, { recursive: true, force: true }); throw error }
}
