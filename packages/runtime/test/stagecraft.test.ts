import { readFileSync } from 'node:fs'
import { Window, type HTMLElement } from 'happy-dom'
import { afterEach, expect, it, vi } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const runtime = read('../src/runtime.js')
const runtimeCSS = read('../src/runtime.css')

interface Player {
  readonly current: { id: string; step: number; steps: number }
  goto(target: string | number, step?: number | 'end'): void
  next(): void
  setMode(mode: 'present' | 'edit' | 'print' | 'scroll'): void
  setLens(point: { x: number; y: number } | null): void
}

const windows: Window[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(windows.splice(0).map(win => win.happyDOM.close()))
})

function page(html: string, options: { manifest?: object; mode?: string } = {}) {
  const win = new Window({ url: 'https://slides.test/deck/' + (options.mode ? '?mode=' + options.mode : ''), width: 960, height: 540,
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } })
  windows.push(win)
  const doc = win.document
  doc.head.innerHTML = '<style>' + runtimeCSS + '</style>'
  doc.body.innerHTML = '<main class="deck">' + html + '</main><script type="application/json" id="deck-manifest">' +
    JSON.stringify(options.manifest ?? {}) + '</script>'
  // happy-dom has no layout: the slide fills the 960 by 540 window at half the design size.
  vi.spyOn(win.Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('[data-k="map"]')) return new win.DOMRect(100, 50, 400, 200)
    return new win.DOMRect(0, 0, 960, 540)
  })
  Object.defineProperty(win.HTMLElement.prototype, 'offsetWidth', { configurable: true,
    get(this: HTMLElement) { return this.matches('[data-frame]') ? 640 : 1920 } })
  const boot = () => { win.eval(runtime); return (win as Window & { deck: Player }).deck }
  const frame = () => new Promise(resolve => win.requestAnimationFrame(resolve))
  const pointer = (type: string, x: number, y: number, init: object = {}) =>
    doc.dispatchEvent(new win.PointerEvent(type, { clientX: x, clientY: y, bubbles: true, ...init }))
  const softened = () => Array.from(doc.querySelectorAll('.is-earlier'), el => el.textContent)
  return { win, doc, boot, frame, pointer, softened }
}

const steps = (focus = ' data-focus="step"') => `
  <section class="slide" data-id="tide"${focus}>
    <h2>Tide times</h2>
    <p data-s="1">Low water</p>
    <div data-s="2">Slack water <span data-s="3">turns</span></div>
    <p data-s="3">High water</p>
  </section>
  <section class="slide" data-id="after"><p data-s="1">Next</p></section>`

it('softens earlier steps while the newest one and ordinary content stay sharp, through the last step', () => {
  // Arrange
  const { boot, softened } = page(steps())
  const deck = boot()
  const seen: string[][] = []

  // Act
  for (let i = 0; i < 3; i++) { deck.next(); seen.push(softened()) }

  // Assert
  expect(seen).toEqual([[], ['Low water'], ['Low water']])
  expect(deck.current).toMatchObject({ id: 'tide', step: 3 })
})

it('takes focus from deck.json for every slide unless a slide opts out', () => {
  // Arrange
  const inherited = page(steps(''), { manifest: { focus: 'step' } })
  const optedOut = page(steps(' data-focus="none"'), { manifest: { focus: 'step' } })
  const plain = page(steps(''))

  // Act
  const results = [inherited, optedOut, plain].map(({ boot, softened }) => {
    const deck = boot()
    deck.goto('tide', 2)
    return softened()
  })

  // Assert
  expect(results).toEqual([['Low water'], [], []])
})

it('keeps every step sharp in print and scroll layouts', () => {
  // Arrange
  const { boot, softened } = page(steps())
  const deck = boot()
  deck.goto('tide', 3)

  // Act
  deck.setMode('print')
  const printed = softened()
  deck.setMode('scroll')
  const scrolled = softened()

  // Assert
  expect(printed).toEqual([])
  expect(scrolled).toEqual([])
})

const lens = (attrs = '') => `
  <section class="slide" data-id="map-slide">
    <img data-k="map" src="map.svg" alt="Map">
    <div data-lens data-k="tides"${attrs}><p>Tide table</p></div>
  </section>
  <section class="slide" data-id="plain"><p>No lens</p></section>`

it('shows the lens under the pointer in design pixels and hides it when the pointer leaves', async () => {
  // Arrange
  const { doc, boot, frame, pointer } = page(lens())
  boot()
  const layer = doc.querySelector<HTMLElement>('[data-lens]')!

  // Act
  pointer('pointermove', 480, 270)
  await frame()
  const shown = { on: layer.classList.contains('lens-on'), x: layer.style.getPropertyValue('--lens-x'),
    y: layer.style.getPropertyValue('--lens-y'), size: layer.style.getPropertyValue('--lens-size') }
  pointer('pointerout', 480, 270)
  await frame()

  // Assert
  expect(shown).toEqual({ on: true, x: '960px', y: '540px', size: '260px' })
  expect(layer.classList.contains('lens-on')).toBe(false)
  expect(doc.documentElement.hasAttribute('data-lens-slide')).toBe(true)
})

it('switches the lens off and on with L and follows a host pointer given as fractions of the slide', async () => {
  // Arrange
  const { doc, win, boot, frame, pointer } = page(lens(' data-lens-size="300"'))
  const deck = boot()
  const layer = doc.querySelector<HTMLElement>('[data-lens]')!
  const key = (value: string) => doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: value, bubbles: true }))
  pointer('pointermove', 100, 100)
  await frame()

  // Act
  key('l')
  const off = layer.classList.contains('lens-on')
  key('L')
  deck.setLens({ x: .25, y: .5 })
  const remote = [layer.classList.contains('lens-on'), layer.style.getPropertyValue('--lens-x'), layer.style.getPropertyValue('--lens-size')]
  deck.setLens(null)

  // Assert
  expect(off).toBe(false)
  expect(remote).toEqual([true, '480px', '300px'])
  expect(layer.classList.contains('lens-on')).toBe(true)
})

it('puts the lens away while the ink pen is on, so the pointer only draws, and brings it back when the pen is put down', async () => {
  // Arrange
  const { doc, win, boot, frame, pointer } = page(lens())
  const deck = boot()
  const layer = doc.querySelector<HTMLElement>('[data-lens]')!
  const key = (value: string) => doc.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
  pointer('pointermove', 480, 270)
  await frame()
  const before = layer.classList.contains('lens-on')

  // Act
  key('d')
  pointer('pointermove', 400, 200)
  await frame()
  deck.setLens({ x: .5, y: .5 })
  const drawing = layer.classList.contains('lens-on')
  key('d')
  await frame()

  // Assert
  expect(before).toBe(true)
  expect(drawing).toBe(false)
  expect(layer.classList.contains('lens-on')).toBe(true)
})

it('covers exactly the element named by data-lens-over and never shows outside present mode', async () => {
  // Arrange
  const { doc, boot, frame, pointer } = page(lens(' data-lens-over="map"'))
  const deck = boot()
  const layer = doc.querySelector<HTMLElement>('[data-lens]')!
  const box = ['left', 'top', 'width', 'height'].map(side => layer.style.getPropertyValue('--lens-' + side))

  // Act
  deck.setMode('print')
  pointer('pointermove', 480, 270)
  await frame()

  // Assert
  expect(box).toEqual(['200px', '100px', '800px', '400px'])
  expect(layer.classList.contains('lens-on')).toBe(false)
})

it('puts the lens away on a slide without one', async () => {
  // Arrange
  const { doc, boot, frame, pointer } = page(lens())
  const deck = boot()
  pointer('pointermove', 480, 270)
  await frame()

  // Act
  deck.goto('plain')

  // Assert
  expect(doc.querySelector('.lens-on')).toBeNull()
  expect(doc.documentElement.hasAttribute('data-lens-slide')).toBe(false)
})

it('sizes device frames in hundredths of the element width', () => {
  // Arrange
  const { doc, boot } = page(`<section class="slide" data-id="demo">
    <img data-frame="phone" src="app.png" alt="App"><div style="--tilt-x: 12deg">Tilted</div></section>`)

  // Act
  boot()

  // Assert
  expect(doc.querySelector<HTMLElement>('[data-frame]')!.style.getPropertyValue('--frame-unit')).toBe('6.4px')
  expect(doc.querySelector<HTMLElement>('div')!.style.getPropertyValue('--frame-unit')).toBe('19.2px')
})

it('looks at a tilt from 1.6 times the element mean size, so wide and tall devices turn alike', () => {
  // Arrange
  const { win, doc, boot } = page(`<section class="slide" data-id="demo">
    <img data-frame="laptop" src="app.png" alt="App"><div style="--tilt-x: 12deg">Tilted</div></section>`)
  Object.defineProperty(win.HTMLElement.prototype, 'offsetHeight', { configurable: true,
    get(this: HTMLElement) { return this.matches('[data-frame]') ? 360 : 0 } })

  // Act
  boot()

  // Assert
  expect(doc.querySelector<HTMLElement>('[data-frame]')!.style.getPropertyValue('--frame-depth')).toBe('768px')
  expect(doc.querySelector<HTMLElement>('div')!.style.getPropertyValue('--frame-depth')).toBe('')
})

it('watches the border box of each frame, which its own bezel cannot resize', () => {
  // Arrange
  const { win, boot } = page(`<section class="slide" data-id="demo"><img data-frame="laptop" src="app.png" alt="App"></section>`)
  const observe = vi.spyOn(win.ResizeObserver.prototype, 'observe')

  // Act
  boot()

  // Assert
  expect(observe).toHaveBeenCalledWith(expect.anything(), { box: 'border-box' })
})
