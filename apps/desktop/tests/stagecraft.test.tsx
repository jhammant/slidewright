// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { DeckDoc, type ElementRef } from '@slidewright/core'
import { DeckSession } from '../src/main/session'
import { FormatPanel } from '../src/renderer/panels/format/FormatPanel'
import { StepsPanel } from '../src/renderer/panels/steps/StepsPanel'
import { LensChip } from '../src/renderer/features/lens/LensChip'
import { lensIndex, lensLayer, lensTargets } from '../src/renderer/features/lens/lens'
import { frameable, receiveFrame, tiltOf } from '../src/renderer/features/frames/FramePanel'
import { focusAttribute, softens } from '../src/renderer/features/focus/focus'
import { choose, initial, receive, useEditor } from '../src/renderer/store'
import { connectAgent } from '../src/renderer/agent'
import { describe } from '../src/agent/inspect'
import { resolveRef } from '../src/agent/dom'
import type { ToAgent } from '../src/shared/agent-protocol'
import { copySample } from '../../../examples/copy-sample'

const templates = resolve('../../packages/runtime/themes/default/templates.html')
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  useEditor.setState(initial)
  for (const done of cleanups.splice(0).reverse()) await done()
})

/** The sample deck in a real session, with the editor's store and a stand-in canvas for the selection. */
async function sample(slide: string) {
  const dir = await mkdtemp(join(tmpdir(), 'sw-stagecraft-'))
  await copySample(dir)
  const stage = document.createElement('main')
  stage.className = 'deck'
  document.body.append(stage)
  const sent: ToAgent[] = []
  let ref: ElementRef | null = null
  function select(target: ElementRef | null) {
    ref = target
    useEditor.setState({ element: target && describe(resolveRef(stage, target) ?? null, stage) })
  }
  const disconnect = connectAgent(message => {
    sent.push(message)
    if (message.type === 'select') select(message.ref)
  })
  const session = await DeckSession.open(dir, { templates, changed: deck => {
    useEditor.setState(prev => receive(prev, { deck, recent: [] }))
    stage.innerHTML = useEditor.getState().html[slide] ?? ''
    select(ref)
  } })
  Object.defineProperty(window, 'slidewright', { configurable: true, value: {
    apply: session.apply.bind(session),
    setDeckFocus: (_id: string, on: boolean) => session.setDeckFocus(on)
  } })
  act(() => choose(slide))
  stage.innerHTML = useEditor.getState().html[slide]!
  cleanups.push(async () => { disconnect(); stage.remove(); await session.close(); await rm(dir, { recursive: true, force: true }) })
  return { session, sent, select: (target: ElementRef) => act(() => select(target)) }
}

it('finds the lens layer, where a new one goes and what it can cover', () => {
  // Arrange
  const doc = DeckDoc.parse('<section class="slide" data-id="s"><h2 data-k="t">T</h2><img data-k="map" src="m.png">' +
    '<div data-lens data-lens-over="map"><p data-k="inside">x</p></div><aside class="notes"><p>n</p></aside></section>')

  // Act
  const layer = lensLayer(doc, 's')!

  // Assert
  expect(layer.ref.path).toEqual([2])
  expect(lensIndex(doc, 's')).toBe(3)
  expect(lensIndex(DeckDoc.parse('<section class="slide" data-id="s"><p>a</p><aside class="notes"></aside><p>b</p></section>'), 's')).toBe(1)
  expect(lensTargets(doc, layer).map(t => t.k)).toEqual(['t', 'map'])
})

it('reads tilt and step focus settings and decides the minimal slide attribute', () => {
  // Arrange
  const doc = DeckDoc.parse('<section class="slide" data-id="s"><img style="--tilt-x: -12deg; --tilt-y: 45deg" src="a.png">' +
    '<div data-block="tide-count"></div><p>Text</p></section>')
  const [img, block, text] = doc.elements('s')

  // Act
  const tilts = [tiltOf(img!, 'x'), tiltOf(img!, 'y'), tiltOf(text!, 'x')]

  // Assert
  expect(tilts).toEqual([-12, 30, 0])
  expect([img, block, text].map(el => frameable(el!))).toEqual([true, true, false])
  expect([focusAttribute(true, false), focusAttribute(false, true), focusAttribute(true, true)]).toEqual(['step', 'none', null])
  expect([softens(null, true), softens('none', true), softens('step', false), softens(null, false)]).toEqual([true, false, true, false])
})

it('changes the lens size, shape and target from the Format tab and offers its chip on the stage', async () => {
  // Arrange
  const { session, sent, select } = await sample('tide-table')
  const layer = { slide: 'tide-table', k: 'tides' }
  render(<><FormatPanel /><LensChip /></>)
  fireEvent.click(screen.getByRole('button', { name: 'Has a lens layer' }))
  expect(sent.at(-1)).toMatchObject({ type: 'select', ref: { slide: 'tide-table', k: 'tides' } })

  // Act
  const size = screen.getByRole('spinbutton', { name: 'Lens size' })
  fireEvent.change(size, { target: { value: '400' } })
  fireEvent.blur(size)
  await waitFor(() => expect(session.doc.element(layer)?.attrs['data-lens-size']).toBe('400'))
  fireEvent.change(screen.getByRole('combobox', { name: 'Lens shape' }), { target: { value: 'square' } })
  await waitFor(() => expect(session.doc.element(layer)?.attrs['data-lens-shape']).toBe('square'))
  fireEvent.change(screen.getByRole('combobox', { name: 'Lens covers' }), { target: { value: '' } })
  await waitFor(() => expect(session.doc.element(layer)?.attrs).not.toHaveProperty('data-lens-over'))
  select({ slide: 'tide-table', k: 'title' })

  // Assert
  expect(screen.getByRole('button', { name: 'Has a lens layer' })).toBeTruthy()
  select(layer)
  expect(screen.getByText('Editing the lens layer')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(sent.at(-1)).toEqual({ type: 'select', ref: null })
})

it('frames and tilts an image with a preview while dragging, resets the tilt and takes the frame off', async () => {
  // Arrange
  const { session, sent, select } = await sample('tide-table')
  const map = { slide: 'tide-table', k: 'map' }
  select(map)
  render(<FormatPanel />)

  // Act
  fireEvent.change(screen.getByRole('combobox', { name: 'Frame' }), { target: { value: 'browser' } })
  const request = sent.at(-1)
  // The canvas measures the device-shaped box and answers.
  act(() => receiveFrame({ type: 'frameCommit', ref: map, frame: 'browser', width: 700, height: 802, offset: { x: -40, y: 0 } }))
  await waitFor(() => expect(session.doc.element(map)?.attrs['data-frame']).toBe('browser'))
  const tilt = screen.getByRole('slider', { name: 'Tilt left-right' })
  fireEvent.change(tilt, { target: { value: '-14' } })
  const preview = sent.at(-1)
  fireEvent.pointerUp(tilt)
  await waitFor(() => expect(session.doc.element(map)?.style['--tilt-x']).toBe('-14deg'))
  fireEvent.click(screen.getByRole('button', { name: 'Reset tilt' }))

  await waitFor(() => expect(session.doc.element(map)?.style).not.toHaveProperty('--tilt-x'))
  fireEvent.change(screen.getByRole('combobox', { name: 'Frame' }), { target: { value: '' } })

  // Assert
  expect(request).toMatchObject({ type: 'frameShape', ref: map, frame: 'browser' })
  expect(preview).toMatchObject({ type: 'previewStyle', props: { '--tilt-x': '-14deg' } })
  await waitFor(() => expect(session.doc.element(map)?.attrs).not.toHaveProperty('data-frame'))
  expect(session.doc.element(map)?.style).toEqual({})
  expect(screen.queryByRole('region', { name: 'Lens layer' })).toBeNull()
})

it('softens earlier steps for one slide or the whole deck from the Steps tab', async () => {
  // Arrange
  const { session } = await sample('landmarks')
  render(<StepsPanel />)
  const slideBox = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Soften earlier steps' })
  const deckBox = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Soften earlier steps on every slide' })

  // Act
  fireEvent.click(slideBox())
  await waitFor(() => expect(slideBox().checked).toBe(true))
  const slideSource = session.doc.slide('landmarks')!
  fireEvent.click(deckBox())
  await waitFor(() => expect(deckBox().checked).toBe(true))

  // Assert
  expect(session.doc.source.slice(slideSource.range.start, slideSource.range.end)).toContain('data-focus="step"')
  expect(useEditor.getState().deck?.manifest.focus).toBe('step')
  fireEvent.click(slideBox())
  await waitFor(() => expect(session.doc.source).toContain('data-id="landmarks" data-title="Trace the route" data-focus="none"'))
})
