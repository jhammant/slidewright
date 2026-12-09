import { readFileSync } from 'node:fs'
import { Window, type HTMLElement, type Node } from 'happy-dom'
import { afterEach, expect, it, vi } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const runtime = read('../src/runtime.js')
const runtimeCSS = read('../src/runtime.css')
const sample = '../../../examples/hello-deck/'
const example = read(sample + 'slides.html')

type Mode = 'present' | 'edit' | 'print' | 'scroll'
interface Player {
  readonly route: string
  setRoute(id: string): void
  readonly routes: { id: string }[]
  readonly backTarget?: string
  jump(id: string, step?: number): void
  back(): void
  readonly count: number
  readonly current: { id: string; index: number; step: number; steps: number }
  goto(target: string | number, step?: number | 'end'): void
  next(): void
  prev(): void
  setMode(mode: Mode): void
  refresh(): void
}

const fixture = `
  <section class="slide" data-id="gate">
    <h1>The gate</h1>
    <p data-s="1" data-s-end="2">Wait here</p>
    <p data-s="1">Look up</p>
    <p data-s="2" data-s-end="3" data-print="hide">Follow the path</p>
    <aside class="notes"><p>Open the gate.</p><p>Pause here.</p></aside>
  </section>
  <section class="slide" data-id="detour" data-hidden="false"><h2>Detour</h2></section>
  <section class="slide" data-id="bank" data-title="The far bank"><h2>A bank</h2></section>
  <section class="slide" data-id="landing"><h2>The landing</h2><p data-s="2">Arrived</p></section>
`
const windows: Window[] = []
function makeWindow(url = 'https://slides.test/deck/') {
  const win = new Window({
    url, width: 960, height: 540,
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true }
  })
  windows.push(win)
  return win
}
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(windows.splice(0).map(win => win.happyDOM.close()))
})

function page(options: { html?: string; suffix?: string; mode?: Mode; manifest?: object; dimensions?: string } = {}) {
  const win = makeWindow('https://slides.test/deck/' + (options.suffix ?? ''))
  const doc = win.document
  if (options.mode) doc.documentElement.dataset.mode = options.mode
  doc.head.innerHTML = '<style>' + runtimeCSS + '</style>'
  doc.body.innerHTML = '<main class="deck" ' + (options.dimensions ?? '') + '>' +
    (options.html ?? fixture) + '</main><script type="application/json" id="deck-manifest">' +
    JSON.stringify(options.manifest ?? {}) + '</script>'
  const boot = () => {
    win.eval(runtime)
    return (win as Window & { deck: Player }).deck
  }
  const key = (value: string) => doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: value, bubbles: true }))
  const slide = (id: string) => doc.querySelector<HTMLElement>('[data-id="' + id + '"]')!
  const shown = () => Array.from(doc.querySelectorAll('.is-on'), cue => cue.textContent)
  return { win, doc, boot, key, slide, shown }
}

it('numbers visible slides and addresses them by stable ID or zero-based visible index', () => {
  const { boot, slide } = page()
  const deck = boot()

  deck.goto(1)
  const bank = deck.current
  deck.goto('gate', 'end')
  deck.goto('detour')
  deck.goto(99)

  expect(deck.count).toBe(3)
  expect(['gate', 'detour', 'bank', 'landing'].map(id => slide(id).dataset.n)).toEqual(['1', undefined, '2', '3'])
  expect(bank).toEqual({ id: 'bank', index: 1, step: 0, steps: 0 })
  expect(deck.current).toEqual({ id: 'gate', index: 0, step: 3, steps: 3 })
  expect(slide('gate').hasAttribute('data-active')).toBe(true)
  expect(slide('bank').hasAttribute('data-active')).toBe(false)
})

it('advances shared steps, hides ended cues, and lands on the last step when going back', () => {
  const { boot, shown, slide } = page()
  const deck = boot()
  const frames = []
  for (let i = 0; i < 4; i++) {
    frames.push(shown())
    deck.next()
  }
  const nextSlide = deck.current
  deck.prev()
  const previous = deck.current
  deck.prev()

  expect(frames).toEqual([[], ['Wait here', 'Look up'], ['Look up', 'Follow the path'], ['Look up']])
  expect(nextSlide.id).toBe('bank')
  expect(previous).toEqual({ id: 'gate', index: 0, step: 3, steps: 3 })
  expect(slide('gate').dataset.step).toBe('2')
  expect(shown()).toEqual(['Look up', 'Follow the path'])
})

it('dispatches slide and step events on the slide, bubbling with the contracted details', () => {
  const { doc, win, boot, slide } = page()
  const events: unknown[] = []
  for (const type of ['deck:slide', 'deck:step']) {
    doc.addEventListener(type, event => {
      if (event instanceof win.CustomEvent) events.push([type, event.target, event.detail])
    })
  }

  const deck = boot()
  deck.next()
  deck.prev()
  deck.goto('bank')
  deck.prev()

  expect(events).toEqual([
    ['deck:slide', slide('gate'), { id: 'gate', index: 0 }],
    ['deck:step', slide('gate'), { id: 'gate', step: 1, steps: 3, direction: 1 }],
    ['deck:step', slide('gate'), { id: 'gate', step: 0, steps: 3, direction: -1 }],
    ['deck:slide', slide('bank'), { id: 'bank', index: 1 }],
    ['deck:slide', slide('gate'), { id: 'gate', index: 0 }],
    ['deck:step', slide('gate'), { id: 'gate', step: 3, steps: 3, direction: -1 }]
  ])
})

it('reads and replaces the present-mode hash while preserving the history entry and query', () => {
  const { win, boot } = page({ suffix: '?walk=short#landing/1' })
  const replace = vi.spyOn(win.history, 'replaceState')
  const deck = boot()
  const start = deck.current
  deck.next()
  deck.next()
  const endHash = win.location.hash
  deck.goto('bank')

  expect(start).toEqual({ id: 'landing', index: 2, step: 1, steps: 2 })
  expect(endHash).toBe('#landing/2')
  expect(win.location.hash).toBe('#bank')
  expect(win.location.search).toBe('?walk=short')
  expect(replace).toHaveBeenCalledTimes(2)
})

it('lets the edit query override the HTML mode, visit a hidden slide and toggle all steps live', async () => {
  const { doc, win, boot, slide, key, shown } = page({ mode: 'print', suffix: '?mode=edit#detour' })
  const deck = boot()
  key('ArrowRight')
  slide('detour').click()
  const hidden = deck.current
  deck.goto('gate', 2)
  doc.documentElement.dataset.steps = 'all'
  await win.happyDOM.waitUntilComplete()
  const all = shown()
  delete doc.documentElement.dataset.steps
  await win.happyDOM.waitUntilComplete()

  expect(doc.documentElement.dataset.mode).toBe('edit')
  expect(hidden).toEqual({ id: 'detour', index: -1, step: 0, steps: 0 })
  expect(win.location.hash).toBe('#detour')
  expect(all).toContain('Wait here')
  expect(shown()).toEqual(['Look up', 'Follow the path'])
  expect(deck.current.step).toBe(2)
})

it('prints visible slides, including ended cues, and omits print-hidden content and notes', () => {
  const { doc, win, boot, slide, key } = page({ mode: 'print' })
  const deck = boot()
  key('End')
  slide('gate').click()
  const printStep = deck.current
  const display = (selector: string) => win.getComputedStyle(doc.querySelector(selector)!).display
  const printed = ['[data-id="landing"]', '[data-hidden]', 'aside.notes', '[data-print="hide"]'].map(display)
  const allOn = [...doc.querySelectorAll('[data-s]')].every(el => el.classList.contains('is-on'))
  deck.setMode('edit')
  deck.goto('detour')
  const editDisplay = display('[data-hidden]')
  deck.setMode('present')

  expect(printStep).toMatchObject({ id: 'gate', step: 0 })
  expect(printed[0]).not.toBe('none')
  expect(printed.slice(1)).toEqual(['none', 'none', 'none'])
  expect(allOn).toBe(true)
  expect(editDisplay).not.toBe('none')
  expect(deck.current.id).toBe('bank')
  expect(display('[data-hidden]')).toBe('none')
})

it('honours present-mode keys and clicks while leaving interactive controls alone', () => {
  const { win, doc, boot, slide, key } = page()
  slide('gate').insertAdjacentHTML('beforeend', '<a><i></i></a><button>B</button><video controls></video><input><textarea></textarea><select></select>')
  const deck = boot()
  for (const control of doc.querySelectorAll('a i, button, video, input, textarea, select')) {
    control.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    control.dispatchEvent(new win.KeyboardEvent('keydown', { key: ' ', bubbles: true }))
  }
  const untouched = deck.current.step
  const states = []
  for (const value of ['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'ArrowLeft', 'ArrowUp', 'PageUp', 'End', 'Home']) {
    key(value)
    states.push([deck.current.id, deck.current.step])
  }
  slide('gate').click()

  expect(untouched).toBe(0)
  expect(states).toEqual([['gate', 1], ['gate', 2], ['gate', 3], ['bank', 0], ['gate', 3],
    ['gate', 2], ['gate', 1], ['landing', 2], ['gate', 0]])
  expect(deck.current.step).toBe(1)
})

it('refreshes additions, removals, reorders, replacements and changed steps while preserving identity', () => {
  const { boot, slide, doc } = page()
  const deck = boot()
  deck.goto('landing', 'end')
  const main = doc.querySelector('main')!
  main.prepend(slide('landing'))
  slide('landing').outerHTML = '<section class="slide" data-id="landing"><p data-s="1">New cue</p></section>'
  slide('detour').removeAttribute('data-hidden')
  slide('bank').remove()
  main.insertAdjacentHTML('beforeend', '<section class="slide" data-id="harbour"></section>')
  deck.refresh()
  const kept = deck.current
  const numbering = [...main.children].map(el => el.getAttribute('data-n'))
  slide('landing').remove()
  deck.refresh()

  expect(kept).toEqual({ id: 'landing', index: 0, step: 1, steps: 1 })
  expect(numbering).toEqual(['1', '2', '3', '4'])
  expect(deck.current.id).toBe('gate')
  expect(deck.count).toBe(3)
  expect(main.querySelectorAll('[data-active]')).toHaveLength(1)
})

function descendants(node: Node): Node[] {
  return [...node.childNodes].flatMap(child => [child, ...descendants(child)])
}

it('resolves vars as text, preserves missing fallbacks, and leaves every descendant node in place', () => {
  const html = `<section class="slide" data-id="vars"><!-- anchor -->
    <span data-var="value">source</span><span data-var="value"></span>
    <span data-var="missing"><em>fallback</em></span><span data-var="missing"></span>
    <span data-var="blank">original</span></section>`
  const { doc, boot, slide } = page({ html, manifest: { vars: { value: '<b>marsh</b>', blank: '' } } })
  const before = descendants(slide('vars'))
  const parents = before.map(node => node.parentNode)

  const deck = boot()
  const after = descendants(slide('vars'))
  const fields = Array.from(doc.querySelectorAll('span'))
  const values = fields.map(el => el.dataset.deckGenerated !== undefined ? el.dataset.deckValue : el.textContent)
  doc.getElementById('deck-manifest')!.textContent = '{}'
  deck.refresh()

  expect(values).toEqual(['<b>marsh</b>', '<b>marsh</b>', 'fallback', '', ''])
  expect(fields.map(el => el.textContent)).toEqual(['source', '', 'fallback', '', 'original'])
  expect(after).toHaveLength(before.length)
  expect(after.every((node, i) => node === before[i] && node.parentNode === parents[i])).toBe(true)
})

it.each([
  [{ size: { width: 1200, height: 600 } }, 'data-width="800" data-height="450"', 1200, 600],
  [{}, 'data-width="800" data-height="450"', 800, 450],
  [{}, '', 1920, 1080]
] as const)('sizes the stage and printed page, and refits on resize (%j, %s)', (manifest, dimensions, w, h) => {
  const { doc, win, boot } = page({ manifest, dimensions })
  boot()
  win.happyDOM.setViewport({ width: 720, height: 480 })
  win.dispatchEvent(new win.Event('resize'))

  const style = doc.querySelector('main')!.style
  expect(style.getPropertyValue('--deck-width')).toBe(w + 'px')
  expect(style.getPropertyValue('--deck-height')).toBe(h + 'px')
  expect(style.getPropertyValue('--deck-scale')).toBe(String(Math.min(720 / w, 480 / h)))
  expect(doc.head.textContent).toContain('@page { size: ' + w + 'px ' + h + 'px; margin: 0; }')
})

it('handles an empty deck and a deck with only hidden slides', () => {
  const { doc, boot } = page({ html: '' })
  const deck = boot()
  deck.next()
  deck.prev()
  doc.querySelector('main')!.innerHTML = '<section class="slide" data-id="draft" data-hidden></section>'
  deck.refresh()
  deck.setMode('edit')
  const draft = deck.current
  deck.setMode('present')

  expect(draft.id).toBe('draft')
  expect(deck.count).toBe(0)
  expect(deck.current).toEqual({ id: '', index: -1, step: 0, steps: 0 })
  expect(doc.querySelector('[data-active]')).toBeNull()
})

it('keeps the speaker notes and controls in sync with the presentation in both directions', () => {
  const { win, boot, key } = page()
  const popup = makeWindow()
  const open = vi.spyOn(win, 'open').mockReturnValue(popup)
  const deck = boot()

  key('n')
  const notes = popup.document.getElementById('notes')!.textContent
  const upcoming = popup.document.getElementById('upcoming')!.textContent
  popup.document.querySelector('button#next')!.dispatchEvent(new popup.MouseEvent('click'))
  const speakerAdvanced = deck.current.step
  deck.goto('landing')
  popup.document.querySelector('button#prev')!.dispatchEvent(new popup.MouseEvent('click'))

  expect(open).toHaveBeenCalledTimes(1)
  expect(notes).toBe('Open the gate.\nPause here.')
  expect(upcoming).toBe('The far bank')
  expect(speakerAdvanced).toBe(1)
  expect(deck.current.id).toBe('bank')
  expect(popup.document.getElementById('current')!.textContent).toBe('The far bank')
  expect(popup.document.getElementById('upcoming')!.textContent).toBe('The landing')
  expect(popup.document.getElementById('timer')!.textContent).toMatch(/^\d+:\d\d$/)
  expect(popup.document.getElementById('clock')!.textContent).toBeTruthy()
})

it('loads the shipped sample in assembly order and plays its route animation forward and back', () => {
  const { win, doc, slide } = page({ html: example, manifest: JSON.parse(read(sample + 'deck.json')) })
  doc.head.insertAdjacentHTML('afterbegin', '<style>' + read('../themes/default/theme.css') + '</style>')
  doc.head.insertAdjacentHTML('beforeend', '<style>' + read(sample + 'deck.css') + '</style>')
  const main = doc.querySelector('main')!
  const before = descendants(main)
  const parents = before.map(node => node.parentNode)

  for (const source of [runtime, read(sample + 'deck.js')]) {
    const script = doc.createElement('script')
    script.textContent = source
    doc.body.append(script)
  }
  const deck = (win as Window & { deck: Player }).deck
  const after = descendants(main)
  deck.goto('landmarks', 2)
  deck.next()
  const traced = slide('landmarks').classList.contains('crossing-traced')
  deck.prev()
  deck.setMode('print')
  const printed = [...main.children].filter(el => win.getComputedStyle(el).display !== 'none')
  const printCues = slide('landmarks').querySelectorAll('.route .is-on').length
  deck.setMode('present')

  expect(printed).toHaveLength(10)
  expect(printed).not.toContain(slide('high-water'))
  expect(printCues).toBe(3)
  expect(deck.current).toMatchObject({ id: 'landmarks', step: 2 })
  expect(after).toHaveLength(before.length)
  expect(after.every((node, i) => node === before[i] && node.parentNode === parents[i])).toBe(true)
  expect(deck.count).toBe(10)
  expect(doc.querySelector('[data-var]')!.textContent).toBe('Salt Reed Inlet')
  expect(traced).toBe(true)
  expect(slide('landmarks').classList.contains('crossing-traced')).toBe(false)
})

it('refresh drops the step marker when an editor removes a cue', () => {
  const { doc, boot } = page()
  const deck = boot()
  deck.goto('gate', 2)
  const cue = doc.querySelector('[data-s="2"][data-s-end]')!
  cue.removeAttribute('data-s')
  cue.removeAttribute('data-s-end')

  deck.refresh()

  expect(cue.classList.contains('is-on')).toBe(false)
  expect(deck.current).toMatchObject({ step: 2, steps: 2 })
})

it('opens and exits full screen from present mode and ignores the shortcut in edit mode', () => {
  const { doc, boot, key } = page()
  const request = vi.fn().mockResolvedValue(undefined)
  const exit = vi.fn().mockResolvedValue(undefined)
  Object.assign(doc.documentElement, { requestFullscreen: request })
  Object.assign(doc, { exitFullscreen: exit })
  const deck = boot()

  key('F')
  Object.defineProperty(doc, 'fullscreenElement', { value: doc.documentElement })
  key('f')
  deck.setMode('edit')
  key('F')

  expect(request).toHaveBeenCalledOnce()
  expect(exit).toHaveBeenCalledOnce()
})

it('honours hidden in every mode and leaves group and lock hints alone', () => {
  const { win, doc, boot } = page({ html: '<section class="slide" data-id="one"><div hidden style="display:flex">Hidden</div><p data-group="pair" data-locked>Visible</p></section>' })
  const player = boot()

  for (const mode of ['edit', 'present', 'print'] as const) {
    player.setMode(mode)
    expect(win.getComputedStyle(doc.querySelector('[hidden]')!).display).toBe('none')
    expect(win.getComputedStyle(doc.querySelector('p')!).display).not.toBe('none')
  }
})

const pair = `
  <section class="slide" data-id="before">
    <div data-k="map" style="color: red">North</div><p>Depart</p><b data-k="label">Day</b>
  </section>
  <section class="slide" data-id="after" data-morph data-morph-ms="610">
    <b data-k="label">Night</b><div data-k="map" style="color: blue">North</div><i>Arrive</i>
    <small data-s="1">Look up</small>
  </section>
  <section class="slide" data-id="far" data-morph><div data-k="map">North</div></section>`

// happy-dom has no layout or compositor. Supply measurements and record the actual WAAPI calls.
function compositor(win: Window) {
  const effects: { el: HTMLElement; frames: Keyframe[]; duration: number; cancel: ReturnType<typeof vi.fn>; onfinish?: () => void }[] = []
  Object.defineProperty(win.Element.prototype, 'animate', { configurable: true,
    value(this: HTMLElement, frames: Keyframe[], options: { duration: number }) {
      const effect = { el: this, frames, duration: options.duration, cancel: vi.fn() }
      effects.push(effect)
      return effect
    } })
  vi.spyOn(win.Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('main')) return new win.DOMRect(0, 0, 960, 540)
    const moved = !!this.closest('[data-id="after"]')
    const size = moved ? 50 : 100
    return new win.DOMRect(moved ? 100 : 20, 0, size, size)
  })
  return effects
}

it('pairs reordered keys, moves and restyles the match, cross-fades changed text, and removes its effects', () => {
  const { win, doc, boot, slide } = page({ html: pair })
  const effects = compositor(win)
  const map = slide('after').querySelector('[data-k="map"]')!
  const styles = () => [...doc.querySelectorAll('.slide *')].map(el => el.getAttribute('style'))
  const original = styles()
  const player = boot()

  player.next()
  expect(player.current.id).toBe('after')
  expect(effects.find(e => e.el === map)).toMatchObject({ duration: 610,
    frames: [{ color: 'red', transform: expect.stringContaining('scale(2,2)') }, { color: 'blue', transform: expect.stringContaining('scale(1,1)') }] })
  expect(effects.find(e => e.el.matches('[data-id="after"] b'))?.frames[0]).toMatchObject({ opacity: 0 })
  expect(effects.find(e => e.el.matches('[data-id="before"] b'))?.frames[1]).toMatchObject({ opacity: 0 })
  expect(effects.find(e => e.el.matches('p'))?.frames[1]).toMatchObject({ opacity: 0 })
  expect(effects.find(e => e.el.matches('i'))?.frames[0]).toMatchObject({ opacity: 0 })

  effects[0]!.onfinish!()
  expect(effects.every(effect => effect.cancel.mock.calls.length === 1)).toBe(true)
  expect(doc.querySelector('[data-morph-in], [data-morph-out]')).toBeNull()
  expect(styles()).toEqual(original)
  expect(slide('after').querySelector('[data-k="map"]')).toBe(map)
})

it('finishes on the next key, leaves the incoming build for the following click, and morphs back off the slide', () => {
  const { win, boot, key, slide } = page({ html: pair })
  const effects = compositor(win)
  const player = boot()

  key('ArrowRight')
  key('ArrowRight')
  expect(player.current).toMatchObject({ id: 'after', step: 0 })
  expect(effects.every(effect => effect.cancel.mock.calls.length)).toBe(true)
  key('ArrowRight')
  expect(slide('after').querySelector('small')?.classList.contains('is-on')).toBe(true)
  key('ArrowLeft')
  key('ArrowLeft')

  expect(player.current.id).toBe('before')
  expect(slide('before').hasAttribute('data-morph-in')).toBe(true)
})

function reduceMotion(win: Window) {
  const media = win.matchMedia.bind(win)
  vi.spyOn(win, 'matchMedia').mockImplementation(query => media(query.includes('reduced-motion') ? 'all' : query))
}

it.each(['edit', 'print', 'scroll', 'preview', 'capture', 'reduced', 'jump', 'unrelated', 'off', 'hidden-between'])(
  'does not morph for %s', scenario => {
    const suffix = ['preview', 'capture'].includes(scenario) ? '?control=' + scenario : '?mode=' + scenario
    const html = scenario === 'unrelated' ? pair.replace('data-k="map"', 'data-k="old-map"').replace('data-k="label"', 'data-k="old-label"') :
      scenario === 'off' ? pair.replace(' data-morph ', ' ') :
      scenario === 'hidden-between' ? pair.replace('</section>', '</section><section class="slide" data-id="skip" data-hidden></section>') : pair
    const { win, boot } = page({ html, suffix })
    const effects = compositor(win)
    if (scenario === 'reduced') reduceMotion(win)
    const player = boot()

    player.goto(scenario === 'jump' ? 'far' : 'after')

    expect(effects).toHaveLength(0)
  })

it('reads a linked slide at phone width, shows all cues, and updates its link as the reader scrolls', () => {
  const { doc, win, boot, slide, key, shown } = page({ suffix: '?mode=scroll#landing/1' })
  win.happyDOM.setViewport({ width: 390, height: 844 })
  const land = vi.spyOn(slide('landing'), 'scrollIntoView')
  const player = boot()
  const slides = [...doc.querySelector('main')!.children]

  expect(land).toHaveBeenCalled()
  expect(win.location.hash).toBe('#landing')
  expect(shown()).toHaveLength(4)
  expect(win.getComputedStyle(slide('gate')).display).not.toBe('none')
  expect(win.getComputedStyle(slide('detour')).display).toBe('none')
  expect(win.getComputedStyle(doc.querySelector('aside.notes')!).display).toBe('none')
  expect(doc.querySelector('main')!.style.getPropertyValue('--deck-scale')).toBe(String(390 / 1920))
  Object.assign(slide('gate'), { getBoundingClientRect: () => new win.DOMRect(0, -300, 390, 220) })
  Object.assign(slide('bank'), { getBoundingClientRect: () => new win.DOMRect(0, -80, 390, 220) })
  win.dispatchEvent(new win.Event('scroll'))
  key('ArrowDown')
  key(' ')

  expect(player.current.id).toBe('bank')
  expect(win.location.hash).toBe('#bank')
  expect(doc.querySelector('a.deck-view-toggle')?.getAttribute('href')).toContain('mode=present#bank')
  expect([...doc.querySelector('main')!.children]).toEqual(slides)
})

it('toggles the reader and keeps its current slide in the shareable address', () => {
  const { doc, win, boot } = page({ suffix: '?walk=short#bank' })
  const player = boot()

  doc.querySelector<HTMLElement>('a.deck-view-toggle')!.click()
  expect(doc.documentElement.dataset.mode).toBe('scroll')
  expect(win.location.search).toBe('?walk=short&mode=scroll')
  player.goto('landing')
  doc.querySelector<HTMLElement>('a.deck-view-toggle')!.click()

  expect(doc.documentElement.dataset.mode).toBe('present')
  expect(win.location.hash).toBe('#landing')
})

it('loops through cues, skips hidden slides, honours slide seconds, pauses and resumes for a whole interval', () => {
  vi.useFakeTimers()
  try {
    const html = fixture.replace('data-id="bank"', 'data-id="bank" data-loop-seconds=".25"')
    const { doc, win, boot, key, slide } = page({ html, manifest: { loop: true, loopSeconds: 2 } })
    Object.assign(win, { setTimeout, clearTimeout })
    const player = boot()

    vi.advanceTimersByTime(1500)
    expect(doc.documentElement.hasAttribute('data-pointer-idle')).toBe(true)
    vi.advanceTimersByTime(500)
    expect(player.current).toMatchObject({ id: 'gate', step: 1 })
    key('ArrowRight')
    vi.advanceTimersByTime(10000)
    expect(doc.querySelector('output')?.textContent).toBe('Loop paused')
    expect(player.current.step).toBe(1)
    slide('gate').click()
    vi.advanceTimersByTime(6000)
    expect(doc.querySelector('output')).toBeNull()
    expect(player.current.id).toBe('bank')
    vi.advanceTimersByTime(249)
    expect(player.current.id).toBe('bank')
    vi.advanceTimersByTime(1)
    expect(player.current.id).toBe('landing')
    vi.advanceTimersByTime(6000)

    expect(player.current).toMatchObject({ id: 'gate', step: 0 })
    player.setMode('edit')
    vi.advanceTimersByTime(10000)
    expect(player.current.step).toBe(0)
  } finally { vi.useRealTimers() }
})

it.each(['edit', 'print', 'scroll', 'present', 'preview', 'capture', 'glance', 'reduced'])('gates a URL-started loop in %s', mode => {
  vi.useFakeTimers()
  try {
    const { win, boot } = page({ suffix: '?loop=.1&mode=' + mode + '&control=' + mode })
    Object.assign(win, { setTimeout, clearTimeout })
    if (mode === 'reduced') reduceMotion(win)
    const player = boot()

    vi.advanceTimersByTime(100)

    expect(player.current.step).toBe(mode === 'present' ? 1 : 0)
    player.setMode('print')
  } finally { vi.useRealTimers() }
})

it('cross-fades matching text whose box changes proportions without stretching either copy', () => {
  const { win, boot, slide } = page({ html: pair })
  const effects = compositor(win)
  const incoming = slide('after').querySelector('[data-k="map"]')!
  const outgoing = slide('before').querySelector('[data-k="map"]')!
  Object.assign(incoming, { getBoundingClientRect: () => new win.DOMRect(100, 0, 70, 30) })
  const deck = boot()

  deck.next()

  expect(effects.find(e => e.el === incoming)?.frames[0]).toMatchObject({
    opacity: 0, transform: expect.stringContaining('translate(-160px,0px) scale(1,1)') })
  expect(effects.find(e => e.el === outgoing)?.frames[1]).toMatchObject({
    opacity: 0, transform: expect.stringContaining('translate(160px,0px) scale(1,1)') })
})

it('leaves ordinary playback manual when only a remembered loop interval is present', () => {
  vi.useFakeTimers()
  try {
    const { win, boot } = page({ manifest: { loopSeconds: .01 } })
    Object.assign(win, { setTimeout, clearTimeout })
    const deck = boot()

    deck.next()
    vi.advanceTimersByTime(1000)

    expect(deck.current).toMatchObject({ id: 'gate', step: 1 })
  } finally { vi.useRealTimers() }
})

it.each([['', true], ['?control=stage', false], ['?control=preview', false]] as const)(
  'offers the view link on its own page and not under a host (%s)', (suffix, offered) => {
    // Arrange
    const { win, boot } = page({ suffix })

    // Act
    boot()

    // Assert
    expect(!!win.document.querySelector('a.deck-view-toggle')).toBe(offered)
  })

const cuts = { routes: [{ id: 'short', title: 'Short walk' }, { id: 'full', title: 'Full walk' }] }
const routesFixture = `
  <section class="slide" data-id="start"><a href="#aside/1">Detail</a><a href="#secret">Appendix</a><i data-s="1">Go</i></section>
  <section class="slide" data-id="aside" data-exclude-routes="short"><a href="#" data-route="short">Switch cut</a><i data-s="2">Detail</i></section>
  <section class="slide" data-id="end"></section>
  <section class="slide" data-id="secret" data-hidden><a href="#@back">Return</a></section>`

it('loads a route from the query, numbers it and skips omitted and hidden slides in both directions', () => {
  const { boot, slide } = page({ manifest: cuts, html: routesFixture, suffix: '?route=short' })
  const deck = boot()

  deck.goto('start', 'end')
  deck.next()
  expect(deck.current).toMatchObject({ id: 'end', index: 1 })
  deck.prev()

  expect(deck.current).toMatchObject({ id: 'start', step: 1 })
  expect(deck.count).toBe(2)
  expect(slide('aside').dataset.n).toBeUndefined()
  expect(slide('secret').dataset.n).toBeUndefined()
  expect(deck.routes.map(r => r.id)).toEqual(['short', 'full'])
})

it('follows links exactly once and resumes at the next route slide after a detour', () => {
  const { boot, slide } = page({ manifest: cuts, html: routesFixture, suffix: '?route=short' })
  const deck = boot()
  deck.goto('start', 1)

  slide('start').querySelector<HTMLElement>('a')!.click()
  expect(deck.current).toMatchObject({ id: 'aside', step: 1, index: -1 })
  expect(deck.backTarget).toBe('start')
  deck.next()

  expect(deck.current).toMatchObject({ id: 'end', step: 0 })
  expect(deck.backTarget).toBeUndefined()
})

it.each(['link', 'key', 'api'])('returns from a hidden appendix to the original build using the %s', method => {
  const { boot, slide, key } = page({ manifest: cuts, html: routesFixture, suffix: '?route=short' })
  const deck = boot()
  deck.goto('start', 'end')

  slide('start').querySelector<HTMLElement>('[href="#secret"]')!.click()
  expect(deck.current).toMatchObject({ id: 'secret', index: -1 })
  if (method === 'link') slide('secret').querySelector<HTMLElement>('a')!.click()
  else if (method === 'key') key('Backspace')
  else deck.back()

  expect(deck.current).toMatchObject({ id: 'start', step: 1 })
  expect(deck.backTarget).toBeUndefined()
})

it('switches route from a slide link without moving the current slide', () => {
  const { boot, doc, slide } = page({ manifest: cuts, html: routesFixture })
  const deck = boot()
  const changed = vi.fn()
  doc.addEventListener('deck:route', changed)
  deck.goto('aside')

  slide('aside').querySelector<HTMLElement>('a')!.click()
  expect(deck.current).toMatchObject({ id: 'aside', index: -1 })
  expect(deck.route).toBe('short')
  deck.next()

  expect(changed).toHaveBeenCalledTimes(1)
  expect(deck.current.id).toBe('end')
})

it('uses the route for scroll layout, print layout and navigation', () => {
  const { boot, win, slide } = page({ manifest: cuts, html: routesFixture, suffix: '?mode=scroll&route=short' })
  const deck = boot()

  deck.next()
  expect(deck.current.id).toBe('end')
  expect(win.getComputedStyle(slide('aside')).display).toBe('none')
  deck.setMode('print')

  expect(win.getComputedStyle(slide('aside')).display).toBe('none')
  expect(win.getComputedStyle(slide('secret')).display).toBe('none')
})

it('loops back to the first included slide of a cut', () => {
  vi.useFakeTimers()
  try {
    const { win, boot } = page({ manifest: cuts, html: routesFixture, suffix: '?route=short&loop=1' })
    Object.assign(win, { setTimeout, clearTimeout })
    const deck = boot()

    vi.advanceTimersByTime(2000)
    expect(deck.current.id).toBe('end')
    vi.advanceTimersByTime(1000)

    expect(deck.current).toMatchObject({ id: 'start', step: 0 })
  } finally { vi.useRealTimers() }
})

it('morphs between adjacent route slides across an excluded section', () => {
  const html = pair.replace('</section>', '</section><section class="slide" data-id="aside" data-exclude-routes="short"></section>')
  const { win, boot } = page({ manifest: cuts, html, suffix: '?route=short' })
  const effects = compositor(win)
  const deck = boot()

  deck.next()

  expect(deck.current.id).toBe('after')
  expect(effects.length).toBeGreaterThan(0)
})

it('keeps the current scroll slide visible on a route switch, then drops it on the next move', () => {
  const { win, boot, slide } = page({ manifest: cuts, html: routesFixture, suffix: '?mode=scroll#aside' })
  const deck = boot()

  deck.setRoute('short')
  expect(deck.current.id).toBe('aside')
  expect(win.getComputedStyle(slide('aside')).display).not.toBe('none')
  deck.next()

  expect(deck.current.id).toBe('end')
  expect(win.getComputedStyle(slide('aside')).display).toBe('none')
})

it.each(['present', 'scroll'])('resumes at the last caller and build when an appendix has no successor in %s', mode => {
  const html = routesFixture.replace('data-id="end"></section>', 'data-id="end"><i data-s="2">Shore</i></section>')
  const { boot } = page({ manifest: cuts, html, suffix: '?mode=' + mode + '&route=short' })
  const deck = boot()
  deck.goto('end', 2)
  deck.jump('secret')

  deck.next()

  expect(deck.current).toMatchObject({ id: 'end', step: 2 })
  expect(deck.backTarget).toBeUndefined()
})

it.each(['start', 'end'])('previews the actual next destination of an appendix jump from %s', caller => {
  const { boot, win, key } = page({ html: routesFixture, manifest: cuts, suffix: '?route=short' })
  const popup = makeWindow()
  vi.spyOn(win, 'open').mockReturnValue(popup)
  const deck = boot()
  deck.goto(caller)
  deck.jump('secret')
  key('n')

  const preview = popup.document.getElementById('upcoming')!.textContent
  popup.document.querySelector<HTMLElement>('#next')!.click()

  expect(preview).toBe('end')
  expect(deck.current.id).toBe(preview)
})

it.each(['', 'data-route="short"'])('shares and refreshes the chosen route through the view toggle (%s)', dimensions => {
  const { win, boot, doc } = page({ manifest: cuts, html: routesFixture, dimensions, suffix: '?lang=en&route=short#start/1' })
  const deck = boot()

  deck.setRoute('')
  const shared = new URL(win.location.href)
  doc.querySelector<HTMLElement>('a.deck-view-toggle')!.click()
  const reopened = page({ manifest: cuts, html: routesFixture, dimensions, suffix: win.location.search + win.location.hash }).boot()

  expect(shared.searchParams.get('route') ?? '').toBe('')
  expect(shared.searchParams.get('lang')).toBe('en')
  expect(shared.hash).toBe('#start/1')
  expect(reopened.route).toBe('')
  deck.setRoute('full')
  expect(new URL(win.location.href).searchParams.get('route')).toBe('full')
})
