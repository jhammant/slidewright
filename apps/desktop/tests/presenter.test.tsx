// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RecordStatus } from '../src/renderer/features/presenter/RecordStatus'
import { Presenter } from '../src/renderer/features/presenter/Presenter'
import { initialState, reducePresentation } from '../src/shared/presentation-state'
import type { ConsoleState, PresentationDeck, PresenterAPI, PresenterCommand, PresenterEvents } from '../src/shared/presentation'

// Navigation inside deck frames is covered separately with the real runtime.
vi.mock('../src/renderer/features/presenter/Preview', () => ({
  Preview: ({ title, position }: { title: string; position: { slideId: string; step: number } }) =>
    <output aria-label={title}>{position.slideId}/{position.step}</output>
}))
afterEach(() => { cleanup(); localStorage.clear() })

it('uses the rehearsal console to advance, preserve scrolled notes, jump and adjust preferences', async () => {
  const slides = [{ id: 'first', title: 'First', stepCount: 2, notes: '<p>Pause for questions.</p>' },
    { id: 'last', title: 'Last', stepCount: 0, notes: '<p>Finish.</p>' }]
  const deck: PresentationDeck = { id: 'session', title: 'Talk', size: { width: 1600, height: 900 },
    revision: 1, reload: 1, slides, thumbs: {}, source: { order: [], html: {} } }
  const initial: ConsoleState = { play: initialState(slides), protected: true, supportsProtection: true, rehearsal: true, displays: [] }
  let state = initial
  const events = new EventTarget()
  const publish = <K extends keyof PresenterEvents>(name: K, detail: PresenterEvents[K]) =>
    events.dispatchEvent(new CustomEvent(name, { detail }))
  const command = vi.fn(async (action: PresenterCommand) => {
    if (action.type === 'next' || action.type === 'goto') state = { ...state, play: reducePresentation(slides, state.play, action, Date.now()) }
    publish('state', state)
  })
  const api: PresenterAPI = {
    command,
    connect: async () => { publish('deck', deck); publish('state', state) },
    on(name, fn) {
      const listener = (event: Event) => fn((event as CustomEvent).detail)
      events.addEventListener(name, listener)
      return () => events.removeEventListener(name, listener)
    }
  }
  Object.assign(window, { presenter: api })
  render(<Presenter />)
  const notes = await screen.findByText('Pause for questions.')
  notes.scrollTop = 37
  expect(screen.getByLabelText('Next click').textContent).toBe('first/1')

  fireEvent.keyDown(window, { key: 'ArrowRight' })
  expect(screen.getByText('Pause for questions.')).toBe(notes)
  expect(notes.scrollTop).toBe(37)
  expect(screen.getByLabelText('Next click').textContent).toBe('first/2')
  fireEvent.click(screen.getByRole('button', { name: 'Increase notes size' }))
  expect(notes.style.fontSize).toBe('26px')
  expect(localStorage.getItem('presenter.notesSize')).toBe('26')
  fireEvent.keyDown(window, { key: '2' })
  fireEvent.keyDown(window, { key: 'Enter' })
  await waitFor(() => expect(screen.getByText('End of deck')).toBeTruthy())
  expect(screen.getByLabelText('Current slide').textContent).toBe('last/0')
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(command).toHaveBeenLastCalledWith({ type: 'end', confirm: true })
})

it('lets the speaker stop while waiting for the microphone, with Pause disabled', () => {
  const command = vi.fn()
  const status = { phase: 'starting' as const, recordedMs: 0, running: false, at: 0 }
  const view = render(<RecordStatus status={status} now={1} command={command} />)
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

  fireEvent.click(button('Stop'))

  expect(button('Pause').disabled).toBe(true)
  expect(command).toHaveBeenCalledExactlyOnceWith({ type: 'record', action: 'stop' })
  view.rerender(<RecordStatus status={{ ...status, phase: 'stopping' }} now={2} command={command} />)
  expect(button('Stop').disabled).toBe(true)
})

it('revokes phone access on disconnect or reconnect and removes both listeners on close', () => {
  const command = vi.fn(async () => {})
  Object.assign(window, { presenter: { command, connect: async () => {}, on: () => () => {} } })
  const view = render(<Presenter />)

  window.dispatchEvent(new Event('offline'))
  window.dispatchEvent(new Event('online'))
  view.unmount()
  window.dispatchEvent(new Event('online'))

  expect(command.mock.calls).toEqual([[{ type: 'link', action: 'stop' }], [{ type: 'link', action: 'stop' }]])
})
