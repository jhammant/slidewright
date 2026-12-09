// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { capabilities, refFor, resolveRef, textBlock } from '../src/agent/dom'

afterEach(() => { delete capabilities.contentRoot; delete capabilities.runtimeNodes; document.body.replaceChildren() })
it('maps a rendered element back through its source wrapper and ignores runtime siblings and descendants', () => {
  document.body.innerHTML = '<main class="deck"><section class="slide" data-id="one"><header>Mark</header><div class="counter"></div>' +
    '<div class="content"><i class="counter"><b data-k="title">counter</b></i><h1 data-k="title">Sky</h1></div></section></main>'
  capabilities.contentRoot = '.content'
  capabilities.runtimeNodes = ['.counter']
  const heading = document.querySelector('h1')!

  const ref = refFor(heading)

  expect(ref).toEqual({ slide: 'one', path: [1,0], k: 'title' })
  expect(resolveRef(document, ref!)).toBe(heading)
  expect(resolveRef(document, { slide: 'one', path: [1,0] })).toBe(heading)
  expect(refFor(document.querySelector('b')!)).toBeNull()
  expect(refFor(document.querySelector('header')!)).toBeNull()
})

it('treats a heading with bold words as one block of text, and a layout wrapper as not one', () => {
  document.body.innerHTML = '<main class="deck"><section class="slide" data-id="one"><div class="content">' +
    '<h2><b>What we heard</b> on 30 October</h2><div class="grid"><p>One</p><p>Two</p></div><div class="rule"></div></div></section></main>'

  const blocks = ['h2', '.grid', '.rule', 'p'].map(selector => textBlock(document.querySelector(selector)!))

  expect(blocks).toEqual([true, false, false, true])
})
