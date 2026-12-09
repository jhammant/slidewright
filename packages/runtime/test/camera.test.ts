import { readFileSync } from 'node:fs'
import { Window, type HTMLElement } from 'happy-dom'
import { afterEach, expect, it } from 'vitest'

const runtime = readFileSync(new URL('../src/runtime.js', import.meta.url), 'utf8')

interface Player {
  readonly current: { id: string }
  goto(target: string | number): void
  next(): void
  setMode(mode: 'present' | 'edit' | 'print' | 'scroll'): void
}

const fixture = `
  <section class="slide" data-id="trailhead"><h1>Trailhead</h1></section>
  <section class="slide" data-id="host"><h2>Your guide</h2><div data-camera data-k="camera" data-camera-shape="circle"></div></section>
  <section class="slide" data-id="reeds"><h2>Reeds</h2></section>
  <section class="slide" data-id="shore"><h2>Shore</h2></section>
`
const windows: Window[] = []
afterEach(async () => { await Promise.all(windows.splice(0).map(win => win.happyDOM.close())) })

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

function page(options: { mode?: string; query?: string; host?: string; device?: string; refuse?: boolean } = {}) {
  const win = new Window({ url: 'https://slides.test/deck/' + (options.query ?? ''), width: 960, height: 540,
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } })
  windows.push(win)
  const doc = win.document
  const requests: unknown[] = []
  const stopped: string[] = []
  const stream = new (win as unknown as { MediaStream: new () => object }).MediaStream()
  Object.assign(stream, { getTracks: () => [{ stop: () => stopped.push('video') }] })
  Object.defineProperty(win.navigator, 'mediaDevices', { configurable: true, value: {
    enumerateDevices: async () => [{ kind: 'videoinput', label: 'Desk camera', deviceId: 'desk' }, { kind: 'videoinput', label: 'Built-in', deviceId: 'built' }],
    getUserMedia: async (constraints: unknown) => {
      requests.push(constraints)
      if (options.refuse) throw new Error('NotAllowedError')
      return stream
    }
  } })
  if (options.mode) doc.documentElement.dataset.mode = options.mode
  if (options.host) doc.documentElement.dataset.cameras = options.host
  if (options.device) doc.documentElement.dataset.cameraDevice = options.device
  doc.body.innerHTML = '<main class="deck">' + fixture + '</main><script type="application/json" id="deck-manifest">{}</script>'
  win.eval(runtime)
  const deck = (win as unknown as { deck: Player }).deck
  const camera = doc.querySelector('[data-camera]') as unknown as HTMLElement
  return { win, doc, deck, camera, requests, stopped }
}

it('opens the camera one slide ahead while presenting and shows it inside the camera element', async () => {
  const { deck, camera, requests } = page()

  await settle()
  await settle()

  expect(deck.current.id).toBe('trailhead')
  expect(requests).toEqual([{ video: true, audio: false }])
  expect(camera.querySelector('video[data-camera-feed]')).not.toBeNull()
  expect(camera.getAttribute('data-camera-state')).toBe('live')
})

it('closes the camera and restores the element exactly once no camera is within one slide', async () => {
  const { deck, camera, stopped } = page()
  await settle()
  await settle()

  deck.goto('shore')

  expect(stopped).toEqual(['video'])
  expect(camera.outerHTML).toBe('<div data-camera="" data-k="camera" data-camera-shape="circle"></div>')
})

it('never opens a camera in edit, print or capture pages, or when the host turns cameras off', async () => {
  const views = [page({ mode: 'edit' }), page({ mode: 'print' }), page({ query: '?control=capture' }), page({ host: 'off' })]

  await settle()
  await settle()

  expect(views.flatMap(view => view.requests)).toEqual([])
  expect(views.map(view => view.camera.children.length)).toEqual([0, 0, 0, 0])
})

it('previews the camera in edit mode when the host sets data-cameras="live", and stops when it is removed', async () => {
  const { doc, deck, camera, requests, stopped } = page({ mode: 'edit' })
  deck.goto('host')

  doc.documentElement.dataset.cameras = 'live'
  await settle()
  await settle()
  const shown = camera.querySelectorAll('video').length
  delete doc.documentElement.dataset.cameras
  await settle()

  expect(requests).toHaveLength(1)
  expect(shown).toBe(1)
  expect(stopped).toEqual(['video'])
  expect(camera.children.length).toBe(0)
})

it('chooses the camera the host names by its label', async () => {
  const { requests } = page({ device: 'Desk camera' })

  await settle()
  await settle()

  expect(requests).toEqual([{ video: { deviceId: { exact: 'desk' } }, audio: false }])
})

it('leaves an empty shape and asks only once when the camera is refused', async () => {
  const { deck, camera, requests } = page({ refuse: true })
  await settle()
  await settle()

  deck.next()
  deck.next()

  expect(requests).toHaveLength(1)
  expect(camera.children.length).toBe(0)
})
