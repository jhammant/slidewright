// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { DeckDoc } from '@slidewright/core'
import { cleanInline, editable, originalAttributes, patchSlides, refFor, resolveRef } from '../src/agent/dom'

afterEach(() => document.body.replaceChildren())

it('uses the same keyed and positional element references as core', () => {
  const html = '<section class="slide" data-id="first">\n<!-- note --> <h1>Title</h1><div> text <b data-k="bold">A</b></div></section>'
  document.body.innerHTML = '<main class="deck">' + html + '</main>'
  const doc = DeckDoc.parse(html)
  const element = document.querySelector('b')!

  const ref = refFor(element)!

  expect(ref).toEqual({ slide: 'first', k: 'bold', path: [1, 0] })
  expect(doc.element(ref)?.text).toBe('A')
  expect(resolveRef(document, { ...ref, path: [0] })).toBe(element)
  expect(resolveRef(document, { slide: 'first', path: [1, 0] })).toBe(element)
})

it('adds, removes, and reorders sections while preserving untouched DOM nodes', () => {
  const section = (id: string, body = id) => '<section class="slide" data-id="' + id + '">' + body + '</section>'
  document.body.innerHTML = '<main>' + ['a','b','c'].map(id => section(id)).join('\n') + '</main>'
  const main = document.querySelector('main')!
  const original = main.children[1]

  patchSlides(main, { order: ['d','b','a'], html: { a: section('a','updated'), d: section('d') } })

  expect(Array.from(main.children, el => el.textContent)).toEqual(['d','b','updated'])
  expect(main.children[1]).toBe(original)
})

it('keeps original inline attributes, strips pasted attributes and rejects active content', () => {
  const el = document.createElement('p')
  el.innerHTML = '<a href="assets/local" data-k="key"><b>Old</b></a>'
  const attrs = originalAttributes(el)

  el.querySelector('a')!.setAttribute('href', 'changed')
  el.querySelector('b')!.textContent = 'New'
  el.insertAdjacentHTML('beforeend', '<span id="pasted" onclick="x()"> text</span><img src="x"><script>bad()</script><div>end</div>')

  expect(cleanInline(el, attrs)).toBe('<a href="assets/local" data-k="key"><b>New</b></a><span> text</span><br>end')
})

it('offers text editing for leaves and inline-only structures', () => {
  document.body.innerHTML = '<section><p>Rich <em>text</em></p><img src="assets/image"><div><p>nested</p></div></section>'

  expect(editable(document.querySelector('p')!)).toBe(true)
  expect(editable(document.querySelector('em')!)).toBe(true)
  expect(editable(document.querySelector('img')!)).toBe(false)
  expect(editable(document.querySelector('div')!)).toBe(false)
})
