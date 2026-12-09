import { readFileSync } from 'node:fs'
import { Window, type HTMLElement } from 'happy-dom'
import { afterEach, expect, it, vi } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const runtime = read('../src/runtime.js')
const runtimeCSS = read('../src/runtime.css')

interface Player {
  readonly current: { id: string; index: number; step: number; steps: number }
  readonly travel: 'cut' | 'fly'
  readonly mapOpen: boolean
  map(open?: boolean): void
  setTravel(value: 'cut' | 'fly'): void
  setRoute(id: string): void
  jump(id: string, step?: number): void
  back(): void
  goto(target: string | number, step?: number | 'end'): void
  next(): void
  setMode(mode: 'present' | 'edit' | 'print' | 'scroll'): void
}

const windows: Window[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(windows.splice(0).map(win => win.happyDOM.close()))
})

/** Plain slides s1 … sN. */
function plain(count: number) {
  return Array.from({ length: count }, (_, i) => '<section class="slide" data-id="s' + (i + 1) + '"><h2>Stop ' + (i + 1) + '</h2></section>').join('')
}

function page(options: { html?: string; manifest?: object; suffix?: string; reduced?: boolean } = {}) {
  const win = new Window({ url: 'https://slides.test/deck/' + (options.suffix ?? ''), width: 960, height: 540,
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } })
  windows.push(win)
  if (options.reduced) {
    const media = win.matchMedia.bind(win)
    vi.spyOn(win, 'matchMedia').mockImplementation(query => media(query.includes('reduced-motion') ? 'all' : query))
  }
  const doc = win.document
  doc.head.innerHTML = '<style>' + runtimeCSS + '</style>'
  doc.body.innerHTML = '<main class="deck">' + (options.html ?? plain(10)) + '</main><script type="application/json" id="deck-manifest">' +
    JSON.stringify(options.manifest ?? { travel: 'fly' }) + '</script>'
  win.eval(runtime)
  const deck = (win as unknown as { deck: Player }).deck
  const slide = (id: string) => doc.querySelector<HTMLElement>('[data-id="' + id + '"]')!
  const spot = (id: string) => {
    const style = slide(id).style
    return style.getPropertyValue('--map-x') === '' ? undefined
      : { x: Number(style.getPropertyValue('--map-x')), y: Number(style.getPropertyValue('--map-y')) }
  }
  const main = doc.querySelector<HTMLElement>('main.deck')!
  const camera = () => ({ x: Number(main.style.getPropertyValue('--camera-x')), y: Number(main.style.getPropertyValue('--camera-y')),
    zoom: Number(main.style.getPropertyValue('--camera-zoom')) })
  const key = (value: string) => doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: value, bubbles: true }))
  const plane = () => doc.documentElement.hasAttribute('data-plane')
  return { win, doc, deck, slide, spot, main, camera, key, plane }
}

it('lays the route out in rows that snake, with even gaps, shaped like a slide', () => {
  const { spot } = page()

  const spots = Array.from({ length: 10 }, (_, i) => spot('s' + (i + 1)))

  const across = 1920 + 270, down = 1080 + 270
  expect(spots).toEqual([
    { x: 0, y: 0 }, { x: across, y: 0 }, { x: 2 * across, y: 0 }, { x: 3 * across, y: 0 },
    { x: 3 * across, y: down }, { x: 2 * across, y: down }, { x: across, y: down }, { x: 0, y: down },
    { x: 0, y: 2 * down }, { x: across, y: 2 * down }
  ])
})

it.each([10, 24, 45, 60, 80])('makes a map of %i slides roughly the shape of the screen', count => {
  const { spot } = page({ html: plain(count) })

  const spots = Array.from({ length: count }, (_, i) => spot('s' + (i + 1))!)
  const width = Math.max(...spots.map(s => s.x)) + 1920
  const height = Math.max(...spots.map(s => s.y)) + 1080

  expect(new Set(spots.map(s => s.x + ',' + s.y)).size).toBe(count)
  expect(width / height / (16 / 9)).toBeGreaterThan(0.6)
  expect(width / height / (16 / 9)).toBeLessThan(1.5)
})

it('stacks a slide that morphs from the previous one on top of it, so the camera stays while the morph plays', () => {
  const { deck, spot, slide, camera } = page({ html: `
    <section class="slide" data-id="before"><p data-k="marker">Landing</p></section>
    <section class="slide" data-id="after" data-morph><p data-k="marker">Landing</p></section>
    <section class="slide" data-id="unrelated" data-morph><p data-k="other">Elsewhere</p></section>` })
  const start = camera()

  deck.next()

  expect(spot('after')).toEqual(spot('before'))
  expect(spot('unrelated')).toEqual({ x: 2190, y: 0 })
  expect(slide('before').hasAttribute('data-map-under')).toBe(true)
  expect(slide('after').hasAttribute('data-map-under')).toBe(false)
  expect(deck.current.id).toBe('after')
  expect(camera()).toEqual(start)
})

it('puts off-route slides that a link reaches in a group below the path and leaves other hidden slides off the map', () => {
  const { deck, spot, slide } = page({ manifest: { travel: 'fly', routes: [{ id: 'short', title: 'Short' }] }, html: `
    <section class="slide" data-id="one"><a href="#appendix">Details</a></section>
    <section class="slide" data-id="appendix" data-exclude-routes="short"><a href="#deeper/1">More</a></section>
    <section class="slide" data-id="deeper" data-hidden><p data-s="1">Deep</p></section>
    <section class="slide" data-id="two"></section>
    <section class="slide" data-id="unseen" data-hidden></section>` })

  deck.setRoute('short')

  expect(spot('one')).toEqual({ x: 0, y: 0 })
  expect(spot('two')).toEqual({ x: 2190, y: 0 })
  expect(spot('appendix')!.y).toBeGreaterThan(1080 + 270)
  expect(spot('deeper')!.y).toBe(spot('appendix')!.y)
  expect(spot('unseen')).toBeUndefined()
  expect(slide('unseen').hasAttribute('data-on-map')).toBe(false)
})

it('pans to a near slide, arcs for a long hop or a link, and cross-fades with reduced motion', () => {
  const { deck, main, camera, spot } = page()

  deck.next()
  const near = main.dataset.camera
  const after = camera()
  deck.goto('s6')
  const far = main.dataset.camera
  deck.jump('s7')
  const linked = main.dataset.camera
  deck.back()
  const back = main.dataset.camera
  const reduced = page({ reduced: true })
  reduced.deck.next()

  expect(near).toBe('pan')
  expect(after).toEqual({ x: spot('s2')!.x + 960, y: spot('s2')!.y + 540, zoom: 1 })
  expect(far).toBe('arc')
  expect(linked).toBe('arc')
  expect(back).toBe('arc')
  expect(deck.current.id).toBe('s6')
  expect(reduced.main.dataset.camera).toBe('fade')
})

it('keeps slides at rest still and out of keyboard reach, and only the current one active', () => {
  const { deck, slide } = page()

  deck.goto('s3')

  expect(slide('s3').hasAttribute('inert')).toBe(false)
  expect(['s2', 's4', 's10'].map(id => slide(id).hasAttribute('inert'))).toEqual([true, true, true])
  expect(slide('s3').hasAttribute('data-active')).toBe(true)
})

it('pulls back to the whole map with M, moves the outline with arrows and flies in with Enter', () => {
  const { deck, doc, key, camera, slide } = page({ manifest: { travel: 'fly', routes: [{ id: 'walk', title: 'Full walk' }] }, suffix: '?route=walk' })
  const events: boolean[] = []
  doc.addEventListener('deck:map', event => events.push((event as unknown as CustomEvent<{ open: boolean }>).detail.open))
  deck.goto('s2')

  key('m')
  const open = { mapOpen: deck.mapOpen, zoom: camera().zoom, label: doc.querySelector('.deck-map-label')?.textContent,
    inert: slide('s2').hasAttribute('inert'), visited: slide('s1').hasAttribute('data-visited') }
  key('ArrowRight')
  const moved = doc.querySelector('.deck-map-label')?.textContent
  key('Enter')

  expect(open).toEqual({ mapOpen: true, zoom: expect.any(Number), label: 'Map · Full walk — 2 of 10: Stop 2', inert: true, visited: true })
  expect(open.zoom).toBeLessThan(0.3)
  expect(moved).toBe('Map · Full walk — 3 of 10: Stop 3')
  expect(deck.current.id).toBe('s3')
  expect(deck.mapOpen).toBe(false)
  expect(doc.querySelector('.deck-map')).toBeNull()
  expect(camera().zoom).toBe(1)
  expect(events).toEqual([true, false])
})

it('flies back to where you were with Escape or M, and Next from the map goes on from there', () => {
  const { deck, key } = page()
  deck.goto('s4')

  key('m')
  key('ArrowDown')
  key('Escape')
  const escaped = deck.current.id
  deck.map()
  key('ArrowLeft')
  key('m')
  const toggled = deck.current.id
  deck.map(true)
  deck.next()

  expect(escaped).toBe('s4')
  expect(toggled).toBe('s4')
  expect(deck.current.id).toBe('s5')
  expect(deck.mapOpen).toBe(false)
})

it('keeps ink on its slide when the map opens and never starts a stroke on the map', async () => {
  // Arrange: slides lie at the camera's zoom, so ink drawn on s2 must shrink with it on the map.
  const { win, doc, deck, key, main } = page()
  vi.spyOn(win.Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
    const zoom = Number(main.style.getPropertyValue('--camera-zoom') || 1)
    return new win.DOMRect(0, 0, 960 * zoom, 540 * zoom)
  })
  const frame = () => new Promise(resolve => win.requestAnimationFrame(resolve))
  const changes: unknown[] = []
  doc.addEventListener('deck:ink', event => changes.push((event as unknown as CustomEvent).detail))
  const draw = (target: HTMLElement) => {
    for (const [type, x, y] of [['pointerdown', 100, 100], ['pointermove', 300, 200], ['pointerup', 300, 200]] as const) {
      target.dispatchEvent(new win.PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, bubbles: true, cancelable: true }))
    }
  }
  const path = () => doc.querySelector('svg.deck-ink path')?.getAttribute('d')
  deck.goto('s2')
  key('d')
  draw(doc.querySelector<HTMLElement>('[data-id="s2"]')!)
  await frame()
  const drawn = { path: path(), changes: changes.length }

  // Act
  key('m')
  await frame()
  const onMap = path()
  draw(doc.querySelector<HTMLElement>('[data-id="s5"]')!)
  await frame()

  // Assert
  expect(drawn.changes).toBeGreaterThan(0)
  expect(drawn.path).toMatch(/^M100 100/)
  expect(deck.mapOpen).toBe(true)
  expect(onMap).not.toBe(drawn.path)
  expect(Number(onMap?.match(/^M([\d.]+)/)?.[1])).toBeCloseTo(100 * Number(main.style.getPropertyValue('--camera-zoom')), 0)
  expect(changes).toHaveLength(drawn.changes)
  expect(doc.querySelectorAll('svg.deck-ink path')).toHaveLength(1)
})

it('re-lays the map when the route changes and shows the route name', () => {
  const { deck, spot, doc } = page({ manifest: { travel: 'fly', routes: [{ id: 'short', title: 'Short walk' }] }, html: plain(4).replace('data-id="s2"', 'data-id="s2" data-exclude-routes="short"') })
  deck.map(true)
  const before = { s3: spot('s3'), label: doc.querySelector('.deck-map-label')?.textContent }

  deck.setRoute('short')

  expect(before).toEqual({ s3: { x: 2190, y: 1350 }, label: 'Map · All slides — 1 of 4: Stop 1' })
  expect(spot('s3')).toEqual({ x: 2190, y: 0 })
  expect(spot('s2')).toBeUndefined()
  expect(doc.querySelector('.deck-map-label')?.textContent).toBe('Map · Short walk — 1 of 3: Stop 1')
})

it('opens the map on a deck that cuts and returns to cutting after the flight back', async () => {
  const { deck, plane, win, slide } = page({ manifest: {} })

  const before = plane()
  deck.map(true)
  const during = { plane: plane(), placed: slide('s5').hasAttribute('data-on-map') }
  deck.goto('s5')
  await win.happyDOM.waitUntilComplete()
  await vi.waitFor(() => expect(plane()).toBe(false))

  expect(before).toBe(false)
  expect(during).toEqual({ plane: true, placed: true })
  expect(deck.current.id).toBe('s5')
  expect(slide('s5').hasAttribute('data-on-map')).toBe(false)
})

it('can be switched off and on during a talk, and reader, loop, preview and print ignore it', () => {
  const fly = page()
  fly.deck.setTravel('cut')
  const off = { plane: fly.plane(), placed: fly.slide('s2').hasAttribute('data-on-map'), inert: fly.slide('s2').hasAttribute('inert') }
  fly.deck.setTravel('fly')
  const on = fly.plane()
  fly.deck.setMode('print')
  const print = fly.plane()

  const ignored = ['?mode=scroll', '?loop=3', '?control=preview'].map(suffix => page({ suffix }).plane())
  const query = page({ manifest: {}, suffix: '?travel=fly' })

  expect(off).toEqual({ plane: false, placed: false, inert: false })
  expect(on).toBe(true)
  expect(print).toBe(false)
  expect(ignored).toEqual([false, false, false])
  expect(query.deck.travel).toBe('fly')
  expect(query.plane()).toBe(true)
})
