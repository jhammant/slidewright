// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Presenter } from '../src/renderer/features/presenter/Presenter'
import type { PreviewInk } from '../src/renderer/features/presenter/ink'
import { initialState } from '../src/shared/presentation-state'
import type { ConsoleState, PresentationDeck, PresenterAPI, PresenterEvents } from '../src/shared/presentation'

// The preview's frame is covered with the real runtime; here it shows what it was asked to do with ink.
vi.mock('../src/renderer/features/presenter/Preview', () => ({
  Preview: ({ title, ink }: { title: string; ink?: PreviewInk }) =>
    <output aria-label={title}>{ink ? [ink.mode.drawing, ink.mode.colour, ink.edit?.action, ink.relay.replay().length].join(' ') : ''}</output>
}))
afterEach(cleanup)

it('turns drawing on and off with D or Draw, switches colour on X, asks the preview to undo or clear, and shows the keys', async () => {
  const slides = [{ id: 'first', title: 'First', stepCount: 0, notes: '' }, { id: 'last', title: 'Last', stepCount: 0, notes: '' }]
  const deck: PresentationDeck = { id: 'session', title: 'Talk', size: { width: 1600, height: 900 },
    revision: 1, reload: 1, slides, thumbs: {}, source: { order: [], html: {} } }
  const state: ConsoleState = { play: initialState(slides), protected: true, supportsProtection: true, rehearsal: false, displays: [] }
  const events = new EventTarget()
  const publish = <K extends keyof PresenterEvents>(name: K, detail: PresenterEvents[K]) =>
    act(() => { events.dispatchEvent(new CustomEvent(name, { detail })) })
  const command = vi.fn(async () => {})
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
  const preview = await screen.findByLabelText('Current slide')
  const draw = screen.getByRole('button', { name: 'Draw' })

  fireEvent.keyDown(window, { key: 'd' })
  const asked = command.mock.lastCall
  publish('inkMode', { drawing: true, colour: 0 })
  publish('ink', { type: 'stroke', stroke: { id: 'k1-a', slide: 'first', key: '', colour: 0, points: [.1, .1] } })
  fireEvent.keyDown(window, { key: 'x' })
  const colour = command.mock.lastCall
  fireEvent.keyDown(window, { key: 'z' })
  const undo = preview.textContent
  fireEvent.keyDown(window, { key: 'Z', shiftKey: true })
  const clear = preview.textContent
  fireEvent.click(draw)

  expect(asked).toEqual([{ type: 'inkMode', drawing: true }])
  expect(colour).toEqual([{ type: 'inkMode', colour: 1 }])
  expect([undo, clear]).toEqual(['true 0 undo 1', 'true 0 clearSlide 1'])
  expect(draw.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('Drawing').closest('output')?.textContent).toContain('Shift+Z clear slide')
  expect(command).toHaveBeenLastCalledWith({ type: 'inkMode', drawing: false })
})
