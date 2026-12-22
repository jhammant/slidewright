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

it('cancels a pending microphone start and stops its tracks without starting a recorder', async () => {
  // Arrange: microphone permission is still pending when the presenter chooses Stop.
  history.replaceState(null, '', '/?record=1920x1080')
  const track = { stop: vi.fn() }
  let grant!: (stream: MediaStream) => void
  const getUserMedia = vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve }))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  const Recorder = Object.assign(vi.fn(), { isTypeSupported: () => true })
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: vi.fn(), drawElementImage: vi.fn()
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  const main = document.createElement('main')
  document.body.append(main)
  const report = vi.fn()
  const command = recordingSurface(main, report)!

  // Act
  command({ type: 'record', action: 'start' })
  command({ type: 'record', action: 'stop' })
  grant({ getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream)
  await vi.waitFor(() => expect(track.stop).toHaveBeenCalledOnce())

  // Assert
  expect(Recorder).not.toHaveBeenCalled()
  expect(report).toHaveBeenCalledWith({ type: 'recording', event: 'stopped' })
})
