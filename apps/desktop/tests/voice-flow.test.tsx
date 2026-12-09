// @vitest-environment happy-dom
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claudeFeature } from '../src/main/features/claude'
import { VoiceReview } from '../src/main/features/voice/review'
import { speechDevices } from '../src/main/features/voice/speech'
import { DeckSession } from '../src/main/session'
import { App } from '../src/renderer/App'
import { command } from '../src/renderer/commands'
import { receivePin, useVoice } from '../src/renderer/features/voice/store'
import { initial, useEditor } from '../src/renderer/store'
import type { Events } from '../src/shared/ipc'
import { copySample } from '../../../examples/copy-sample'

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }))
vi.mock('../src/renderer/components/Stage', () => ({ Stage: () => <section aria-label="Stage" /> }))
vi.mock('../src/main/features/claude/preview', () => ({
  contactSheet: async () => ({ file: 'shots/contact-sheet.png', bytes: Buffer.from('test sheet') }),
  renderSlides: async (_deck: unknown, _work: unknown, ids: string[]) => ids.map(id => ({ file: id + '.png', bytes: Buffer.from('test capture') }))
}))

let temp: string
let session: DeckSession
let feature: ReturnType<typeof claudeFeature>
let voices: VoiceReview[]
let bus: EventTarget
const copied: string[] = []
const disk = () => readFile(join(session.dir, 'slides.html'), 'utf8')
const resources = resolve('../../packages')
const heading = { type: 'pin' as const, ref: { slide: 'welcome', k: 'title', path: [1] }, tag: 'h1', label: 'Heading “A field guide to Slidewright”', point: { x: 300, y: 400 } }

async function speechHelper() {
  const path = join(temp, 'fake speech')
  await writeFile(path, `#!${process.execPath}
const send = event => console.log(JSON.stringify(event))
if (process.argv[2] === 'check') { send({ available: true }); process.exit(0) }
if (process.argv[2] === 'devices') {
  send({ devices: [{ id: 'built-in', name: 'Built-in microphone' }, { id: 'desk', name: 'Desk microphone' }], default: 'built-in' })
  process.exit(0)
}
const device = process.argv.indexOf('--device')
send({ type: 'ready', locale: 'en-GB', device: device > 0 && process.argv[device + 1] === 'desk' ? 'Desk microphone' : 'Built-in microphone' })
send({ type: 'started', at: Date.now() - 3000 })
send({ type: 'level', rms: 0.4 })
send({ type: 'partial', text: 'this heading' })
setTimeout(() => send({ type: 'final', text: 'this heading is too long', start: 0.1, end: 1,
  words: ['this', 'heading', 'is', 'too', 'long'].map((text, i) => ({ text, start: 0.1 + i * 0.18, end: 0.25 + i * 0.18 })) }), 30)
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  if (line === 'stop') { send({ type: 'stopped' }); process.exit(0) }
})
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  vi.stubEnv('SLIDEWRIGHT_SPEECH', path)
}

function connect() {
  const emit = <K extends keyof Events>(type: K, detail: Events[K]) => bus.dispatchEvent(new CustomEvent(type, { detail }))
  const voice = new VoiceReview(join(temp, 'profile'), () => session, event => emit('voiceEvent', event), error => { throw error }, 5)
  voices.push(voice)
  Object.defineProperty(window, 'slidewright', { configurable: true, value: {
    ...feature.requests, ...voice.requests, state: async () => ({ deck: session.fullState(), recent: [] }),
    apply: session.apply.bind(session), undo: () => session.travel(false), redo: () => session.travel(true),
    copyId: async (text: string) => { copied.push(text) }, voicePrivacy: vi.fn(), voiceMicrophones: speechDevices,
    on(type: string, fn: (payload: unknown) => void) {
      const listener = (e: Event) => fn((e as CustomEvent).detail)
      bus.addEventListener(type, listener)
      return () => bus.removeEventListener(type, listener)
    }
  } })
}

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'sw-voice-flow-'))
  await mkdir(join(temp, 'profile'))
  await copySample(join(temp, 'deck'))
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', '[]')
  await speechHelper()
  bus = new EventTarget()
  voices = []
  copied.length = 0
  session = await DeckSession.open(join(temp, 'deck'), { templates: resolve(resources, 'runtime/themes/default/templates.html'),
    changed: deck => bus.dispatchEvent(new CustomEvent('state', { detail: { deck, recent: [] } })) })
  feature = claudeFeature(() => session, resources, (deckId, event) => bus.dispatchEvent(new CustomEvent('claudeEvent', { detail: { deckId, event } })))
  connect()
})
afterEach(async () => {
  cleanup()
  localStorage.clear()
  useEditor.setState(initial)
  for (const voice of voices) await voice.close()
  await feature.close()
  await session.close()
  await rm(temp, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

async function startReview() {
  render(<App />)
  await screen.findByRole('textbox', { name: 'Slide title' })
  await act(() => command('voiceReview'))
  return within(await screen.findByRole('region', { name: 'Voice review' }))
}

it('turns speech and a click into a note, makes the change through Proposed changes, and undoes it byte for byte', async () => {
  // Arrange
  const before = await disk()
  const panel = await startReview()
  expect(panel.getByText('Transcribed on this Mac. Nothing is sent until you choose Make these changes.')).toBeTruthy()
  await panel.findByText(/this heading is too long/, {}, { timeout: 4000 })

  // Act: click the heading, finish, and ask Claude.
  act(() => receivePin(heading, () => true))
  await panel.findByRole('button', { name: /^Pin 1: Heading/ })
  fireEvent.click(panel.getByRole('button', { name: 'Done' }))
  const note = await panel.findByRole('textbox', { name: 'Note 1 text' }, { timeout: 4000 })
  expect((note as HTMLTextAreaElement).value).toBe('this heading is too long [1]')
  expect(panel.getByRole('heading', { name: 'Slide 1 · A field guide to Slidewright (welcome)' })).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name: 'Make these changes' }))
  const proposal = within(await screen.findByRole('region', { name: 'Proposed changes' }, { timeout: 8000 }))
  expect(screen.getByRole('region', { name: 'What Claude did' }).textContent).toContain('1 of 1 note done.')
  fireEvent.click(proposal.getByRole('button', { name: 'Accept selected' }))

  // Assert
  await waitFor(() => expect(session.state.undo).toBe('Claude: Voice review'), { timeout: 5000 })
  await session.flush()
  expect(await disk()).toBe(before.replace('<h1 data-k="title">', '<h1 data-k="title">Revised: '))
  await screen.findByRole('textbox', { name: 'Message Claude' })
  expect(screen.queryByRole('region', { name: 'Voice review' })).toBeNull()
  await session.travel(false)
  await session.flush()
  expect(await disk()).toBe(before)
})

it('says when the saved microphone is not connected and switches to another while listening', async () => {
  // Arrange
  localStorage.setItem('slidewright.voice.microphone', JSON.stringify({ id: 'gone', name: 'Old headset' }))
  const panel = await startReview()
  await panel.findByText(/this heading is too long/, {}, { timeout: 4000 })
  const select = await panel.findByRole('combobox', { name: 'Microphone' }) as HTMLSelectElement
  await panel.findByText('Old headset is not connected, using Built-in microphone.')
  expect(select.value).toBe('')
  expect([...select.options].map(o => o.text)).toEqual(['System default (Built-in microphone)', 'Built-in microphone', 'Desk microphone'])

  // Act
  fireEvent.change(select, { target: { value: 'desk' } })

  // Assert
  await waitFor(() => expect(useVoice.getState().state?.microphone).toBe('Desk microphone'), { timeout: 4000 })
  expect(select.value).toBe('desk')
  expect(panel.queryByText(/is not connected/)).toBeNull()
  expect(JSON.parse(localStorage.getItem('slidewright.voice.microphone')!)).toEqual({ id: 'desk', name: 'Desk microphone' })
  expect(panel.getByLabelText('Transcript').textContent).toContain('this heading is too long')
})

it('carries on in typed mode when speech is unavailable and copies the notes as Markdown', async () => {
  // Arrange
  vi.stubEnv('SLIDEWRIGHT_SPEECH', join(temp, 'missing'))
  const panel = await startReview()
  await panel.findByText(/cannot transcribe speech\. You can type your notes instead\./)

  // Act
  act(() => receivePin(heading, () => true))
  await panel.findByRole('button', { name: /^Pin 1/ })
  const field = panel.getByRole('textbox', { name: 'Type a note' })
  fireEvent.change(field, { target: { value: 'shorter please' } })
  fireEvent.submit(field.closest('form')!)
  await panel.findByText(/shorter please/)
  fireEvent.click(panel.getByRole('button', { name: 'Done' }))
  fireEvent.click(await panel.findByRole('button', { name: 'Copy as Markdown' }))

  // Assert
  await waitFor(() => expect(copied).toHaveLength(1))
  expect(copied[0]).toBe('## Slide 1 · A field guide to Slidewright (welcome)\n\n- [1] shorter please\n' +
    '  - [1] Heading “A field guide to Slidewright” · data-k="title"\n')
  expect(panel.queryByRole('button', { name: 'Pause' })).toBeNull()
  expect(panel.queryByRole('combobox', { name: 'Microphone' })).toBeNull()
})

it('offers an unfinished review when the deck opens again, and Continue restores its notes and pins', async () => {
  // Arrange
  vi.stubEnv('SLIDEWRIGHT_SPEECH', join(temp, 'missing'))
  let panel = await startReview()
  act(() => receivePin(heading, () => true))
  await panel.findByRole('button', { name: /^Pin 1/ })
  await act(() => window.slidewright.voiceType('make it shorter'))
  await panel.findByText(/make it shorter/)
  cleanup()
  await voices[0]!.close()

  // Act
  connect()
  render(<App />)
  const draft = within(await screen.findByRole('complementary', { name: 'Unfinished voice review' }))
  expect(draft.getByText('Unfinished voice review · 1 note')).toBeTruthy()
  fireEvent.click(draft.getByRole('button', { name: 'Continue' }))

  // Assert
  panel = within(await screen.findByRole('region', { name: 'Voice review' }))
  expect((panel.getByRole('textbox', { name: 'Note 1 text' }) as HTMLTextAreaElement).value).toBe('[1] make it shorter')
  expect(panel.getByRole('list', { name: 'Pins in note 1' }).textContent).toContain('Heading “A field guide to Slidewright”')
})

it('asks before discarding a review with more than a few words', async () => {
  // Arrange
  vi.stubEnv('SLIDEWRIGHT_SPEECH', join(temp, 'missing'))
  const panel = await startReview()
  await act(() => window.slidewright.voiceType('one two three four five six'))
  await panel.findByText(/one two three/)

  // Act
  fireEvent.click(panel.getByRole('button', { name: 'Cancel' }))
  const confirm = within(await panel.findByRole('alertdialog', { name: 'Discard this review' }))
  fireEvent.click(confirm.getByRole('button', { name: 'Discard' }))

  // Assert
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Voice review' })).toBeNull())
  expect(await voices[0]!.requests.voiceLoad()).toBeNull()
})
