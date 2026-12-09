// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { startAgent } from '../src/agent/editor'
import type { FromAgent, ToAgent } from '../src/shared/agent-protocol'

describe('agent with the real player and DOM events', () => {
  const origin = 'app://editor'
  const html = '<section class="slide" data-id="a"><h1>Original</h1><p>Meet <b data-k="name">Ada</b>.</p></section>'
  const messages: FromAgent[] = []
  function send(data: ToAgent, sender = origin) {
    window.dispatchEvent(new MessageEvent('message', { origin: sender, source: window.parent, data }))
  }

  beforeAll(() => {
    vi.spyOn(window.parent, 'postMessage').mockImplementation((message: FromAgent) => { messages.push(message) })
    document.body.innerHTML = '<main class="deck">' + html + '</main><script id="deck-manifest" type="application/json">{}</script>'
    document.documentElement.dataset.mode = 'edit'
    window.eval(readFileSync('../../packages/runtime/src/runtime.js', 'utf8'))
    startAgent(origin, document.querySelector('main')!)
    send({ type: 'patch', order: ['a'], html: { a: html } })
  })
  afterAll(() => { vi.restoreAllMocks() })

  it('selects a heading and commits only text with a path ref', () => {
    const heading = document.querySelector('h1')!
    heading.click()
    heading.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
    expect(heading.getAttribute('contenteditable')).toBe('plaintext-only')

    heading.textContent = 'Different'
    heading.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', metaKey: true }))

    expect(messages).toContainEqual({ type: 'textCommit', ref: { slide: 'a', path: [0] }, text: 'Different' })
    expect(heading.hasAttribute('contenteditable')).toBe(false)
    expect(document.querySelector('.slide')!.childElementCount).toBe(2)
  })

  it('uses the author’s original formatting and commits inline HTML on blur', () => {
    const p = document.querySelector('p')!
    p.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(p.getAttribute('contenteditable')).toBe('true')

    p.querySelector('b')!.textContent = 'Bea'
    p.blur()

    expect(messages).toContainEqual({ type: 'textCommit', ref: { slide: 'a', path: [1] }, html: 'Meet <b data-k="name">Bea</b>.' })
  })

  it('cancels edited text, clears selection on the background and ignores other origins', () => {
    const heading = document.querySelector('h1')!
    send({ type: 'beginTextEdit', ref: { slide: 'a', path: [0] } }, 'https://other.invalid')
    expect(heading.hasAttribute('contenteditable')).toBe(false)
    send({ type: 'beginTextEdit', ref: { slide: 'a', path: [0] } })
    const count = messages.filter(m => m.type === 'textCommit').length

    heading.textContent = 'discard'
    heading.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
    document.querySelector<HTMLElement>('section.slide')!.click()

    expect(heading.textContent).toBe('Original')
    expect(messages.filter(m => m.type === 'textCommit')).toHaveLength(count)
    expect(messages.at(-1)).toEqual({ type: 'select', selection: null })
  })
  it('clears with Escape, navigates siblings and discards transient style previews on a patch', () => {
    const bold = document.querySelector('b')!
    bold.click()
    const key = (value: string, shiftKey = false) =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true }))

    key('Escape')
    expect(messages.at(-1)).toMatchObject({ type: 'select', selection: null })
    document.querySelector('p')!.click()
    key('Tab', true)
    expect(messages.at(-1)).toMatchObject({ type: 'select', selection: { tag: 'h1' } })
    const ref = { slide: 'a', path: [0] }
    send({ type: 'previewStyle', ref, props: { 'font-size': '79px' } })
    expect(document.querySelector('h1')!.style.fontSize).toBe('79px')
    send({ type: 'patch', order: ['a'], html: {} })
    expect(document.querySelector('h1')!.hasAttribute('style')).toBe(false)
    key('ArrowRight', true)
    expect(messages.at(-1)).toMatchObject({ type: 'moveCommit', x: 10, y: 0, ref })
  })

  it('previews a scaled pointer gesture, commits once on release, and cancels a second drag', () => {
    send({ type: 'patch', order: ['a'], html: { a: html } })
    const main = document.querySelector('main')!
    const heading = document.querySelector('h1')!
    const box = document.querySelector<HTMLElement>('[data-editor-selection]')!
    const layer = box.parentElement!
    // Supply viewport geometry and capture, the browser services missing from happy-dom.
    Object.defineProperty(main, 'offsetWidth', { configurable: true, value: 1000 })
    vi.spyOn(main, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300))
    vi.spyOn(heading, 'getBoundingClientRect').mockImplementation(() => {
      const [x, y] = (heading.style.translate || '0 0').split(' ').map(parseFloat)
      return new DOMRect(20 + x! * .5, 20 + y! * .5, 80, 30)
    })
    layer.setPointerCapture = () => {}
    heading.click()
    const grip = box.querySelector('[data-move-grip]')!
    const pointer = (target: Element, type: string, x: number, y: number) => target.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: y, bubbles: true }))
    const count = () => messages.filter(m => m.type === 'moveCommit').length
    const initial = count()

    pointer(grip, 'pointerdown', 20, 20)
    pointer(grip, 'pointermove', 30, 25)
    pointer(grip, 'pointermove', 40, 31)
    expect(count()).toBe(initial)
    expect(heading.style.translate).toBe('40px 22px')
    expect(box.style.left).toBe('40px')
    pointer(grip, 'pointerup', 40, 31)

    expect(count()).toBe(initial + 1)
    expect(messages.at(-1)).toMatchObject({ type: 'moveCommit', x: 40, y: 22 })
    pointer(grip, 'pointerdown', 20, 20)
    pointer(grip, 'pointermove', 30, 35)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    pointer(grip, 'pointerup', 30, 35)
    expect(count()).toBe(initial + 1)
    expect(heading.hasAttribute('style')).toBe(false)
  })

  it('toggles selection, nudges both boxes and restores their refs across a patch', () => {
    send({ type: 'patch', order: ['a'], html: { a: html } })
    const heading = document.querySelector('h1')!, para = document.querySelector('p')!
    const click = (el: Element, shiftKey = false) => {
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, bubbles: true, shiftKey }))
      el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, button: 0, bubbles: true, shiftKey }))
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey }))
    }
    click(heading)
    click(para, true)
    expect(document.querySelector('[data-move-grip]')!.textContent).toBe('2 elements')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, shiftKey: true }))
    expect(messages.at(-1)).toMatchObject({ type: 'moveMany', moves: [
      { ref: { path: [0] }, x: 0, y: 10 }, { ref: { path: [1] }, x: 0, y: 10 }
    ] })
    send({ type: 'patch', order: ['a'], html: { a: html.replace('Original', 'New') } })
    expect(document.querySelector('[data-move-grip]')!.textContent).toBe('2 elements')
    click(document.querySelector('p')!, true)
    expect(document.querySelector('[data-move-grip]')!.textContent).toBe('h1')
  })

  it('lets Layers select a locked row while canvas gestures and text editing leave it alone', () => {
    const locked = html.replace('<h1>', '<h1 data-locked>')
    send({ type: 'patch', order: ['a'], html: { a: locked } })
    const heading = document.querySelector('h1')!
    const ref = { slide: 'a', path: [0] }
    const before = messages.filter(m => m.type === 'moveCommit').length

    send({ type: 'selectRefs', refs: [ref], fromLayers: true })
    expect(messages.at(-1)).toMatchObject({ type: 'select', selection: { ref }, fromLayers: true })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    send({ type: 'beginTextEdit', ref })
    heading.click()

    expect(heading.hasAttribute('contenteditable')).toBe(false)
    expect(messages.filter(m => m.type === 'moveCommit')).toHaveLength(before)
    expect(messages.at(-1)).toMatchObject({ type: 'select', selection: null })
    send({ type: 'selectAll' })
    expect(document.querySelector('[data-move-grip]')!.textContent).toBe('p')
  })

})
