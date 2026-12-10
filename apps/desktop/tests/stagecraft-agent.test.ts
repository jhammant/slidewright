// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { startAgent } from '../src/agent/editor'
import { layoutRect } from '../src/agent/dom'
import { layerTree } from '../src/agent/selection'
import type { FromAgent, ToAgent } from '../src/shared/agent-protocol'

const origin = 'app://editor'
const html = '<section class="slide" data-id="a"><h1 data-k="title">Tides</h1>' +
  '<img data-k="app" data-frame="phone" style="--tilt-x: 12deg" src="app.png" alt="">' +
  '<div data-lens data-k="under"><p data-k="table">High water 12:55</p></div></section>'
const messages: FromAgent[] = []
const root = document.documentElement
function send(data: ToAgent) {
  window.dispatchEvent(new MessageEvent('message', { origin, source: window.parent, data }))
}

beforeAll(() => {
  vi.spyOn(window.parent, 'postMessage').mockImplementation((message: FromAgent) => { messages.push(message) })
  document.body.innerHTML = '<main class="deck">' + html + '</main><script id="deck-manifest" type="application/json">{}</script>'
  root.dataset.mode = 'edit'
  window.eval(readFileSync('../../packages/runtime/src/runtime.js', 'utf8'))
  startAgent(origin, document.querySelector('main')!)
  send({ type: 'patch', order: ['a'], html: { a: html } })
})
afterAll(() => { vi.restoreAllMocks() })

it('shows the lens layer only while it or something inside it is selected', () => {
  // Arrange
  const states: boolean[] = []

  // Act
  send({ type: 'select', ref: { slide: 'a', k: 'table' } })
  states.push(root.hasAttribute('data-lens-edit'))
  send({ type: 'selectRefs', refs: [{ slide: 'a', k: 'under' }, { slide: 'a', k: 'title' }] })
  states.push(root.hasAttribute('data-lens-edit'))
  send({ type: 'selectRefs', refs: [{ slide: 'a', k: 'under' }], fromLayers: true })
  states.push(root.hasAttribute('data-lens-edit'))
  send({ type: 'select', ref: null })
  states.push(root.hasAttribute('data-lens-edit'))

  // Assert
  expect(states).toEqual([true, false, true, false])
})

it('names the lens layer in the Layers list', () => {
  // Arrange
  const slide = document.querySelector('section.slide')!

  // Act
  const names = layerTree(slide).map(layer => layer.name)

  // Assert
  expect(names).toContain('Lens layer')
  expect(names).not.toContain('under')
})

it('measures a tilted element without its tilt and leaves its style attribute exactly as it was', () => {
  // Arrange
  const img = document.querySelector('img')!
  const before = img.getAttribute('style')
  const transforms: string[] = []
  vi.spyOn(img, 'getBoundingClientRect').mockImplementation(() => {
    transforms.push(img.style.getPropertyValue('transform'))
    return new DOMRect(0, 0, 10, 10)
  })

  // Act
  layoutRect(img)

  // Assert
  expect(transforms).toEqual(['none'])
  expect(img.getAttribute('style')).toBe(before)
})

it('keeps the system accent on the selection outline when it is drawn again', () => {
  // Arrange
  send({ type: 'accent', color: '#aa3300' })
  const box = document.querySelector<HTMLElement>('[data-editor-selection]')!

  // Act
  send({ type: 'select', ref: { slide: 'a', k: 'title' } })
  send({ type: 'select', ref: { slide: 'a', k: 'app' } })
  send({ type: 'select', ref: { slide: 'a', k: 'title' } })

  // Assert: the colour a browser draws, as happy-dom leaves currentcolor unresolved
  const style = getComputedStyle(box)
  const drawn = /^currentcolor$/i.test(style.borderTopColor) ? style.color : style.borderTopColor
  expect(drawn).toMatch(/^(#aa3300|rgb\(170, 51, 0\))$/i)
})
