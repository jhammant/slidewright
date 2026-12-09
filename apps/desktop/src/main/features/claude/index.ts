import Anthropic from '@anthropic-ai/sdk'
import { app, dialog } from 'electron'
import { rm, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import type { ClaudeEvent, ClaudeRequests, Question, Review } from '../../../shared/claude'
import { actionUnavailable, cutMinutes, models } from '../../../shared/claude'
import { atomicWrite, confined } from '../../files'
import type { DeckSession } from '../../session'
import { ApiBackend } from './api'
import type { Emit, RunRequest } from './backend'
import { ClaudeCodeBackend, discoverCli, guardedTools, testCli } from './cli'
import { FakeBackend } from './fake'
import { openTerminal } from './handoff'
import { draftSession, outlineFor, buildOutline, saveNewFolder } from './create'
import { SessionBridge } from './context'
import { shorterCut } from './shorter'
import { parseVoiceNotes, voiceReviewTurn } from './voice-review'
import { insights } from './insights'
import { directions, variations } from './options'
import { thumbnailWindow } from '../../thumbs'
import { withRenderRun } from './render-run'
import { inspectSlides, watchShots } from './visual'
import { checkEdit, edit, prepare, type Chat } from './turn'
import { systemPrompt, template } from './prompt'
import { apiKey, configure, loadPreferences, settings } from './settings'
import { createWorkcopy, disposeWorkcopy, readWorkingFiles, type Workcopy } from './workcopy'

const id = z.string().regex(/^[a-z][a-z0-9-]*$/)
const scopes = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('deck') }), z.object({ kind: z.literal('slides'), ids: z.array(id).min(1) }),
  z.object({ kind: z.literal('element'), ref: z.object({ slide: id, k: z.string().optional(), path: z.array(z.int().nonnegative()).optional() }) })
])
const fake = () => !app.isPackaged && process.env.SLIDEWRIGHT_TEST_CLAUDE
export const claudeSettingsRequests = {
  claudeSettings: () => fake() ? Promise.resolve({ model: models[0], backend: 'auto' as const, cliPath: '', hasKey: false,
    detected: 'Scripted backend', version: 'Test' }) : settings(),
  claudeTest: testCli, claudeConfigure: configure
}

export function claudeFeature(current: () => DeckSession, resources: string, send: (deckId: string, event: ClaudeEvent) => void, open?: (path: string) => Promise<void>,
  newDeckFolder = () => app.getPath('documents'), partition?: Electron.Session, windowClosing = () => false) {
  let chat: Chat | undefined
  const copies = new Map<string, { session: string; work: Workcopy }>()
  let terminal: { stop: () => Promise<void>; request: RunRequest } | undefined
  let options: Chat[] = []
  let questions: Question[] = []
  let draft: { session: DeckSession; chat: Chat; description: string; docs: RunRequest['documents']; built: boolean } | undefined
  const bridge = new SessionBridge(error => send(current().id, { type: 'error', text: error.message }))
  const events = (id: string): Emit => e => send(id, e)
  let controller: AbortController | undefined
  let pending: Promise<unknown> | undefined
  let closing = false
  const css = join(resources, 'runtime/themes/default/theme.css')
  const deck = (id: string) => {
    const session = current()
    if (closing || session.id !== id) throw new Error('This deck has closed.')
    return session
  }
  const busy = () => { if (pending) throw new Error('A Claude request is in progress.') }
  async function backend() {
    const script = fake()
    if (script) return { backend: FakeBackend.fromScript(script), model: models[0] }
    const prefs = await loadPreferences()
    if (prefs.backend !== 'api-key') {
      const cli = new ClaudeCodeBackend(await discoverCli(prefs.cliPath), join(resources, 'claude-guard.cjs'))
      if ((await cli.available()).ok) return { backend: cli, model: prefs.model }
      if (prefs.backend === 'claude-code') throw new Error('Choose the Claude Code executable in Settings.')
    }
    const api = new ApiBackend(async () => {
      const key = await apiKey()
      return key ? new Anthropic({ apiKey: key, baseURL: 'https://api.anthropic.com', logLevel: 'off' }) : undefined
    })
    if ((await api.available()).ok) return { backend: api, model: prefs.model }
    throw new Error('Open Settings to connect Claude Code or enter an Anthropic API key.')
  }
  async function fresh(session: DeckSession, first: string, seed?: Chat): Promise<Chat> {
    const selected = await backend()
    const work = await createWorkcopy(session)
    copies.set(work.id, { session: session.id, work })
    try {
      if (seed) {
        const files = await readWorkingFiles(seed.work)
        for (const name of work.base.keys()) if (!files.has(name)) await rm(join(work.dir, name), { force: true })
        for (const [path, bytes] of files) await atomicWrite(work.dir, path, bytes)
        work.base = seed.work.base
      }
      const system = session.dialect.id === 'slidewright' ? await systemPrompt(session.files, css) : template('system', {
        format: session.deck.claudeNotes ?? 'Preserve the existing runtime, markup and file layout.',
        theme: session.dialect.name + ' deck · ' + session.deck.size.width + ' × ' + session.deck.size.height + ' px. Owned files: ' + [...work.base.keys()].join(', ') })
      return { ...selected, work, system, first, conversation: { history: [] } }
    } catch (error) { await remove(work); throw error }
  }
  async function remove(work: Workcopy) {
    copies.delete(work.id)
    await disposeWorkcopy(work)
  }
  async function clearOptions() {
    for (const option of options) await remove(option.work)
    options = []
  }
  async function discard() {
    await clearOptions()
    await terminal?.stop()
    terminal = undefined
    if (chat) await remove(chat.work)
    chat = undefined
  }
  async function clearDraft() {
    if (!draft) return
    await remove(draft.chat.work)
    await draft.session.close()
    await rm(draft.session.dir, { recursive: true, force: true })
    draft = undefined
  }
  const track = <T>(op: () => Promise<T>) => {
    busy()
    if (closing || windowClosing()) throw new Error('This deck is closing.')
    const promise = op().finally(() => { pending = undefined; controller = undefined })
    pending = promise
    return promise
  }
  const trackRun = <T>(operation: (signal: AbortSignal) => Promise<T>) => track(() => {
    const signal = (controller = new AbortController()).signal
    return withRenderRun(signal, () => operation(signal), () => thumbnailWindow(partition))
  })
  const requests: ClaudeRequests = {
    ...claudeSettingsRequests,
    claudeAsk: (id, prompt, scope, view, action) => trackRun(async signal => {
      const session = deck(id)
      scopes.parse(scope)
      const reason = actionUnavailable(session.state, scope, action)
      if (reason) throw new Error(reason)
      z.string().trim().min(1).parse(prompt)
      if (options.length) throw new Error('Pick or discard the alternatives first.')
      if (action === 'translate' && chat) throw new Error('Accept or discard the current conversation before translating.')
      if (action === 'shorter') {
        if (chat) throw new Error('Accept or discard the current conversation before proposing a shorter cut.')
        const candidate = await fresh(session, prompt)
        try {
          const review = await shorterCut(session, candidate, cutMinutes(prompt), prompt, signal, events(id))
          chat = candidate
          return review
        } catch (error) { await remove(candidate.work); throw error }
      }
      if (action === 'voice-review') {
        const notes = parseVoiceNotes(prompt)
        if (chat?.copy) throw new Error('Finish reviewing the translated copy first.')
        chat ??= await fresh(session, 'Voice review')
        return voiceReviewTurn(session, chat, notes, signal, events(id))
      }
      chat ??= await fresh(session, prompt)
      if (action === 'translate') chat.copy = prompt
      const review = await edit(session, chat, action ? template(action, { detail: prompt }) : prompt, scope, signal, events(id), view)
      return { ...review, copy: chat.copy }
    }),
    claudeContext: async (id, active, ref) => { bridge.update(deck(id), active, ref) },
    claudeOptions: (id, scope, like) => trackRun(async signal => {
      const session = deck(id)
      scopes.parse(scope)
      if (scope.kind === 'deck' || (scope.kind === 'slides' && scope.ids.length !== 1)) throw new Error('Choose one slide or element.')
      if (chat?.copy) throw new Error('Finish reviewing the translated copy first.')
      const parent = like ? options.find(c => c.proposal?.version === like) : chat
      if (like && !parent) throw new Error('Choose a current option.')
      const next: Chat[] = []
      try {
        for (const direction of directions) next.push(await fresh(session, direction, parent ?? next[0]))
        const result = await variations(session, next, scope, like ? parent!.first : '', signal, events(id))
        await clearOptions()
        options = next
        return result
      } catch (error) { for (const c of next) await remove(c.work); throw error }
    }),
    claudeDiscardOptions: id => track(async () => { deck(id); await clearOptions() }),
    claudePick: (id, version) => track(async () => {
      const session = deck(id)
      const chosen = options.find(c => c.proposal?.version === version)
      if (!chosen?.proposal) throw new Error('Choose a current option.')
      options = options.filter(c => c !== chosen)
      await discard()
      chat = chosen
      return { ...chosen.proposal.review(session.snapshot(), session.doc), problems: chosen.problems }
    }),
    claudeInspect: (id, kind, detail) => trackRun(async signal => {
      const session = deck(id)
      const analysis = await fresh(session, kind)
      try {
        const result = await insights(session, analysis, z.enum(['review', 'questions']).parse(kind), detail, signal, events(id))
        if (result.kind === 'questions') questions = result.questions
        return result
      } finally { await remove(analysis.work) }
    }),
    claudeSaveQuestions: id => track(async () => {
      const session = deck(id)
      if (!questions.length) throw new Error('Generate questions first.')
      const content = '# Likely questions\n\n' + questions.map((q, i) => '## ' + (i + 1) + '. ' + q.question + '\n\n' + q.answer + '\n\nSupporting slide: ' + q.slide).join('\n\n') + '\n'
      const path = 'notes/questions.md'
      if (await confined(session.dir, path) !== join(session.dir, path)) throw new Error('Choose an ordinary notes folder inside this deck.')
      await atomicWrite(session.dir, path, content)
    }),
    claudeOutline: brief => trackRun(async signal => {
      await clearDraft()
      const session = await draftSession(brief, join(resources, 'runtime/themes/default/templates.html'), current)
      try {
        const c = await fresh(session, brief.topic)
        draft = { chat: c, session, description: '', docs: [], built: false }
        const result = await outlineFor(session, c, brief, signal, events('create'))
        draft.description = result.description
        draft.docs = result.docs
        return result.outline
      } catch (error) {
        if (draft) await clearDraft()
        else { await session.close(); await rm(session.dir, { recursive: true, force: true }) }
        throw error
      }
    }),
    claudeBuild: outline => trackRun(async signal => {
      if (!draft) throw new Error('Create an outline first.')
      draft.built = false
      const previous = draft.chat
      draft.chat = await fresh(draft.session, previous.first)
      draft.chat.documents = draft.docs
      await remove(previous.work)
      const slides = await buildOutline(draft.session, draft.chat, outline, draft.description, signal, events('create'))
      draft.built = true
      return slides
    }),
    claudeCancelCreate: () => track(clearDraft),
    claudeSaveCopy: async (id, version) => {
      const path = await track(async () => {
        const creating = id === 'create'
        const c = creating ? draft?.chat : chat
        if (!c?.proposal || (creating ? !draft?.built : !c.copy) || c.proposal.version !== version) throw new Error('Review the current copy first.')
        const parent = creating ? newDeckFolder() : dirname(deck(id).dir)
        const name = (creating ? c.first : basename(deck(id).dir) + '-' + c.copy).replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 90).trim() || 'New deck'
        const choice = await dialog.showSaveDialog({ title: 'Save accepted deck as a new folder', defaultPath: join(parent, name), buttonLabel: 'Create Deck' })
        if (choice.canceled || !choice.filePath) return null
        if (!creating && await realpath(dirname(choice.filePath)) !== await realpath(parent)) throw new Error('Choose a folder next to the original deck.')
        await saveNewFolder(choice.filePath, c.proposal.next, c.work.dialect)
        if (creating) await clearDraft()
        else {
          send(id, { type: 'copySaved', version, path: choice.filePath })
          await discard()
        }
        return choice.filePath
      })
      if (path) await open?.(path)
      return path
    },
    claudeStop: async id => { if (id !== 'create') deck(id); controller?.abort() },
    claudeDiscard: id => track(async () => { deck(id); await discard() }),
    claudeAccept: (id, version, keys, overrides) => track(async () => {
      const session = deck(id)
      const proposal = chat?.proposal
      if (!chat || chat.copy || !proposal || proposal.version !== version) throw new Error('Review the current proposal first.')
      let updated: Review | null = null
      await session.batch('Claude: ' + chat.first.split(/\s+/).slice(0, 7).join(' '), proposal.files, async live => {
        const result = await proposal.plan(live, keys, overrides)
        if (result.review) {
          updated = { ...result.review, problems: chat?.problems }
          return { doc: session.doc, changes: new Map() }
        }
        return result
      }, 'claude')
      if (!updated) { await session.flush(); await discard() }
      return updated
    }),
    claudeHandoff: (id, prompt, scope) => trackRun(async signal => {
      const session = deck(id)
      scopes.parse(scope)
      const cli = await discoverCli((await loadPreferences()).cliPath)
      if (!cli) throw new Error('Choose the Claude Code executable in Settings.')
      chat ??= await fresh(session, prompt || 'Review terminal changes')
      const req = await prepare(session, chat, scope, prompt || chat.first, signal, events(id))
      for (const image of req.images) await atomicWrite(req.cwd, image.file, image.bytes)
      const paths = req.images.map(img => 'Rendered slide PNG: ' + img.file).join('\n')
      await terminal?.stop()
      terminal = undefined
      const work = chat.work
      const detached = new AbortController()
      const stopWatcher = await watchShots(req.cwd, ids => withRenderRun(detached.signal,
        () => inspectSlides(session, work, ids, detached.signal), () => thumbnailWindow(partition)))
      const stop = () => { detached.abort(); return stopWatcher() }
      try {
        await openTerminal(cli, req.cwd, req.system, req.prompt + '\n' + paths, guardedTools(req.cwd, join(resources, 'claude-guard.cjs')))
        terminal = { stop, request: req }
      } catch (error) { await stop(); throw error }
    }),
    claudeReviewTerminal: id => trackRun(async signal => {
      const session = deck(id)
      if (!chat || !terminal) throw new Error('Start a terminal conversation first.')
      const work = chat.work
      const req = { ...terminal.request, render: (ids: string[]) => inspectSlides(session, work, ids, signal) }
      await terminal.stop()
      terminal = undefined
      return { ...await checkEdit(session, chat, req, signal, events(id)), copy: chat.copy }
    })
  }
  async function close() {
    closing = true
    try {
      controller?.abort()
      await pending?.catch(() => {})
      await discard()
      await clearDraft()
      await bridge.close()
      questions = []
    } finally { closing = false }
  }
  return {
    requests, close, busy: () => !!pending,
    work(id?: string, session?: string) {
      if (!id) return chat?.work
      const entry = copies.get(id)
      return !session || session === entry?.session ? entry?.work : undefined
    },
    renderSession: (id: string) => draft?.session.id === id ? draft.session : undefined
  }
}
