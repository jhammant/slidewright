// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { recordingSurface } from '../src/agent/record'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
})

it('keeps drawing the recording after a frame drawn before the deck was first painted', () => {
  // Arrange: a Slides window opened for recording, whose first frame comes before the deck is painted.
  history.replaceState(null, '', '/?record=1920x1080')
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  const drawn: Element[] = []
  let painted = false
  const context = {
    fillStyle: '',
    fillRect: vi.fn(),
    drawElementImage: vi.fn((element: Element) => {
      if (!painted) { painted = true; throw new DOMException('No cached paint record for element.', 'InvalidStateError') }
      drawn.push(element)
    })
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  const main = document.createElement('main')
  main.className = 'deck'
  document.body.append(main)
  recordingSurface(main, () => {})
  const nextFrame = () => frames.shift()!(performance.now())

  // Act
  nextFrame()
  nextFrame()

  // Assert: the first frame is black, and the loop goes on to draw the view holding the deck.
  expect(context.drawElementImage).toHaveBeenCalledTimes(2)
  expect(context.fillRect).toHaveBeenCalledTimes(2)
  expect(drawn).toEqual([main.parentElement])
  expect(frames).toHaveLength(1)
})
