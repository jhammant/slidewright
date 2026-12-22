import { readFileSync } from 'node:fs'
import { Window, type HTMLElement } from 'happy-dom'
import { afterEach, expect, it, vi } from 'vitest'

const runtime = readFileSync(new URL('../src/runtime.js', import.meta.url), 'utf8')

interface BlockApi {
  element: HTMLElement
  id: string
  step: number
  state: unknown
  onStep(fn: (step: number) => void): void
  setState(value: unknown): void
  onState(fn: (state: unknown) => void): void
  onTeardown(fn: () => void): void
}
interface Player {
  readonly current: { id: string; step: number }
  goto(target: string | number, step?: number): void
  next(): void
  setMode(mode: 'present' | 'edit' | 'print' | 'scroll'): void
  refresh(): void
  block(name: string, setup: (element: HTMLElement, api: BlockApi) => unknown): void
  setBlockState(id: string, state: unknown): void
}

const fixture = `
  <section class="slide" data-id="calc">
    <h1>Team cost</h1>
    <div data-block="slider" data-k="size"><p>Five people</p><button type="button">More</button><input type="text" aria-label="Note"></div>
    <div data-block="slider"><p>Second</p></div>
    <p data-s="1">After</p>
  </section>
  <section class="slide" data-id="web">
    <iframe data-embed src="https://demo.example.com/app" sandbox="allow-scripts allow-same-origin" title="Demo"></iframe>
    <iframe data-embed src="https://elsewhere.example.com/" title="Other"></iframe>
  </section>
  <section class="slide" data-id="mid"><h2>Middle</h2></section>
  <section class="slide" data-id="far"><h2>Far</h2></section>
`
const windows: Window[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(windows.splice(0).map(win => win.happyDOM.close()))
})

function page(options: { mode?: string; query?: string; host?: string } = {}) {
  const win = new Window({ url: 'https://slides.test/deck/' + (options.query ?? ''), width: 960, height: 540,
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true, disableIframePageLoading: true } })
  windows.push(win)
  const doc = win.document
  if (options.mode) doc.documentElement.dataset.mode = options.mode
  if (options.host) doc.documentElement.dataset.blocks = options.host
  doc.body.innerHTML = '<main class="deck">' + fixture + '</main><script type="application/json" id="deck-manifest">' +
    JSON.stringify({ embeds: ['https://demo.example.com'] }) + '</script>'
  win.eval(runtime)
  const deck = (win as unknown as { deck: Player }).deck
  const calls: string[] = []
  const block = (id: string) => doc.querySelectorAll<HTMLElement>('[data-block]')[id === 'first' ? 0 : 1]!
  const register = (extra?: (element: HTMLElement, api: BlockApi) => void) => deck.block('slider', (element, api) => {
    calls.push('setup ' + api.id)
    element.querySelector('p')!.textContent = 'Live'
    api.onTeardown(() => calls.push('teardown ' + api.id))
    extra?.(element, api)
  })
  const frame = (title: string) => doc.querySelector<HTMLElement>('iframe[title="' + title + '"]')!
  return { win, doc, deck, calls, block, register, frame }
}

it('runs setup once per block element in present mode and tears down when leaving live modes', () => {
  const { deck, calls, register, block } = page()

  register()
  deck.refresh()
  deck.next()
  const live = [...calls]
  deck.setMode('edit')

  expect(live).toEqual(['setup calc/size', 'setup calc/1'])
  expect(calls.slice(2)).toEqual(['teardown calc/size', 'teardown calc/1'])
  expect(block('first').querySelector('p')!.textContent).toBe('Five people')
})

it('never runs blocks in edit, print or capture pages, and keeps the static markup untouched', () => {
  const edit = page({ mode: 'edit' })
  const print = page({ mode: 'print', host: 'live' })
  const capture = page({ query: '?control=capture', host: 'live' })
  const markup = print.block('first').outerHTML

  for (const view of [edit, print, capture]) view.register()

  expect([...edit.calls, ...print.calls, ...capture.calls]).toEqual([])
  expect(print.block('first').outerHTML).toBe(markup)
})

it('restores the static markup and attributes when a live deck switches to print', () => {
  const { deck, register, block } = page()
  const markup = block('first').outerHTML
  register((element) => { element.setAttribute('data-ready', ''); element.append('extra') })

  deck.setMode('print')

  expect(block('first').outerHTML).toBe(markup)
})

it('lets a host try blocks in edit mode with data-blocks="live" and stop them again', async () => {
  const { doc, calls, register, block } = page({ mode: 'edit' })
  register()

  doc.documentElement.dataset.blocks = 'live'
  await new Promise(resolve => setTimeout(resolve))
  const started = [...calls]
  delete doc.documentElement.dataset.blocks
  await new Promise(resolve => setTimeout(resolve))

  expect(started).toEqual(['setup calc/size', 'setup calc/1'])
  expect(calls.slice(2)).toEqual(['teardown calc/size', 'teardown calc/1'])
  expect(block('first').querySelector('p')!.textContent).toBe('Five people')
})

it('tells a block about its slide steps', () => {
  const { deck, register } = page()
  const steps: number[] = []
  let initial = -1
  register((_, api) => { if (api.id === 'calc/size') { initial = api.step; api.onStep(step => steps.push(step)) } })

  deck.next()
  deck.next()

  expect(initial).toBe(0)
  expect(steps).toEqual([1])
  expect(deck.current.id).toBe('web')
})

it('publishes small JSON state, receives a relayed state without echoing it, and refuses large state', () => {
  const { doc, win, deck, register } = page()
  const published: unknown[] = []
  const received: unknown[] = []
  let api: BlockApi | undefined
  doc.addEventListener('deck:block-state', event => published.push((event as unknown as InstanceType<typeof win.CustomEvent>).detail))
  register((_, handle) => { if (handle.id === 'calc/size') { api = handle; handle.onState(state => received.push(state)) } })

  api!.setState({ size: 7 })
  deck.setBlockState('calc/size', { size: 9 })

  expect(published).toEqual([{ id: 'calc/size', state: { size: 7 } }])
  expect(received).toEqual([{ size: 9 }])
  expect(api!.state).toEqual({ size: 9 })
  expect(() => api!.setState('x'.repeat(5000))).toThrow(/4 KB/)
})

it('keeps clicks and keys inside a block from moving the talk, except clicker page keys outside text fields', () => {
  const { win, deck, register, block } = page()
  register()
  const button = block('first').querySelector('button')!
  const field = block('first').querySelector('input')!
  const key = (target: HTMLElement, value: string) => target.dispatchEvent(new win.KeyboardEvent('keydown', { key: value, bubbles: true }))

  button.click()
  key(button, 'ArrowRight')
  key(button, ' ')
  key(field, 'PageDown')
  const held = deck.current
  key(button, 'PageDown')

  expect(held).toEqual({ id: 'calc', index: 0, step: 0, steps: 1 })
  expect(deck.current.step).toBe(1)
})

it('returns focus to the deck on Escape inside a block so the arrow keys work again', () => {
  const { win, deck, register, block } = page()
  register()
  const button = block('first').querySelector('button')!
  button.focus()

  button.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  const focused = win.document.activeElement
  win.document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

  expect(focused).not.toBe(button)
  expect(deck.current.step).toBe(1)
})

it('marks a block whose setup throws and still starts the others', () => {
  const { win, deck, block } = page()
  vi.spyOn(win.console, 'error').mockImplementation(() => {})
  let started = 0

  deck.block('slider', element => { if (element === block('first')) throw new Error('No data'); started++ })

  expect(block('first').getAttribute('data-block-error')).toBe('No data')
  expect(started).toBe(1)
})

it('plays listed embeds one slide away, shows placeholders elsewhere, and unloads two slides later', () => {
  const { deck, frame } = page()

  const near = frame('Demo').dataset.embedState
  const unlisted = frame('Other').getAttribute('srcdoc')
  const unlistedSandbox = frame('Other').getAttribute('sandbox')
  deck.goto('far')
  const far = frame('Demo').getAttribute('srcdoc')
  const farSandbox = frame('Demo').getAttribute('sandbox')
  deck.goto('web')

  expect(near).toBe('playing')
  expect(frame('Demo').getAttribute('sandbox')).toBe('allow-scripts allow-same-origin')
  expect(frame('Demo').getAttribute('allow')).toBe('')
  expect(unlisted).toContain('Not listed in deck.json')
  expect(unlisted).toContain('https://elsewhere.example.com/')
  expect(unlistedSandbox).toBe('allow-popups allow-popups-to-escape-sandbox')
  expect(far).toContain('https://demo.example.com/app')
  expect(farSandbox).toBe('allow-popups allow-popups-to-escape-sandbox')
  expect(frame('Demo').getAttribute('src')).toBe('https://demo.example.com/app')
  expect(frame('Demo').getAttribute('sandbox')).toBe('allow-scripts allow-same-origin')
})

it('shows embeds as placeholders with their address in edit and print modes and when the host refuses the origin', () => {
  const edit = page({ mode: 'edit' })
  const print = page({ mode: 'print', host: 'live' })
  const live = page()

  live.doc.dispatchEvent(Object.assign(new live.win.Event('securitypolicyviolation'),
    { effectiveDirective: 'frame-src', violatedDirective: 'frame-src', blockedURI: 'https://demo.example.com/app' }))

  expect(edit.frame('Demo').dataset.embedState).toBe('placeholder')
  expect(print.frame('Demo').getAttribute('srcdoc')).toContain("href='https://demo.example.com/app'")
  expect(live.frame('Demo').getAttribute('srcdoc')).toContain('Not allowed here')
})

it.each(['http://remote.example/path', 'javascript:alert(1)', 'data:text/html,<b>test</b>', 'https://name:secret@example.com/',
  'https://*.example.com/', 'https://invalid..example/'])('shows a rejected embed address as text only: %s', src => {
  const { deck, frame } = page({ mode: 'edit' })
  const replacement = frame('Demo').cloneNode(false)
  replacement.setAttribute('src', src)
  replacement.removeAttribute('data-embed-state')
  frame('Demo').replaceWith(replacement)

  deck.refresh()

  expect(replacement.getAttribute('srcdoc')).not.toContain('<a ')
  expect(replacement.getAttribute('srcdoc')).not.toContain('<b>')
  expect(replacement.getAttribute('sandbox')).toBe('')
})
