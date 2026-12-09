// @vitest-environment happy-dom
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claudeFeature } from '../src/main/features/claude'
import { FakeBackend } from '../src/main/features/claude/fake'
import { DeckSession } from '../src/main/session'
import { App } from '../src/renderer/App'
import { initial, useEditor } from '../src/renderer/store'
import type { Events } from '../src/shared/ipc'
import type { Review } from '../src/shared/claude'
import { serveDeck } from '../src/main/protocol'
import { copySample } from '../../../examples/copy-sample'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('../src/renderer/components/Stage', () => ({ Stage: () => <section aria-label="Stage" /> }))
// Electron paint/capture is covered by Playwright. Keep the real workcopy, tool loop,
// protocol, review component, conflict detection, undo, save queue and watcher here.
vi.mock('../src/main/features/claude/preview', () => ({
  contactSheet: async () => ({ file: 'shots/contact-sheet.png', bytes: Buffer.from('test sheet') }),
  renderSlides: async (_deck: unknown, _work: unknown, ids: string[]) => ids.map(id => ({ file: id + '.png', bytes: Buffer.from('test capture') }))
}))
const heading = { path: 'slides.html', from: '>A field guide to Slidewright</h1>', to: '>A shorter guide</h1>' }
const caption = { path: 'slides.html', from: 'Start with the view from the landing.', to: 'Start at the landing.' }
let feature: ReturnType<typeof claudeFeature>
let session: DeckSession
let temp: string
let before: string
const disk = () => readFile(join(session.dir, 'slides.html'), 'utf8')
const resources = resolve('../../packages')
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'sw-claude-flow-'))
  const dir = join(temp, 'deck')
  await copySample(dir)
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', JSON.stringify([heading, caption]))
  const bus = new EventTarget()
  const emit = <K extends keyof Events>(type: K, detail: Events[K]) => bus.dispatchEvent(new CustomEvent(type, { detail }))
  session = await DeckSession.open(dir, { templates: resolve(resources, 'runtime/themes/default/templates.html'),
    changed: deck => emit('state', { deck, recent: [] }) })
  feature = claudeFeature(() => session, resources, (deckId, event) => emit('claudeEvent', { deckId, event }))
  before = await disk()
  Object.defineProperty(window, 'slidewright', { configurable: true, value: {
    ...feature.requests, state: async () => ({ deck: session.fullState(), recent: [] }),
    apply: session.apply.bind(session),
    undo: () => session.travel(false), redo: () => session.travel(true),
    on(type: string, fn: (payload: unknown) => void) {
      const listener = (e: Event) => fn((e as CustomEvent).detail)
      bus.addEventListener(type, listener)
      return () => bus.removeEventListener(type, listener)
    }
  } })
})
afterEach(async () => {
  cleanup()
  useEditor.setState(initial)
  await feature.close()
  await session.close()
  await rm(temp, { recursive: true, force: true })
  vi.unstubAllEnvs(); vi.restoreAllMocks()
})

async function proposedChanges() {
  return within(await screen.findByRole('region', { name: 'Proposed changes' }, { timeout: 5000 }))
}

it('keeps all four inspector tabs and commits a focused field when the Claude shortcut opens chat', async () => {
  render(<App />)
  const title = await screen.findByRole('textbox', { name: 'Slide title' })
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Format', 'Steps', 'Slide', 'Claude'])
  title.focus()
  fireEvent.change(title, { target: { value: 'Updated in the inspector' } })

  fireEvent.keyDown(title, { key: 'k', ctrlKey: true })

  await screen.findByRole('textbox', { name: 'Message Claude' })
  await session.flush()
  expect(session.doc.slide('welcome')?.title).toBe('Updated in the inspector')
  expect(session.state.undo).toBe('Rename slide')
})

it('drives the real review UI through partial accept, undo and discard', { timeout: 15000 }, async () => {
  render(<App />)
  fireEvent.click(await screen.findByRole('tab', { name: 'Claude' }))
  fireEvent.change(await screen.findByLabelText('Claude scope'), { target: { value: 'deck' } })
  fireEvent.click(screen.getByRole('button', { name: 'Tighten every slide' }))
  const panel = await proposedChanges()
  expect(panel.getAllByRole('checkbox')).toHaveLength(2)
  expect(await disk()).toBe(before)
  fireEvent.click(panel.getByRole('checkbox', { name: 'Salt Reed Inlet' }))
  fireEvent.click(panel.getByRole('button', { name: 'Accept selected' }))
  await waitFor(async () => expect(await disk()).toBe(before.replace(heading.from, heading.to)))
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
  await waitFor(async () => expect(await disk()).toBe(before))
  expect(session.state.undo).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Tighten every slide' }))
  fireEvent.click((await proposedChanges()).getByText('Discard'))
  await screen.findByText('Discarded proposal.')
  expect(await disk()).toBe(before)
  expect(feature.work()).toBeUndefined()
})

it('continues in the same folder and conversation, routes a scoped PNG and serves the proposed page and image', async () => {
  const requests = feature.requests
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', JSON.stringify([heading]))
  const original = FakeBackend.prototype.run
  const run = vi.spyOn(FakeBackend.prototype, 'run')
  const scope = { kind: 'element' as const, ref: { slide: 'welcome', k: 'title' } }
  const review = await requests.claudeAsk(session.id, 'Tighten', scope)
  const first = run.mock.calls[0]![0]
  expect(first.prompt).toContain(heading.from.slice(1, -5))
  expect(first.images[0]?.file).toBe('shots/welcome.png')
  const origin = 'deck://' + session.id + '/__ai/' + review.id
  const serve = (path: string) => serveDeck(origin + path, session, resources, 'app://editor', feature.work())
  expect(await (await serve('/__page')).text()).toContain(heading.to)
  expect((await serve('/__thumb/welcome.png')).headers.get('Content-Type')).toBe('image/png')
  expect(await (await serve('/__thumb/welcome.png')).text()).toBe('test capture')
  expect((await serve('/missing.css')).status).toBe(404)

  // The second turn sees the first turn's edit.
  const edit = new FakeBackend([{ ...heading, from: heading.to, to: '>Guide</h1>' }])
  run.mockImplementationOnce((...args) => original.apply(edit, args))
  const revised = await requests.claudeAsk(session.id, 'Shorter still', scope)
  const second = run.mock.calls[1]![0]
  expect(second.conversation).toBe(first.conversation)
  expect(second.cwd).toBe(first.cwd)
  expect(second.prompt).toContain(heading.to)
  expect(revised.id).toBe(review.id)
  await requests.claudeAccept(session.id, revised.version, ['slide/welcome'], {})
  expect(await disk()).toBe(before.replace(heading.from, '>Guide</h1>'))
})

it('sends errors through two repair turns, exposes remaining problems and allows a follow-up', async () => {
  const original = FakeBackend.prototype.run
  const breakSlide = new FakeBackend([{ path: 'slides.html', from: 'data-id="inlet"', to: 'data-id="welcome"' }])
  const noEdits = new FakeBackend([])
  const fix = new FakeBackend([{ path: 'slides.html', from: 'data-id="welcome" data-title="Salt', to: 'data-id="inlet" data-title="Salt' }])
  const run = vi.spyOn(FakeBackend.prototype, 'run')
  run.mockImplementationOnce((...args) => original.apply(breakSlide, args))
    .mockImplementationOnce((...args) => original.apply(noEdits, args))
    .mockImplementationOnce((...args) => original.apply(noEdits, args))
    .mockImplementationOnce((...args) => original.apply(fix, args))
  const failed = await feature.requests.claudeAsk(session.id, 'Edit', { kind: 'deck' })
  expect(failed.problems?.join(' ')).toContain('Duplicate slide id')
  expect(run).toHaveBeenCalledTimes(3)
  expect(run.mock.calls[1]![0].prompt).toContain('Duplicate slide id')
  expect(await disk()).toBe(before)
  const review: Review = await feature.requests.claudeAsk(session.id, 'Repair', { kind: 'deck' })
  expect(review.parts).toHaveLength(0)
  expect(run).toHaveBeenCalledTimes(4)
})

it('keeps unchecked slides unchecked when acceptance discovers a new live conflict', async () => {
  render(<App />)
  fireEvent.click(await screen.findByRole('tab', { name: 'Claude' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Improve layout' }))
  const region = await proposedChanges()
  fireEvent.click(region.getByRole('checkbox', { name: 'Salt Reed Inlet' }))
  await session.apply({ type: 'setText', ref: { slide: 'welcome', k: 'title' }, text: 'Live heading' }, 'Edit heading')
  fireEvent.click(region.getByRole('button', { name: 'Accept selected' }))
  await region.findByText(/Changed in the live deck/)
  const welcome = region.getByRole('checkbox', { name: 'A field guide to Slidewright' }) as HTMLInputElement
  expect(welcome.checked).toBe(false)
  expect((region.getByLabelText('Salt Reed Inlet') as HTMLInputElement).checked).toBe(false)
  fireEvent.click(welcome)
  fireEvent.click(region.getByRole('button', { name: 'Accept selected' }))
  await waitFor(async () => expect(await disk()).toBe(before.replace(heading.from, heading.to)))
})

it('groups and dismisses review findings and turns a fix into a scoped proposal', async () => {
  const findings = [{ slide: 'welcome', kind: 'label', reason: 'State the takeaway in the heading.', severity: 'high' },
    { slide: 'inlet', kind: 'density', reason: 'Shorten the caption.', severity: 'low' }]
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', JSON.stringify({ turns: [
    { contains: 'Review the deck as', summary: JSON.stringify(findings) }, { contains: 'Resolve these review findings', edits: [heading] }
  ] }))
  const run = vi.spyOn(FakeBackend.prototype, 'run')
  render(<App />)
  fireEvent.click(await screen.findByRole('tab', { name: 'Claude' }))
  fireEvent.change(await screen.findByLabelText('Claude scope'), { target: { value: 'deck' } })
  fireEvent.click(screen.getByRole('button', { name: 'Review the deck' }))
  const reason = await screen.findByText(findings[1]!.reason, {}, { timeout: 8000 })
  fireEvent.click(within(reason.closest('article')!).getByText('Dismiss'))
  expect(screen.queryByText(findings[1]!.reason)).toBeNull()
  const headingIssue = screen.getByText(findings[0]!.reason)
  fireEvent.click(within(headingIssue.closest('article')!).getByRole('button', { name: /^Fix$/ }))
  await proposedChanges()
  expect(run.mock.calls.at(-1)![0].scope).toEqual({ kind: 'slides', ids: ['welcome'] })
  expect(await disk()).toBe(before)
})

it('sends Enter from the anchored element prompt and commits the accepted edit as one undo', async () => {
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', JSON.stringify([heading]))
  const run = vi.spyOn(FakeBackend.prototype, 'run')
  render(<App />)
  const tile = await screen.findByRole('button', { name: /Slide 1, A field guide/ })
  const ref = { slide: 'welcome', k: 'title', path: [0] }
  useEditor.setState({ element: { ref, rect: { x: 0, y: 0, width: 400, height: 50 }, tag: 'h1',
    text: 'A field guide to Slidewright', leaf: true, image: false, editable: true, inlineBox: false, offset: { x: 0, y: 0 }, styles: {}, swatches: {} } })
  fireEvent.keyDown(tile, { key: 'k', metaKey: true })
  const field = await screen.findByRole('textbox', { name: 'Message Claude' })
  expect((screen.getByLabelText('Claude scope') as HTMLSelectElement).value).toBe('element')
  fireEvent.change(field, { target: { value: 'Shorten the selected title' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  const proposal = await proposedChanges()
  expect(run.mock.calls[0]![0].scope).toEqual({ kind: 'element', ref })
  expect(await disk()).toBe(before)
  fireEvent.click(proposal.getByRole('button', { name: 'Accept selected' }))
  await waitFor(async () => expect(await disk()).toBe(before.replace(heading.from, heading.to)), { timeout: 5000 })
  await session.travel(false)
  await session.flush()
  expect(await disk()).toBe(before)
  expect(session.state.undo).toBeNull()
})

it('sends lint errors back exactly once and allows a follow-up after an unsuccessful repair', async () => {
  const rename = { path: 'slides.html', from: 'data-id="inlet" data-title="Salt', to: 'data-id="welcome" data-title="Salt' }
  const broken = new FakeBackend([rename])
  const fixed = new FakeBackend([{ ...rename, from: rename.to, to: rename.from }])
  const original = FakeBackend.prototype.run
  const run = vi.spyOn(FakeBackend.prototype, 'run')
    .mockImplementationOnce((...args) => original.apply(broken, args))
    .mockRejectedValueOnce(new Error('Connection interrupted'))
    .mockImplementationOnce((...args) => original.apply(fixed, args))

  const failed = await feature.requests.claudeAsk(session.id, 'Edit', { kind: 'deck' })

  expect(run).toHaveBeenCalledTimes(2)
  expect(run.mock.calls[1]![0].prompt).toContain('Duplicate slide id')
  expect(failed.problems).toContain('Repair stopped: Connection interrupted')
  expect(await disk()).toBe(before)
  const review = await feature.requests.claudeAsk(session.id, 'Repair', { kind: 'deck' })
  expect(review.parts).toHaveLength(0)
  expect(run).toHaveBeenCalledTimes(3)
})
