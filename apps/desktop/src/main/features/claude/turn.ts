import { DeckDoc } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import type { Review, Scope, SlideView } from '../../../shared/claude'
import { atomicWrite } from '../../files'
import type { DeckSession } from '../../session'
import type { ClaudeBackend, Conversation, Emit, RunRequest } from './backend'
import { scopePrompt, template } from './prompt'
import { Proposal } from './proposal'
import { inspectSlides, scopeImages, watchShots, type Report } from './visual'
import { smokeBlocks } from './preview'
import { readWorkingFiles, type Workcopy } from './workcopy'

export interface Chat {
  work: Workcopy
  backend: ClaudeBackend
  model: string
  first: string
  system: string
  conversation: Conversation
  proposal?: Proposal
  problems?: string[]
  documents?: RunRequest['documents']
  copy?: string
}

export async function runTurn(chat: Chat, req: RunRequest, signal: AbortSignal, emit: Emit, structured = false) {
  const stopWatcher = chat.backend.id === 'claude-code' && req.render ? await watchShots(req.cwd, req.render) : undefined
  try {
    signal.throwIfAborted()
    let wrote = false
    const result = await chat.backend.run(req, e => {
      if (e.type === 'text') { wrote = true; if (structured) return }
      if (e.type !== 'done') emit(e)
    }, signal)
    signal.throwIfAborted()
    if (!structured && !wrote && result.summary) emit({ type: 'text', text: result.summary })
    return result.summary
  } finally { await stopWatcher?.() }
}

export async function prepare(session: DeckSession, chat: Chat, scope: Scope, request: string,
  signal: AbortSignal, emit: Emit, view?: SlideView): Promise<RunRequest> {
  const files = nodeFiles(chat.work.dir)
  const adapter = await session.openCopy(files, chat.work.dir)
  const doc = DeckDoc.parse(await adapter.slides.read())
  const prompt = scopePrompt(doc, scope, request)
  let images: RunRequest['images']
  let renderProblem = ''
  try { images = await scopeImages(session, chat.work, doc, scope, signal, view) }
  catch (error) {
    signal.throwIfAborted()
    // Invalid working CSS or a broken manifest can itself be the requested fix.
    images = []
    renderProblem = 'Could not render the current scope. ' + (error as Error).message
    emit({ type: 'activity', text: renderProblem })
  }
  const label = scope.kind === 'deck' ? 'Whole deck' : scope.kind === 'element' ? 'Element on ' + scope.ref.slide : scope.ids.join(', ')
  emit({ type: 'activity', text: label + ' · ' + images.length + (images.length === 1 ? ' image' : ' images') })
  return { documents: chat.documents, cwd: chat.work.dir, conversation: chat.conversation, system: chat.system, model: chat.model, images, scope, prompt: [prompt, renderProblem].filter(Boolean).join('\n'),
    render: ids => inspectSlides(session, chat.work, ids, signal) }
}

/** Changed slides with interactive blocks run them once headlessly, as a check before review. */
async function tryBlocks(session: DeckSession, work: Chat['work'], proposal: Proposal, ids: string[], signal: AbortSignal): Promise<Report[]> {
  if (session.dialect.id !== 'slidewright') return []
  const slides = ids.filter(id => /\sdata-block\s*=/.test(proposal.after.slideHtml(id)))
  if (!slides.length) return []
  try { return (await smokeBlocks(session, work, slides, signal)).map(problem => ({ ...problem, severity: 'error' as const })) }
  catch (error) {
    signal.throwIfAborted()
    return [{ severity: 'error', message: 'Could not try the interactive blocks. ' + (error as Error).message }]
  }
}

// Creation owns the approved sequence. Each build turn can contribute just its one slide.
type DraftSlide = (candidate: DeckDoc) => { source: string; issues: Report[] }

export async function edit(session: DeckSession, chat: Chat, request: string, scope: Scope, signal: AbortSignal,
  emit: Emit, view?: SlideView, draftSlide?: DraftSlide) {
  const req = await prepare(session, chat, scope, request, signal, emit, view)
  await runTurn(chat, req, signal, emit)
  chat.documents = undefined
  return checkEdit(session, chat, req, signal, emit, draftSlide)
}

export async function checkEdit(session: DeckSession, chat: Chat, req: RunRequest, signal: AbortSignal, emit: Emit,
  draftSlide?: DraftSlide, repair = true) {
  let repairError = ''
  for (let attempt = 0; ; attempt++) {
    emit({ type: 'activity', text: 'Checking the result…' })
    const next = await readWorkingFiles(chat.work)
    const draft = draftSlide?.(DeckDoc.parse(next.get('slides.html')?.toString() ?? ''))
    if (draft && draft.source !== next.get('slides.html')?.toString()) {
      await atomicWrite(chat.work.dir, 'slides.html', draft.source)
      next.set('slides.html', Buffer.from(draft.source))
    }
    const proposal = await Proposal.forDialect(chat.work, next)
    const review: Review = proposal.review(session.snapshot(), session.doc)
    const ids = review.previews.filter(id => proposal.after.slide(id))
    const checked = await inspectSlides(session, chat.work, ids, signal, true)
    const problems = checked.allIssues.filter(i => i.severity === 'error')
    problems.push(...await tryBlocks(session, chat.work, proposal, ids, signal))
    for (const slide of proposal.base.slides()) {
      if (!proposal.after.slide(slide.id)) problems.push({ severity: 'error', slide: slide.id, message: 'Original slide id is missing.' })
    }
    if (draft) problems.push(...draft.issues)
    review.problems = problems.map(i => (i.slide ? i.slide + ' · ' : '') + i.message)
    if (repairError) review.problems.push('Repair stopped: ' + repairError)
    if (!repair || !problems.length || attempt === 2 || repairError) {
      for (const image of checked.images) await atomicWrite(chat.work.root, 'previews/' + image.file, image.bytes)
      signal.throwIfAborted()
      chat.problems = review.problems
      chat.proposal = proposal
      return review
    }
    const overflow = problems.find(i => i.message.includes('overflows'))
    const slide = overflow?.slide && proposal.after.slide(overflow.slide)
    emit({ type: 'activity', text: slide ? 'Fixing overflow on slide ' + (slide.index + 1) + '…' : 'Repairing the proposal…' })
    const images = checked.images.filter(img => problems.some(i => !i.slide || img.file === i.slide + '.png'))
    try {
      const repairImages = (images.length ? images : checked.images).map(img => ({ ...img, file: 'shots/' + img.file }))
      emit({ type: 'activity', text: 'Repair · ' + repairImages.length + (repairImages.length === 1 ? ' image' : ' images') })
      await runTurn(chat, { ...req, documents: undefined, images: repairImages,
        prompt: template('repair', { report: review.problems.join('\n') }) }, signal, emit)
    } catch (error) { signal.throwIfAborted(); repairError = (error as Error).message }
  }
}
