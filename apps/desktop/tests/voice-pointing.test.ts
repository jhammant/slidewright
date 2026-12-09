// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { startAgent } from '../src/agent/editor'
import type { FromAgent, ToAgent } from '../src/shared/agent-protocol'

describe('voice review pointing on the canvas', () => {
  const origin = 'app://editor'
  const html = '<section class="slide" data-id="a"><h1 data-k="title">Quarterly results</h1>' +
    '<p>See <a href="#b">the chart</a> later.</p><img src="assets/x.png"></section>\n' +
    '<section class="slide" data-id="b"><h2>Chart</h2></section>'
  const messages: FromAgent[] = []
  const send = (data: ToAgent) => window.dispatchEvent(new MessageEvent('message', { origin, source: window.parent, data }))
  const click = (el: Element, init: MouseEventInit = {}) =>
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }))
  const badges = () => Array.from(document.querySelectorAll('[data-voice-pin]'), b => b.textContent)

  beforeAll(() => {
    vi.spyOn(window.parent, 'postMessage').mockImplementation((message: FromAgent) => { messages.push(message) })
    document.body.innerHTML = '<main class="deck">' + html + '</main><script id="deck-manifest" type="application/json">{}</script>'
    document.documentElement.dataset.mode = 'edit'
    window.eval(readFileSync('../../packages/runtime/src/runtime.js', 'utf8'))
    startAgent(origin, document.querySelector('main')!)
    send({ type: 'patch', order: ['a', 'b'], html: {} })
    send({ type: 'goto', id: 'a', step: 0 })
  })
  beforeEach(() => { messages.length = 0 })
  afterAll(() => { vi.restoreAllMocks() })

  it('pins a heading instead of selecting it, with a label and a design point', () => {
    // Arrange
    send({ type: 'pointing', value: true })
    messages.length = 0

    // Act
    click(document.querySelector('h1')!)

    // Assert
    expect(messages).toEqual([{ type: 'pin', ref: { slide: 'a', k: 'title', path: [0] }, tag: 'h1',
      label: 'Heading “Quarterly results”', point: expect.objectContaining({ x: expect.any(Number) }) }])
    expect(document.documentElement.hasAttribute('data-pointing')).toBe(true)
  })

  it('pins the text block around a link and does not follow it', () => {
    // Act
    const followed = click(document.querySelector('a')!)

    // Assert
    expect(followed).toBe(false)
    expect(messages).toEqual([expect.objectContaining({ type: 'pin', ref: { slide: 'a', path: [1] }, tag: 'p', label: 'Text “See the chart later.”' })])
  })

  it('pins the exact element with Cmd held', () => {
    // Act
    click(document.querySelector('a')!, { metaKey: true })

    // Assert
    expect(messages).toEqual([expect.objectContaining({ ref: { slide: 'a', path: [1, 0] }, label: 'Link “the chart”' })])
  })

  it('pins empty slide area on the point', () => {
    // Act
    click(document.querySelector('section[data-id="a"]')!)

    // Assert
    expect(messages).toEqual([{ type: 'pin', ref: null, label: expect.stringMatching(/^Empty area/), point: expect.any(Object) }])
  })

  it('never starts text editing, dragging or a context menu', () => {
    // Arrange
    const heading = document.querySelector('h1')!

    // Act
    heading.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    heading.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    heading.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))

    // Assert
    expect(heading.hasAttribute('contenteditable')).toBe(false)
    expect(messages).toEqual([])
  })

  it('draws badges only for pins on the showing slide and removes a pin when its badge is clicked', () => {
    // Arrange
    send({ type: 'pins', pins: [{ n: 1, slide: 'a', ref: { slide: 'a', k: 'title' }, point: { x: 0, y: 0 } },
      { n: 2, slide: 'b', point: { x: 5, y: 5 } }, { n: 4, slide: 'a', point: { x: 50, y: 60 } }] })

    // Act
    const onA = badges()
    send({ type: 'goto', id: 'b', step: 0 })
    const onB = badges()
    send({ type: 'goto', id: 'a', step: 0 })
    click(document.querySelector('[data-voice-pin="4"]')!)

    // Assert
    expect(onA).toEqual(['1', '4'])
    expect(onB).toEqual(['2'])
    expect(messages.filter(m => m.type === 'unpin' || m.type === 'pin')).toEqual([{ type: 'unpin', n: 4 }])
    expect(document.querySelector('main')!.innerHTML).not.toContain('data-voice-pin')
  })

  it('behaves exactly as before when pointing is off, and keeps badges after a re-render', () => {
    // Arrange
    send({ type: 'pointing', value: false })
    messages.length = 0

    // Act
    click(document.querySelector('h1')!)
    send({ type: 'patch', order: ['a', 'b'], html: { a: html.split('\n')[0]! } })

    // Assert
    expect(messages).toContainEqual(expect.objectContaining({ type: 'select', selection: expect.objectContaining({ tag: 'h1' }) }))
    expect(messages.some(m => m.type === 'pin')).toBe(false)
    expect(document.documentElement.hasAttribute('data-pointing')).toBe(false)
    expect(badges()).toEqual(['1', '4'])
  })
})
