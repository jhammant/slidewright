import { readFileSync } from 'node:fs'
import { Window, type Element } from 'happy-dom'
import { afterEach, expect, it } from 'vitest'

const runtime = readFileSync(new URL('../src/runtime.js', import.meta.url), 'utf8')

type Stroke = { id: string; slide: string; key: string; colour: 0 | 1; points: number[] }
type Change = { type: 'stroke'; stroke: Stroke } | { type: 'remove'; ids: string[] }
interface Ink {
  readonly drawing: boolean
  readonly colour: 0 | 1
  set(options: { drawing?: boolean; colour?: 0 | 1 }): void
  pointer(phase: 'down' | 'move' | 'up', x: number, y: number): void
  undo(): void
  clearSlide(): void
  apply(change: Change): void
}
interface Player { readonly current: { id: string; step: number }; next(): void; goto(id: string, step?: number): void; ink: Ink }
type Box = { left: number; top: number; width: number; height: number }

// Two slides that morph the map, then an unrelated slide that reuses the key.
const deck = `
  <section class="slide" data-id="gate" style="--accent: #2a6f6b; background-color: rgb(250, 250, 245)">
    <h1>The gate</h1>
    <figure data-k="map"><img alt="Route"></figure>
    <div data-k="panel"><hr data-k="rule"></div>
    <p data-s="1" data-k="later">Look up</p>
  </section>
  <section class="slide" data-id="channel" data-morph style="--accent: #2a6f6b; background-color: rgb(20, 30, 32)"><figure data-k="map"></figure></section>
  <section class="slide" data-id="landing"><figure data-k="map"></figure></section>
`
const windows: Window[] = []
afterEach(async () => { await Promise.all(windows.splice(0).map(win => win.happyDOM.close())) })

function page(suffix = '') {
  const win = new Window({ url: 'https://slides.test/deck/' + suffix, width: 960, height: 540,
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } })
  windows.push(win)
  const doc = win.document
  doc.body.innerHTML = '<main class="deck">' + deck + '</main><script type="application/json" id="deck-manifest">{}</script>'
  const boxes = new Map<Element, Box>()
  /** Lay an element out at a box in client pixels. */
  const place = (selector: string, box: Box) => {
    const el = doc.querySelector(selector)!
    boxes.set(el, box)
    el.getBoundingClientRect = () => {
      const { left, top, width, height } = boxes.get(el)!
      return new win.DOMRect(left, top, width, height)
    }
  }
  // The deck is drawn at half its 1920 × 1080 design size.
  place('main', { left: 0, top: 0, width: 960, height: 540 })
  for (const id of ['gate', 'channel', 'landing']) place(`[data-id="${id}"]`, { left: 0, top: 0, width: 960, height: 540 })
  place('[data-id="gate"] [data-k="map"]', { left: 100, top: 100, width: 200, height: 100 })
  place('[data-k="panel"]', { left: 500, top: 300, width: 300, height: 120 })
  place('[data-k="rule"]', { left: 500, top: 350, width: 300, height: 2 })
  place('[data-k="later"]', { left: 100, top: 400, width: 300, height: 60 })
  place('[data-id="channel"] [data-k="map"]', { left: 600, top: 50, width: 100, height: 50 })
  place('[data-id="landing"] [data-k="map"]', { left: 0, top: 0, width: 960, height: 540 })
  // Morph cuts straight to the destination, as it does with reduced motion; ink follows either way.
  const media = win.matchMedia.bind(win)
  win.matchMedia = query => media(query.includes('reduced-motion') ? 'all' : query)
  win.eval(runtime)
  const player = (win as unknown as { deck: Player }).deck
  const changes: Change[] = []
  doc.addEventListener('deck:ink', event => changes.push((event as unknown as CustomEvent<Change>).detail))
  const key = (value: string, shiftKey = false) => {
    const event = new win.KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true })
    doc.body.dispatchEvent(event)
    return event.defaultPrevented
  }
  const pointer = (type: string, target: string, x: number, y: number) =>
    doc.querySelector(target)!.dispatchEvent(new win.PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, bubbles: true, cancelable: true }))
  const draw = (target: string, points: [number, number][]) => {
    const [first, ...rest] = points
    pointer('pointerdown', target, ...first!)
    for (const point of rest) pointer('pointermove', target, ...point)
    pointer('pointerup', target, ...points.at(-1)!)
  }
  const frame = () => new Promise(resolve => win.requestAnimationFrame(resolve))
  const paths = () => Array.from(doc.querySelectorAll('svg.deck-ink path'), path => ({
    d: path.getAttribute('d'), stroke: path.getAttribute('stroke'), width: path.getAttribute('stroke-width') }))
  const strokes = () => changes.flatMap(change => change.type === 'stroke' ? [change.stroke] : [])
  return { win, doc, player, place, key, draw, frame, paths, changes, strokes }
}

it('stores a stroke as fractions of the keyed element under it and redraws it when that element moves and resizes', async () => {
  const { win, player, place, key, draw, frame, paths, strokes } = page()
  key('d')

  draw('[data-id="gate"] [data-k="map"] img', [[150, 125], [250, 175]])
  await frame()
  const drawn = paths()
  place('[data-id="gate"] [data-k="map"]', { left: 400, top: 200, width: 400, height: 200 })
  win.dispatchEvent(new win.Event('resize'))
  await frame()

  expect(player.ink.drawing).toBe(true)
  expect(strokes().at(-1)).toMatchObject({ slide: 'gate', key: 'map', colour: 0, points: [0.25, 0.25, 0.75, 0.75] })
  expect(drawn).toEqual([{ d: 'M150 125L250 175', stroke: '#2a6f6b', width: '3' }])
  expect(paths()[0]?.d).toBe('M500 250L700 350')
})

it.each([
  ['an unkeyed element', '[data-id="gate"] h1', ''],
  ['a keyed element too thin to scale with', '[data-k="rule"]', 'panel']
])('anchors a stroke that starts on %s to its keyed parent or the slide', (_, target, anchor) => {
  const { key, draw, strokes } = page()
  key('d')

  draw(target, [[520, 351], [600, 380]])

  expect(strokes().at(-1)?.key).toBe(anchor)
})

it('smooths a stroke through the midpoints between samples and skips samples under two pixels apart', async () => {
  const { key, draw, frame, paths, strokes } = page()
  key('d')

  draw('[data-id="gate"] h1', [[0, 0], [100, 0], [101, 1], [100, 100], [200, 100]])
  await frame()

  expect(strokes().at(-1)?.points).toHaveLength(8)
  expect(paths()[0]?.d).toBe('M0 0Q100 0 100 50Q100 100 150 100L200 100')
})

it('hides ink until its step shows, carries keyed ink through a morph only, and keeps it for a return visit', async () => {
  const { player, key, draw, frame, paths } = page()
  key('d')
  player.next()
  draw('[data-k="later"]', [[110, 410], [200, 450]])
  draw('[data-id="gate"] [data-k="map"]', [[100, 100], [300, 200]])
  player.goto('gate', 0)
  await frame()
  const beforeStep = paths().length

  player.goto('channel')
  await frame()
  const morphed = paths()
  player.next()
  await frame()
  const unrelated = paths().length
  player.goto('gate', 1)
  await frame()

  expect(beforeStep).toBe(1)
  expect(morphed).toEqual([expect.objectContaining({ d: 'M600 50L700 100', stroke: '#2a6f6b' })])
  expect(unrelated).toBe(0)
  expect(paths()).toHaveLength(2)
})

it('keeps clicks from advancing while drawing, switches colour on X and removes strokes with Z and Shift+Z', async () => {
  const { doc, player, key, draw, frame, paths, changes, strokes } = page()
  key('d')
  doc.querySelector('h1')!.click()
  const stayed = player.current.step
  key('x')
  draw('[data-id="gate"] h1', [[10, 10], [60, 60]])
  draw('[data-id="gate"] h1', [[20, 20], [80, 80]])
  draw('[data-id="gate"] h1', [[30, 30], [90, 90]])
  const [first, second, third] = [...new Set(strokes().map(stroke => stroke.id))]

  key('z')
  await frame()
  const afterUndo = paths().length
  key('Z', true)
  await frame()
  key('d')
  doc.querySelector('h1')!.click()

  expect(stayed).toBe(0)
  expect(strokes()[0]?.colour).toBe(1)
  expect(afterUndo).toBe(2)
  expect(changes.filter(change => change.type === 'remove')).toEqual([{ type: 'remove', ids: [third] }, { type: 'remove', ids: [first, second] }])
  expect(paths()).toHaveLength(0)
  expect(player.current).toMatchObject({ id: 'gate', step: 1 })
})

it('picks a contrasting second colour from the slide background', async () => {
  const { player, key, frame, paths } = page()
  player.goto('channel')
  key('x')
  player.ink.pointer('down', 650, 60)
  player.ink.pointer('up', 680, 90)
  await frame()

  expect(paths()[0]?.stroke).toBe('#ffffff')
})

it('applies relayed changes without publishing them and lets a host draw for its own pointer', async () => {
  const { player, frame, paths, changes, strokes } = page('?control=preview')
  const relayed: Stroke = { id: 'k1-abc', slide: 'gate', key: 'map', colour: 0, points: [0, 0, 1, 1] }

  player.ink.apply({ type: 'stroke', stroke: relayed })
  await frame()
  const shown = paths()
  player.ink.apply({ type: 'remove', ids: ['k1-abc'] })
  player.ink.pointer('down', 10, 10)
  player.ink.pointer('move', 40, 40)
  player.ink.pointer('up', 80, 80)

  expect(shown).toEqual([expect.objectContaining({ d: 'M100 100L300 200' })])
  expect(changes.every(change => change.type === 'stroke' && change.stroke.id !== relayed.id)).toBe(true)
  expect(strokes().at(-1)).toMatchObject({ slide: 'gate', points: [10 / 960, 10 / 540, 40 / 960, 40 / 540, 80 / 960, 80 / 540].map(n => Math.round(n * 10000) / 10000) })
})

it.each(['?mode=scroll', '?mode=edit', '?control=preview'])('ignores the drawing keys in %s', suffix => {
  const { player, key } = page(suffix)

  const handled = key('d')

  expect([handled, player.ink.drawing]).toEqual([false, false])
})
