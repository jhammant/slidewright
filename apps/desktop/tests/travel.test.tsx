// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { pageController } from '../src/agent/presentation'
import { DeckSession } from '../src/main/session'
import { Presenter } from '../src/renderer/features/presenter/Presenter'
import { presenterKey } from '../src/renderer/features/presenter/keyboard'
import { SlidePanel } from '../src/renderer/panels/slide/SlidePanel'
import { initial, receive, useEditor } from '../src/renderer/store'
import { catalog } from '../src/shared/commands'
import type { DeckState } from '../src/shared/ipc'
import { initialState } from '../src/shared/presentation-state'
import type { ConsoleState, PresentationDeck, PresenterAPI, PresenterEvents } from '../src/shared/presentation'

vi.mock('../src/renderer/features/presenter/Preview', () => ({ Preview: ({ title }: { title: string }) => <output aria-label={title} /> }))
afterEach(() => { cleanup(); localStorage.clear() })

it('sets how the deck moves between slides from the Slide inspector, as one undoable deck.json change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sw-travel-'))
  const json = '{"format":"slidewright/1", "title":"Walk"}'
  await Promise.all([writeFile(join(dir, 'deck.json'), json),
    writeFile(join(dir, 'slides.html'), '<section class="slide" data-id="start"><h1>Start</h1></section>')])
  const session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    changed: deck => useEditor.setState(prev => receive(prev, { deck, recent: [] })) })
  Object.defineProperty(window, 'slidewright', { configurable: true, value: { setTravel: (_id: string, value: 'cut' | 'fly') => session.setTravel(value) } })
  try {
    useEditor.setState(prev => receive(prev, { deck: session.fullState(), recent: [] }))
    useEditor.setState({ active: 'start' })
    render(<SlidePanel />)
    const select = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Move between slides' })

    fireEvent.change(select(), { target: { value: 'fly' } })
    await waitFor(() => expect(select().value).toBe('fly'))
    await session.flush()
    const flying = await readFile(join(dir, 'deck.json'), 'utf8')
    fireEvent.change(select(), { target: { value: 'cut' } })
    await waitFor(() => expect(select().value).toBe('cut'))
    await session.flush()
    const cutting = await readFile(join(dir, 'deck.json'), 'utf8')
    await act(async () => { await session.travel(false); await session.flush() })

    expect(flying).toBe(json.replace('}', ', "travel":"fly"}'))
    expect(cutting).toBe(json)
    expect(await readFile(join(dir, 'deck.json'), 'utf8')).toBe(flying)
    expect([...select().options].map(o => o.text)).toEqual(['Cut', 'Fly across the map'])
  } finally {
    cleanup()
    useEditor.setState(initial)
    await session.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('offers View → Map for a native deck with slides to show, outside the sorter', () => {
  const deck = { slides: [{ id: 'a', hidden: false, classes: [] }], patch: { order: ['a'] }, templates: [] } as unknown as DeckState
  const map = (extra: object) => catalog({ deck, active: 'a', selected: ['a'], ...extra }).find(c => c.id === 'map')

  const editing = map({})
  const shown = map({ deckMap: true })
  const sorting = map({ sorter: true })
  const foreign = catalog({ deck: { ...deck, dialect: { id: 'revealjs' } } as unknown as DeckState, active: 'a', selected: ['a'] }).find(c => c.id === 'map')

  expect(editing).toMatchObject({ menu: 'View', label: 'Map', enabled: true, checked: false })
  expect(shown?.checked).toBe(true)
  expect(sorting?.enabled).toBe(false)
  expect(foreign?.enabled).toBe(false)
})

it('maps M in the Presenter to the Stage map', () => {
  const result = presenterKey('M', '', [])

  expect(result).toEqual({ digits: '', handled: true, command: { type: 'map' } })
})

it('relays map and travel commands to the Stage player and reports the map opening and closing', () => {
  document.body.innerHTML = '<main class="deck"><section class="slide" data-id="one"></section><section class="slide" data-id="two"></section></main>'
  document.documentElement.dataset.mode = 'present'
  window.eval(readFileSync('../../packages/runtime/src/runtime.js', 'utf8'))
  const report = vi.fn()
  const send = pageController(document.querySelector('main')!, false, report)

  send({ type: 'travel', value: 'fly' })
  const travel = window.deck.travel
  send({ type: 'map' })
  const opened = report.mock.lastCall?.[0]
  send({ type: 'map', open: false })

  expect(travel).toBe('fly')
  expect(opened).toEqual({ type: 'map', open: true, id: 'one' })
  expect(report).toHaveBeenLastCalledWith({ type: 'map', open: false, id: 'one' })
  expect(window.deck.mapOpen).toBe(false)
})

it('shows the Map button and the fly switch in the Presenter during a talk, and sends their commands', async () => {
  const slides = [{ id: 'first', title: 'First', stepCount: 0, notes: '' }]
  const deck: PresentationDeck = { id: 'session', title: 'Talk', size: { width: 1600, height: 900 },
    revision: 1, reload: 1, slides, thumbs: {}, source: { order: [], html: {} } }
  const state: ConsoleState = { play: initialState(slides), protected: true, supportsProtection: true, rehearsal: false, displays: [],
    travel: 'cut', map: true }
  const events = new EventTarget()
  const publish = <K extends keyof PresenterEvents>(name: K, detail: PresenterEvents[K]) => events.dispatchEvent(new CustomEvent(name, { detail }))
  const command = vi.fn(async () => {})
  const api: PresenterAPI = {
    command, connect: async () => { publish('deck', deck); publish('state', state) },
    on(name, fn) {
      const listener = (event: Event) => fn((event as CustomEvent).detail)
      events.addEventListener(name, listener)
      return () => events.removeEventListener(name, listener)
    }
  }
  Object.assign(window, { presenter: api })
  render(<Presenter />)

  const button = await screen.findByRole('button', { name: 'Map' })
  fireEvent.click(button)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Fly across the map' }))

  expect(button.getAttribute('aria-pressed')).toBe('true')
  expect(command.mock.calls.map(call => (call as unknown[])[0])).toEqual([{ type: 'map' }, { type: 'travel', value: 'fly' }])
})
