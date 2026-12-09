// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { pageController } from '../src/agent/presentation'

it('drives the real player, reports Stage clicks, patches in place and keeps annotations out of slide source', () => {
  const first = '<section class="slide" data-id="first"><p data-s="1">Reveal</p></section>'
  const second = '<section class="slide" data-id="second">Finish</section>'
  document.body.innerHTML = '<main class="deck">' + first + second + '</main>'
  document.documentElement.dataset.mode = 'present'
  window.eval(readFileSync('../../packages/runtime/src/runtime.js', 'utf8'))
  const main = document.querySelector('main')!
  const runtime = window.deck
  const report = vi.fn()
  const send = pageController(main, false, report)
  const source = { order: ['first', 'second'], html: { first, second } }
  const position = { slideId: 'first', index: 0, step: 0, steps: 1 }

  send({ type: 'sync', revision: 12, source, position, blank: false })
  send({ type: 'next' })
  expect(report).toHaveBeenLastCalledWith({ type: 'current', revision: 12, current: { id: 'first', index: 0, step: 1, steps: 1 } })
  main.click()
  expect(report.mock.lastCall?.[0].current).toMatchObject({ id: 'second', step: 0 })
  send({ type: 'prev' })
  expect(runtime.current).toMatchObject({ id: 'first', step: 1 })
  send({ type: 'blank', enabled: true })
  expect(document.querySelector<HTMLElement>('[data-presentation-blank]')?.style.display).toBe('block')
  send({ type: 'blank', enabled: false })
  expect(document.querySelector<HTMLElement>('[data-presentation-blank]')?.style.display).toBe('none')

  const untouched = main.lastElementChild
  send({ type: 'sync', revision: 13, source: { ...source, html: { ...source.html, first: first.replace('Reveal', 'Changed') } },
    position: { ...position, step: 1 }, blank: false })
  expect(main.lastElementChild).toBe(untouched)
  expect(runtime.current).toMatchObject({ id: 'first', step: 1 })
  expect(main.querySelector('p')?.textContent).toBe('Changed')

  send({ type: 'mark', tool: 'pointer', phase: 'down', x: .25, y: .75 })
  const dot = document.querySelector<HTMLElement>('[aria-hidden=true] > span')!
  expect([dot.style.left, dot.style.top, dot.style.opacity]).toEqual(['25%', '75%', '1'])
  send({ type: 'mark', tool: 'pointer', phase: 'up', x: .25, y: .75 })
  expect(dot.style.opacity).toBe('0')
  send({ type: 'mark', tool: 'pointer', phase: 'down', x: .25, y: .75 })
  send({ type: 'goto', id: 'second', step: 0 })
  expect(dot.style.opacity).toBe('0')
})

it('relays ink between the runtime and the host without echoing relayed strokes', () => {
  document.body.innerHTML = '<main class="deck"><section class="slide" data-id="first"><p>Look</p></section></main>'
  document.documentElement.dataset.mode = 'present'
  window.eval(readFileSync('../../packages/runtime/src/runtime.js', 'utf8'))
  const main = document.querySelector('main')!
  main.querySelector('section')!.getBoundingClientRect = () => new DOMRect(0, 0, 800, 450)
  const report = vi.fn()
  const send = pageController(main, false, report)
  const relayed = { id: 'k1-abc', slide: 'first', key: '', colour: 0 as const, points: [.1, .1, .2, .2] }

  send({ type: 'inkMode', drawing: true, colour: 1 })
  const mode = report.mock.lastCall?.[0]
  send({ type: 'inkPointer', phase: 'down', x: .25, y: .5 })
  send({ type: 'inkPointer', phase: 'up', x: .5, y: .5 })
  const drawn = report.mock.lastCall?.[0]
  send({ type: 'inkEdit', action: 'undo' })
  const undone = report.mock.lastCall?.[0]
  report.mockClear()
  send({ type: 'ink', change: { type: 'stroke', stroke: relayed } })

  expect(mode).toEqual({ type: 'inkMode', drawing: true, colour: 1 })
  expect(drawn).toEqual({ type: 'ink', change: { type: 'stroke', stroke: expect.objectContaining({ slide: 'first', key: '', colour: 1 }) } })
  expect(undone).toEqual({ type: 'ink', change: { type: 'remove', ids: [drawn.change.stroke.id] } })
  expect(report).not.toHaveBeenCalled()
  expect(main.querySelector('svg')).toBeNull()
})

it('blocks native click and key navigation inside a presenter preview', () => {
  const main = document.createElement('main')
  const report = vi.fn()
  const runtime = { current: { id: 'one', index: 0, steps: 2, step: 0 }, next: vi.fn(), prev: vi.fn(), goto: vi.fn(), refresh: vi.fn() }
  Object.assign(window, { deck: runtime })
  const send = pageController(main, true, report)
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  const key = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })

  document.dispatchEvent(click)
  document.dispatchEvent(key)
  send({ type: 'goto', id: 'one', step: 1 })

  expect(click.defaultPrevented && key.defaultPrevented).toBe(true)
  expect(runtime.goto).toHaveBeenCalledWith('one', 1)
  expect(report).not.toHaveBeenCalled()
})
