// @vitest-environment happy-dom
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from '../src/renderer/App'
import { initial, useEditor } from '../src/renderer/store'
import { DeckSession } from '../src/main/session'
import type { AppState, DesktopAPI, Events } from '../src/shared/ipc'
import { notesText } from '../src/renderer/components/Notes'
import { copySample } from '../../../examples/copy-sample'

// Electron owns the deck:// iframe. Agent interactions are exercised with the real player separately.
vi.mock('../src/renderer/components/Stage', () => ({ Stage: () => <section aria-label="Stage" /> }))

afterEach(() => { cleanup(); useEditor.setState(initial) })

it('drives a real file session through the renderer toolbar, inspector and notes editor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sw-ui-'))
  const events = new EventTarget()
  const emit = (state: AppState) => events.dispatchEvent(new CustomEvent('state', { detail: state }))
  await copySample(dir)
  const session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    changed: deck => emit({ deck, recent: [] }) })
  const api = {
    on<K extends keyof Events>(name: K, listener: (value: Events[K]) => void) {
      const handle = (e: Event) => listener((e as CustomEvent<Events[K]>).detail)
      events.addEventListener(name, handle)
      return () => events.removeEventListener(name, handle)
    },
    state: async () => ({ recent: [], deck: session.fullState() }),
    nativeMenu: async items => items.find(item => item.label === 'Two columns')?.id ?? null,
    apply: session.apply.bind(session), insert: session.insertTemplate.bind(session), rename: session.rename.bind(session),
    undo: async () => { await session.travel(false) }, redo: async () => { await session.travel(true) }
  } satisfies Partial<DesktopAPI>
  Object.defineProperty(window, 'slidewright', { configurable: true, value: api })
  try {
    render(<App />)
    const tiles = await screen.findAllByRole('button', { name: /^Slide \d+,/ })
    expect(tiles).toHaveLength(10)

    fireEvent.click(screen.getByRole('button', { name: 'Add Slide' }))
    await waitFor(() => expect(useEditor.getState().active).toBe('comparison-slide'))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hidden' }))
    await waitFor(() => expect(session.doc.slide('comparison-slide')!.hidden).toBe(true))
    const beforeNotes = session.doc.source
    const notes = screen.getByRole('textbox', { name: 'Speaker notes' })
    fireEvent.change(notes, { target: { value: 'Opening.\n- First point' } })
    fireEvent.blur(notes)

    await waitFor(() => expect(session.doc.slide('comparison-slide')!.notes).toBe('<p>Opening.</p><ul><li>First point</li></ul>'))
    events.dispatchEvent(new CustomEvent('command', { detail: 'undo' }))
    await waitFor(() => expect(session.doc.source).toBe(beforeNotes))
    await session.flush()
    expect(await readFile(join(dir, 'slides.html'), 'utf8')).toBe(beforeNotes)
    expect(notesText(session.doc.slide('welcome')!.notes)).toContain('Invite the audience')
  } finally {
    cleanup()
    await session.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('finds slide text, changes the active slide, and renames the document through menu commands', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sw-window-'))
  await cp(resolve('../../examples/tour'), dir, { recursive: true })
  const events = new EventTarget()
  const emit = (name: string, detail: unknown) => events.dispatchEvent(new CustomEvent(name, { detail }))
  const session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    changed: deck => emit('state', { deck, recent: [] }) })
  const state = () => Promise.resolve({ deck: session.fullState(), recent: [] })
  Object.defineProperty(window, 'slidewright', { configurable: true, value: {
    state, rename: session.rename.bind(session),
    on(name: string, listener: (detail: unknown) => void) {
      const handler = (e: Event) => listener((e as CustomEvent).detail)
      events.addEventListener(name, handler)
      return () => events.removeEventListener(name, handler)
    }
  } })
  try {
    render(<App />)
    const title = await screen.findByRole('button', { name: 'Deck title' })
    const second = session.state.slides[1]!
    emit('command', 'find')
    const search = await screen.findByRole('searchbox')
    fireEvent.change(search, { target: { value: second.title } })
    const match = await screen.findByText('2. ' + second.title)
    fireEvent.click(match)
    expect(useEditor.getState().active).toBe(second.id)
    fireEvent.click(screen.getByRole('button', { name: 'Close Find' }))
    fireEvent.doubleClick(title)
    const field = screen.getByRole('textbox', { name: 'Deck title' })
    fireEvent.change(field, { target: { value: 'Working copy' } })
    fireEvent.blur(field)
    await waitFor(() => expect(title.isConnected).toBe(false))
    await session.flush()
    expect(JSON.parse(await readFile(join(dir, 'deck.json'), 'utf8')).title).toBe('Working copy')
  } finally {
    cleanup()
    await session.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('routes both welcome creation choices and the File menu into the new deck workflow', async () => {
  const blank = vi.fn(async () => {})
  const bus = new EventTarget()
  Object.defineProperty(window, 'slidewright', { configurable: true, value: {
    newDeck: blank, state: async () => ({ recent: [], deck: null }), claudeCancelCreate: async () => {},
    on(name: string, fn: (value: string) => void) {
      const listener = (event: Event) => fn((event as CustomEvent).detail)
      bus.addEventListener(name, listener)
      return () => bus.removeEventListener(name, listener)
    }
  } })
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Blank deck' }))
  await waitFor(() => expect(blank).toHaveBeenCalledOnce())
  fireEvent.click(screen.getByRole('button', { name: 'Describe it' }))
  await screen.findByLabelText('What is the talk about?')
  fireEvent.click(screen.getByRole('button', { name: /^Close$/ }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  bus.dispatchEvent(new CustomEvent('command', { detail: 'newDeck' }))

  const sheet = await screen.findByRole('dialog', { name: 'New deck' })
  expect(within(sheet).getByRole('button', { name: 'Blank deck' })).toBeTruthy()
  fireEvent.click(within(sheet).getByRole('button', { name: 'Describe it' }))
  await within(sheet).findByLabelText('What is the talk about?')
})
