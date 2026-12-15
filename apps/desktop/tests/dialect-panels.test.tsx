// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DeckDoc } from '@slidewright/core'
import { StepsPanel } from '../src/renderer/panels/steps/StepsPanel'
import { Notes } from '../src/renderer/components/Notes'
import { initial, receive, useEditor } from '../src/renderer/store'
import type { DeckState } from '../src/shared/ipc'

const source = '<section class="slide" data-id="sky"><p>Rain</p></section>'
function state(writeNotes: boolean): DeckState {
  const slide = DeckDoc.parse(source).slides()[0]!
  return { id: 'test', manifest: { title: 'Sky', format: 'test', size: { width: 960, height: 540 } }, revision: 1, reload: 1,
    slides: [{ ...slide, stepCount: 3, notes: '<strong>Keep literal</strong>' }], templates: [], issues: [], undo: null,
    redo: null, thumbs: {}, patch: { order: ['sky'], html: { sky: source } }, dialect: {
      id: 'test', name: 'Test', move: 'left-top', steps: 'readonly', preview: 'reload', notes: 'text',
      notesLocation: 'notes.txt', writeNotes, copy: false, exportHtml: false, templates: false, rename: false,
      editableSteps: [], positioned: [] } }
}
afterEach(() => { cleanup(); useEditor.setState(initial) })

it('uses literal text for notes and identifies their file when editing is unavailable', () => {
  const apply = vi.fn(async () => [])
  Object.defineProperty(window, 'slidewright', { configurable: true, value: { apply } })
  const deck = state(true)
  useEditor.setState(receive(initial, { deck, recent: [] }))
  render(<Notes slide={deck.slides[0]!} />)
  const field = screen.getByRole('textbox', { name: 'Speaker notes' }) as HTMLTextAreaElement
  expect(field.value).toBe('<strong>Keep literal</strong>')

  fireEvent.change(field, { target: { value: '2 < 4\n- echo' } })
  fireEvent.blur(field)

  expect(apply).toHaveBeenCalledWith({ type: 'setNotes', id: 'sky', html: '2 < 4\n- echo' }, 'Edit notes')
  act(() => useEditor.setState({ deck: state(false) }))
  expect(field.readOnly).toBe(true)
  expect(screen.getByText('Read-only notes in notes.txt')).toBeTruthy()
})

it('navigates scripted steps and retains the step when a reload is published', () => {
  const deck = state(false)
  useEditor.setState(receive(initial, { deck, recent: [] }))
  render(<StepsPanel />)

  // The slide opens whole; stepping back previews the build before its last click.
  expect(useEditor.getState().allSteps).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Step back' }))
  act(() => useEditor.setState(s => receive(s, { recent: [], deck: { ...deck, revision: 2, reload: 2 } })))

  expect(useEditor.getState()).toMatchObject({ allSteps: false, step: 2 })
  expect(screen.getByText(/3 scripted steps/)).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'On load' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Step back' }))
  expect(useEditor.getState().step).toBe(1)
  for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: 'Step forward' }))
  expect(useEditor.getState()).toMatchObject({ allSteps: false, step: 3 })
  fireEvent.click(screen.getByRole('button', { name: 'Step forward' }))
  expect(useEditor.getState().allSteps).toBe(true)
})
