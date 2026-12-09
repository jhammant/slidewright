// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { Navigator } from '../src/renderer/components/Navigator'
import { endGlance, glanceReady, playInterval, pointerLeaves, pointerRests, previewSteps, restDelay, setDragging, stepAt, useGlance }
  from '../src/renderer/features/thumbs/store'
import thumbs from '../src/renderer/features/thumbs/contributions'
import { initial, receive, useEditor } from '../src/renderer/store'
import { copySample } from '../../../examples/copy-sample'

let session: DeckSession
let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sw-live-thumbs-'))
  await copySample(dir)
  session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
})
afterAll(async () => {
  await session.close()
  await rm(dir, { recursive: true, force: true })
})
beforeEach(() => {
  vi.useFakeTimers()
  useEditor.setState(prev => receive(prev, { deck: session.fullState(), recent: [] }))
})
afterEach(() => {
  cleanup()
  endGlance()
  setDragging(false)
  vi.useRealTimers()
  useEditor.setState(initial)
})

const tile = (id: string) => document.querySelector<HTMLElement>('[data-slide-id="' + id + '"]')!
const liveFrame = () => document.querySelector<HTMLIFrameElement>('iframe.live-thumb')
const stepLabel = () => document.querySelector('.live-step')?.textContent ?? null

it('maps the pointer from the far left to the far right of a slide onto its steps', () => {
  // Arrange
  const fractions = [0, .2, .26, .5, .76, .999, 1]

  // Act
  const steps = fractions.map(f => stepAt(f, 3))

  // Assert
  expect(steps).toEqual([0, 0, 1, 2, 3, 3, 3])
})

it('creates no live frame until the pointer rests, then shows one live page and removes it on leave', () => {
  // Arrange
  render(<Navigator />)

  // Act
  fireEvent.pointerEnter(tile('landmarks'), { pointerType: 'mouse' })
  act(() => { vi.advanceTimersByTime(restDelay - 1) })
  const early = liveFrame()
  act(() => { vi.advanceTimersByTime(1) })
  const frame = liveFrame()

  // Assert
  expect(early).toBeNull()
  expect(tile('landmarks').contains(frame)).toBe(true)
  expect(frame!.getAttribute('src')).toMatch(/^deck:\/\/[^/]+\/__page\?mode=present&control=glance&blocks=static&v=[0-9a-f]*#landmarks$/)
  expect(stepLabel()).toBe('Step 0 of 3')
  fireEvent.pointerLeave(tile('landmarks'))
  expect(liveFrame()).toBeNull()
})

it('scrubs a live thumbnail through its steps and shows no label on a slide without steps', () => {
  // Arrange
  render(<Navigator />)
  const picture = tile('landmarks').querySelector('.thumb')!
  vi.spyOn(picture, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 200, top: 0, height: 100 } as DOMRect)
  fireEvent.pointerEnter(tile('landmarks'), { pointerType: 'mouse' })
  act(() => { vi.advanceTimersByTime(restDelay) })

  // Act
  fireEvent.pointerMove(tile('landmarks'), { clientX: 120 })
  const label = stepLabel()
  fireEvent.pointerLeave(tile('landmarks'))
  fireEvent.pointerEnter(tile('welcome'), { pointerType: 'mouse' })
  act(() => { vi.advanceTimersByTime(restDelay) })

  // Assert
  expect(label).toBe('Step 2 of 3')
  expect(tile('welcome').contains(liveFrame())).toBe(true)
  expect(stepLabel()).toBeNull()
})

it('stays a picture while slides are dragged or a text field is being typed in', () => {
  // Arrange
  setDragging(true)

  // Act
  pointerRests('landmarks')
  act(() => { vi.advanceTimersByTime(restDelay) })
  const dragging = useGlance.getState().id
  setDragging(false)
  useEditor.setState({ textFocus: true })
  pointerRests('folder')
  act(() => { vi.advanceTimersByTime(restDelay) })

  // Assert
  expect(dragging).toBeNull()
  expect(useGlance.getState().id).toBeNull()
})

it('forgets a thumbnail the pointer left before the delay', () => {
  // Arrange
  pointerRests('landmarks')

  // Act
  pointerLeaves('landmarks')
  act(() => { vi.advanceTimersByTime(restDelay) })

  // Assert
  expect(useGlance.getState().id).toBeNull()
})

it('previews the steps of the selected slide once, one per second, then puts the picture back', () => {
  // Arrange
  useEditor.setState({ active: 'landmarks', selected: ['landmarks'] })
  const command = thumbs.commands.find(c => c.id === 'previewSteps')!
  const seen: number[] = []

  // Act
  const enabled = command.enabled(useEditor.getState())
  void command.run()
  glanceReady('landmarks', 3)
  pointerLeaves('landmarks')
  for (let i = 0; i < 4; i++) {
    seen.push(useGlance.getState().step)
    act(() => { vi.advanceTimersByTime(playInterval) })
  }

  // Assert
  expect(enabled).toBe(true)
  expect(seen).toEqual([0, 1, 2, 3])
  expect(useGlance.getState()).toMatchObject({ id: null, playing: false })
  expect(command.enabled({ ...useEditor.getState(), active: 'welcome' })).toBe(false)
})

it('restarts nothing when a preview is asked for again before the page is ready', () => {
  // Arrange
  previewSteps('landmarks')

  // Act
  act(() => { vi.advanceTimersByTime(playInterval * 2) })

  // Assert
  expect(useGlance.getState()).toMatchObject({ id: 'landmarks', step: 0, playing: true })
})
