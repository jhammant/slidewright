// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DeckDoc, type Op } from '@slidewright/core'
import { FormatPanel } from '../src/renderer/panels/format/FormatPanel'
import { SlideSource } from '../src/renderer/features/arrange/SlideSource'
import { initial, useEditor } from '../src/renderer/store'
import { describe } from '../src/agent/inspect'
import type { DeckState } from '../src/shared/ipc'

const html = '<section class="slide" data-id="one"><p style="font-size:42px">First</p><p style="font-size:60px">Second</p></section>'
const other = '<section class="slide" data-id="two"><h1>Two</h1></section>'
const deck = { id: 'test', folder: '/test/deck', manifest: { size: { width: 400, height: 200 } } } as DeckState
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  useEditor.setState(initial, true)
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('shows mixed font sizes and writes both changes with a single Apply request', async () => {
  const main = document.createElement('main')
  main.innerHTML = html
  document.body.append(main)
  const members = Array.from(main.querySelectorAll('p'), el => describe(el, main)!)
  useEditor.setState({ deck, active: 'one', html: { one: html }, element: { ...members[0]!, members } })
  let doc = DeckDoc.parse(html)
  const apply = vi.fn(async (ops: Op[]) => { doc = ops.reduce((state, op) => state.apply(op).doc, doc) })
  vi.stubGlobal('slidewright', { apply })
  render(<FormatPanel />)
  const size = screen.getByRole('spinbutton', { name: 'Font size' })
  expect(size.getAttribute('placeholder')).toBe('Mixed')

  fireEvent.change(size, { target: { value: '55' } })
  fireEvent.blur(size)

  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1))
  expect(doc.elements('one').map(el => el.style['font-size'])).toEqual(['55px', '55px'])
})

it('retains invalid and conflicting source drafts across slides and pane closure', async () => {
  const applySlideSource = vi.fn()
  vi.stubGlobal('slidewright', { applySlideSource })
  useEditor.setState({ deck, active: 'one', html: { one: html, two: other }, slideSource: true })
  render(<SlideSource />)
  const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Slide HTML' })
  const invalid = html.replace('</section>', '')
  fireEvent.change(input(), { target: { value: invalid } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
  expect(screen.getByRole('alert').textContent).toContain('unclosed')
  expect(applySlideSource).not.toHaveBeenCalled()

  act(() => useEditor.setState({ active: 'two' }))
  expect(input().value).toBe(other)
  act(() => useEditor.setState({ slideSource: false }))
  const current = html.replace('First', 'Changed elsewhere')
  act(() => useEditor.setState({ active: 'one', slideSource: true, html: { one: current, two: other } }))

  expect(input().value).toBe(invalid)
  expect(screen.getByRole('alert').textContent).toContain('slide changed')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Apply' }).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
  expect(input().value).toBe(current)
  fireEvent.change(input(), { target: { value: html } })
  fireEvent.keyDown(input(), { key: 'Enter', metaKey: true })
  await waitFor(() => expect(applySlideSource).toHaveBeenCalledWith('test', 'one', current, html))
})
