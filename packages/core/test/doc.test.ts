import { describe, expect, it } from 'vitest'
import { DeckDoc, OpError, type ElementRef, type Op, type OpErrorCode } from '../src/index.js'

const crlf = '\r\n'
const gap = crlf + crlf
const opening = "<SECTION  class='slide odd' DATA-ID=one  inert >"
const heading = "<H1 data-k='heading' title = 'P &#38; Q'>One &amp; two</H1>"
const paragraph = "<p data-k=item style='color: red; --label: &quot;a;b&quot;'>old</p>"
const group = "<section data-k=group>" + paragraph + '</section>'
const notes = '<aside class="notes">old <em>notes</em></aside>'
const image = '<img loading=lazy src=assets/pic.png>'
const first = [opening, '\t<!-- preserved -->', '\t' + heading, '\t' + notes, '\t' + group,
  '\t<svg viewBox="0 0 2 2"><path d="M0 0"/></svg>', '\t' + image,
  '\t<script>if (2 < 3) { const s = "</p>" }</script>', '\t<style>.x::before { content: "<"; }</style>',
  '\t<b data-s=1>First</b><i data-s=2>Second</i>', '</SECTION>'].join(crlf)
const second = "<section class='slide' data-id=two><p data-k=item>elsewhere</p></section>"
const third = '<section class=slide data-id=three></section>'
const prefix = '<!-- start -->' + crlf
const between = crlf + '<!-- between -->' + crlf
const suffix = crlf + '<!-- end -->' + crlf
const source = prefix + first + gap + second + between + third + suffix
const root = { slide: 'one', path: [] }
const title = { slide: 'one', k: 'heading' }
const item = { slide: 'one', k: 'item' }
const groupRef = { slide: 'one', k: 'group' }
const img = { slide: 'one', path: [4] }
const asideLine = '\t' + notes + crlf
const newSlide = '<section class=slide data-id="slide-4">fresh</section>'

interface Case { op: Op; expected: string; touched: string[] }
const cases: Case[] = [
  { op: { type: 'moveSlide', id: 'one', toIndex: 1 },
    expected: second + gap + prefix + first + between + third + suffix, touched: ['one'] },
  { op: { type: 'duplicateSlide', id: 'one' },
    expected: source.replace(first, first + gap + first.replace('DATA-ID=one', 'DATA-ID=one-copy')), touched: ['one-copy'] },
  { op: { type: 'deleteSlide', id: 'one' }, expected: source.replace(prefix + first + crlf, ''), touched: ['one'] },
  { op: { type: 'insertSlide', html: ' \n<section class=slide>fresh</section> ', atIndex: 1 },
    expected: source.replace(second, newSlide + gap + second), touched: ['slide-4'] },
  { op: { type: 'replaceSlide', id: 'one', html: '<section class=slide>updated</section>' },
    expected: source.replace(first, '<section class=slide data-id="one">updated</section>'), touched: ['one'] },
  { op: { type: 'setSlideHidden', id: 'one', hidden: true }, expected: source.replace('inert >', 'inert data-hidden >'), touched: ['one'] },
  { op: { type: 'setSlideAttr', id: 'one', name: 'aria-label', value: 'A & "B"' },
    expected: source.replace('inert >', 'inert aria-label="A &amp; &quot;B&quot;" >'), touched: ['one'] },
  { op: { type: 'setSlideClasses', id: 'one', classes: ['new', 'slide', 'new'] },
    expected: source.replace("class='slide odd'", "class='slide new'"), touched: ['one'] },
  { op: { type: 'setNotes', id: 'one', html: 'new <b>notes</b>' }, expected: source.replace('old <em>notes</em>', 'new <b>notes</b>'), touched: ['one'] },
  { op: { type: 'setText', ref: title, text: '1 < 2 & 3 > 2' }, expected: source.replace('One &amp; two', '1 &lt; 2 &amp; 3 &gt; 2'), touched: ['one'] },
  { op: { type: 'setInnerHtml', ref: item, html: '<em>Hello</em> &amp; more' },
    expected: source.replace('>old</p>', '><em>Hello</em> &amp; more</p>'), touched: ['one'] },
  { op: { type: 'setAttr', ref: title, name: 'title', value: "P & Q's" },
    expected: source.replace("title = 'P &#38; Q'", "title = 'P &#38; Q&#39;s'"), touched: ['one'] },
  { op: { type: 'setStyle', ref: item, props: { color: 'green', opacity: '.5' } },
    expected: source.replace('color: red', 'color: green').replace('a;b&quot;\'', "a;b&quot;; opacity: .5'"), touched: ['one'] },
  { op: { type: 'setStep', ref: title, step: 2, stepEnd: 4, fx: 'rise' },
    expected: source.replace("Q'>", "Q' data-s=\"2\" data-s-end=\"4\" data-fx=\"rise\">"), touched: ['one'] },
  { op: { type: 'removeElement', ref: img }, expected: source.replace('\t' + image + crlf, ''), touched: ['one'] },
  { op: { type: 'duplicateElement', ref: groupRef },
    expected: source.replace(group, group + crlf + '\t' + group.replace('k=group', 'k=group-2').replace('k=item', 'k=item-2')), touched: ['one'] },
  { op: { type: 'insertElement', parent: root, index: 2, html: '<hr>' },
    expected: source.replace('\t' + group, '\t<hr>' + crlf + '\t' + group), touched: ['one'] },
  { op: { type: 'moveElement', ref: groupRef, parent: { slide: 'two', path: [] }, index: 0 },
    expected: source.replace('\t' + group + crlf, '').replace(second, second.replace('<p', group.replace('k=item', 'k=item-2') + '<p')),
    touched: ['one', 'two'] },
  { op: { type: 'ensureKey', ref: img }, expected: source.replace('pic.png>', 'pic.png data-k="img">'), touched: ['one'] },
  { op: { type: 'reorderSteps', slide: 'one', order: [2, 1] },
    expected: source.replace('s=1>First', 's=2>First').replace('s=2>Second', 's=1>Second'), touched: ['one'] }
]

describe('every operation on hand-edited HTML', () => {
  it.each(cases)('$op.type changes only the expected bytes', ({ op, expected, touched }) => {
    const original = DeckDoc.parse(source)
    const result = original.apply(op)
    expect(result.doc.source).toBe(expected)
    expect(result.touched).toEqual(touched)
    expect(result.doc).not.toBe(original)
    expect(original.source).toBe(source)
  })

  it('reads DOM paths, source ranges, notes, titles, steps, and foreign content', () => {
    const doc = DeckDoc.parse(source)
    const elements = doc.elements('one')
    expect(doc.slides().map(s => s.id)).toEqual(['one', 'two', 'three'])
    expect(doc.slide('one')).toMatchObject({ title: 'One & two', classes: ['odd'], index: 0, hidden: false,
      notes: 'old <em>notes</em>', stepCount: 2, line: 2 })
    expect(doc.slide('two')?.title).toBe('two')
    expect(doc.slideHtml('one')).toBe(first)
    expect(elements.map(e => e.ref.path)).toEqual([[0], [2], [3], [4], [5], [6], [7], [8]])
    expect(elements[1]!.children[0]).toMatchObject({ ref: { slide: 'one', path: [2, 0], k: 'item' },
      style: { color: 'red', '--label': '"a;b"' }, leaf: true })
    expect(doc.element({ ...title, path: [1] })?.attrs.title).toBe('P & Q')
    expect(doc.element({ slide: 'one', path: [1] })?.tag).toBe('aside')
    expect(doc.element(root)?.range).toEqual(doc.slide('one')?.range)
    expect(doc.element({ slide: 'one', path: [77] })).toBeUndefined()
    expect(doc.element({ slide: 'unknown', path: [] })).toBeUndefined()
    expect(doc.slide('unknown')).toBeUndefined()
    expect(elements[3]?.tag).toBe('img')
    expect(elements[2]?.attrs.viewBox).toBe('0 0 2 2')
  })
})

function roundTrip(initial: string, ...ops: Op[]) {
  const result = ops.reduce((doc, op) => doc.apply(op).doc, DeckDoc.parse(initial))
  expect(result.source).toBe(initial)
}

describe('reversible edits', () => {
  it('moves in both directions across three uniformly separated slides', () => {
    const initial = prefix + [first, second, third].join(gap) + suffix
    for (const [id, index] of [['one', 0], ['two', 1], ['three', 2]] as const) {
      for (const toIndex of [0, 1, 2]) roundTrip(initial,
        { type: 'moveSlide', id, toIndex }, { type: 'moveSlide', id, toIndex: index })
    }
  })
  it('hides and unhides, sets and clears all step fields', () => {
    roundTrip(source, { type: 'setSlideHidden', id: 'one', hidden: true }, { type: 'setSlideHidden', id: 'one', hidden: false })
    roundTrip(source, { type: 'setStep', ref: title, step: 1, stepEnd: 2, fx: 'zoom' }, { type: 'setStep', ref: title, step: null })
  })
  it.each(['', " style='width: 2px'", " style='width: 2px;   '", " style='width: 2px   '",
    ' style=width:2px', " STYLE = 'content: &quot;S;T&quot;;  --size:var(--n);'"])('adds and removes CSS in %s', style => {
    roundTrip(source.replace('<H1 ', '<H1' + style + ' '),
      { type: 'setStyle', ref: title, props: { background: 'url("a;b")' } },
      { type: 'setStyle', ref: title, props: { background: null } })
  })
  it('adds and removes an indented notes line or an inline aside', () => {
    const initial = source.replace(asideLine, '')
    for (const id of ['one', 'two', 'three']) roundTrip(initial,
      { type: 'setNotes', id, html: '<p>Speaker</p>' }, { type: 'setNotes', id, html: '  \t' })
    expect(DeckDoc.parse(initial).apply({ type: 'setNotes', id: 'one', html: 'ok' }).doc.source)
      .toContain(crlf + '\t<aside class="notes">ok</aside>' + crlf + '</SECTION>')
    expect(DeckDoc.parse(source).apply({ type: 'setNotes', id: 'one', html: '' }).doc.source).toBe(initial)
  })
})

const missingRef = { slide: 'one', k: 'missing' }
const invalid: [Op, OpErrorCode][] = [
  [{ type: 'moveSlide', id: 'one', toIndex: -1 }, 'out-of-range'],
  [{ type: 'moveSlide', id: 'one', toIndex: 3 }, 'out-of-range'],
  [{ type: 'deleteSlide', id: 'unknown' }, 'unknown-slide'],
  [{ type: 'duplicateSlide', id: 'one', newId: 'two' }, 'duplicate-id'],
  [{ type: 'duplicateSlide', id: 'one', newId: '3x' }, 'invalid-id'],
  [{ type: 'insertSlide', atIndex: 1, html: first + second }, 'invalid-html'],
  [{ type: 'insertSlide', atIndex: 1, html: '<section></section>' }, 'invalid-html'],
  [{ type: 'insertSlide', atIndex: 9, html: '<section class=slide></section>' }, 'out-of-range'],
  [{ type: 'insertSlide', atIndex: 0, html: second }, 'duplicate-id'],
  [{ type: 'insertSlide', atIndex: 0, html: second.replace('id=two', 'id=UPPER') }, 'invalid-id'],
  [{ type: 'replaceSlide', id: 'one', html: second }, 'invalid-id'],
  [{ type: 'replaceSlide', id: 'one', html: '<img>' }, 'invalid-html'],
  [{ type: 'setSlideHidden', id: 'missing', hidden: false }, 'unknown-slide'],
  [{ type: 'setSlideClasses', id: 'missing', classes: [] }, 'unknown-slide'],
  [{ type: 'setSlideAttr', id: 'one', name: 'data-id', value: 'two' }, 'duplicate-id'],
  [{ type: 'setSlideAttr', id: 'one', name: 'data-id', value: null }, 'invalid-id'],
  [{ type: 'setAttr', ref: root, name: 'class', value: 'lost' }, 'invalid-html'],
  [{ type: 'setNotes', id: 'one', html: '</aside><b>escape</b>' }, 'invalid-html'],
  [{ type: 'setText', ref: groupRef, text: 'oops' }, 'not-a-leaf'],
  [{ type: 'setText', ref: img, text: 'x' }, 'invalid-html'],
  [{ type: 'setInnerHtml', ref: title, html: '</h1><section></section>' }, 'invalid-html'],
  [{ type: 'setInnerHtml', ref: item, html: 'left</b>right' }, 'invalid-html'],
  [{ type: 'setInnerHtml', ref: item, html: '<div>auto-closes p</div>' }, 'invalid-html'],
  [{ type: 'setAttr', ref: title, name: 'data-k', value: 'item' }, 'duplicate-key'],
  [{ type: 'setAttr', ref: title, name: 'aria label', value: 'x' }, 'invalid-html'],
  [{ type: 'setAttr', ref: title, name: 'data-k', value: 'x y' }, 'invalid-id'],
  [{ type: 'setStyle', ref: missingRef, props: { color: 'blue' } }, 'unknown-element'],
  [{ type: 'setStep', ref: item, step: 0 }, 'invalid-step'],
  [{ type: 'setStep', ref: item, step: 1.5 }, 'invalid-step'],
  [{ type: 'setStep', ref: item, step: 1, stepEnd: 1 }, 'invalid-step'],
  [{ type: 'setStep', ref: item, step: null, stepEnd: 2 }, 'invalid-step'],
  [{ type: 'setStep', ref: item, step: 1, fx: 'spin' }, 'invalid-step'],
  [{ type: 'removeElement', ref: root }, 'invalid-html'],
  [{ type: 'duplicateElement', ref: root }, 'invalid-html'],
  [{ type: 'insertElement', parent: item, index: 0, html: '<b></b><i></i>' }, 'invalid-html'],
  [{ type: 'insertElement', parent: root, index: 0, html: '<p data-k=item></p>' }, 'duplicate-key'],
  [{ type: 'insertElement', parent: img, index: 0, html: '<b></b>' }, 'invalid-html'],
  [{ type: 'insertElement', parent: item, index: 0, html: '<div></div>' }, 'invalid-html'],
  [{ type: 'insertElement', parent: item, index: -1, html: '<b></b>' }, 'out-of-range'],
  [{ type: 'moveElement', ref: groupRef, parent: item, index: 0 }, 'invalid-html'],
  [{ type: 'moveElement', ref: title, parent: missingRef, index: 0 }, 'unknown-element'],
  [{ type: 'moveElement', ref: title, parent: root, index: 99 }, 'out-of-range'],
  [{ type: 'ensureKey', ref: missingRef }, 'unknown-element'],
  [{ type: 'reorderSteps', slide: 'one', order: [1, 1] }, 'invalid-step'],
  [{ type: 'reorderSteps', slide: 'one', order: [0, 3] }, 'invalid-step']
]

it.each(invalid)('rejects %j with %s, leaving the original available', (op, code) => {
  const doc = DeckDoc.parse(source)
  expect(() => doc.apply(op)).toThrowError(expect.objectContaining({ name: 'OpError', code }))
  expect(doc.source).toBe(source)
})

it('reports created keys and ids, avoids collisions, and returns empty touched for no-ops', () => {
  const doc = DeckDoc.parse(source)
  const copy = doc.apply({ type: 'duplicateSlide', id: 'one' })
  const again = copy.doc.apply({ type: 'duplicateSlide', id: 'one' })
  expect(copy.created).toEqual({ slideId: 'one-copy' })
  expect(again.created).toEqual({ slideId: 'one-copy-2' })
  expect(doc.apply({ type: 'duplicateElement', ref: groupRef }).created).toEqual({ k: 'group-2' })
  expect(doc.apply({ type: 'ensureKey', ref: img }).created).toEqual({ k: 'img' })
  expect(doc.apply({ type: 'ensureKey', ref: title })).toMatchObject({ touched: [], created: { k: 'heading' } })
  expect(doc.apply({ type: 'setSlideHidden', id: 'one', hidden: false }).touched).toEqual([])
})

it('preserves nonclashing keys inside a moved subtree and allocates readable suffixes', () => {
  const doc = DeckDoc.parse(source.replace('<p data-k=item>elsewhere', '<p data-k=item-2></p><p data-k=item>elsewhere'))
  const dest: ElementRef = { slide: 'two', path: [] }
  const moved = doc.apply({ type: 'moveElement', ref: groupRef, parent: dest, index: 2 }).doc
  expect(moved.element({ slide: 'two', path: [2, 0] })?.k).toBe('item-3')
  expect(moved.element({ slide: 'two', path: [2] })?.k).toBe('group')
  expect(moved.apply({ type: 'moveElement', ref: { ...dest, k: 'group' }, parent: dest, index: 0 }).doc
    .element({ slide: 'two', path: [0, 0] })?.k).toBe('item-3')
})

it('removes one adjoining space and keeps unquoted, mixed-case and boolean attributes editable', () => {
  const doc = DeckDoc.parse(source)
  expect(doc.apply({ type: 'setSlideAttr', id: 'one', name: 'inert', value: null }).doc.source)
    .toBe(source.replace('  inert >', '  >'))
  expect(doc.apply({ type: 'setAttr', ref: img, name: 'loading', value: 'a & "b"' }).doc.element(img)?.attrs.loading)
    .toBe('a & "b"')
  expect(doc.apply({ type: 'setStyle', ref: item, props: { color: null, '--label': null } }).doc.source)
    .toBe(source.replace(" style='color: red; --label: &quot;a;b&quot;'", ''))
})

it('reorders both ends of an interval and rejects an inverted interval atomically', () => {
  const doc = DeckDoc.parse(source).apply({ type: 'setStep', ref: title, step: 1, stepEnd: 3, fx: 'fade' }).doc
  const moved = doc.apply({ type: 'reorderSteps', slide: 'one', order: [2, 1, 3] })
  expect(moved.doc.element(title)).toMatchObject({ step: 2, stepEnd: 3, fx: 'fade' })
  expect(() => doc.apply({ type: 'reorderSteps', slide: 'one', order: [3, 2, 1] })).toThrowError(OpError)
})

it('keeps comments when editing leaf text and preserves an equivalent entity spelling on a no-op', () => {
  const html = '<section class=slide data-id=one><p>A &#38; B<!--important-->old<!--end--></p></section>'
  const ref = { slide: 'one', path: [0] }
  const doc = DeckDoc.parse(html)
  expect(doc.apply({ type: 'setText', ref, text: 'A & Bold' }).touched).toEqual([])
  expect(doc.apply({ type: 'setText', ref, text: 'A & Bnew' }).doc.source).toBe(html.replace('old', 'new'))
})

it.each([
  ['T&amp', 'T&copy'], ['a&amp;', 'a&'], ['a&', 'a&amp;'], ['&#119964;', '𝒝'], ['&NotEqualTilde;', '≂'],
  ['&copy=literal', '© &copy=literal'], ['&bogus;', 'A &bogus; Z'],
])('keeps entity boundaries valid when changing %s', (raw, value) => {
  const doc = DeckDoc.parse(`<section class=slide data-id=s><p title='${raw}'></p></section>`)
  const ref = { slide: 's', path: [0] }
  const { doc: updated } = doc.apply({ type: 'setAttr', ref, name: 'title', value: value! })
  expect(updated.element(ref)?.attrs.title).toBe(value)
})

it('accepts a slide with an implied tbody and counts it in DOM paths', () => {
  const doc = DeckDoc.parse('')
  const html = '<section class=slide data-id=table><table><tr><td>Cell</td></tr></table></section>'
  const result = doc.apply({ type: 'insertSlide', html, atIndex: 0 })
  expect(result.doc.source).toBe(html)
  expect(result.doc.element({ slide: 'table', path: [0, 0, 0, 0] })?.text).toBe('Cell')
})

it('preserves entity spellings and CRLF inside a partially edited text node', () => {
  const html = '<section class=slide data-id=one><p>First &#38; row\r\nold\r\nlast &copy;</p></section>'
  const ref = { slide: 'one', path: [0] }
  const changed = DeckDoc.parse(html).apply({ type: 'setText', ref, text: 'First & row\nnew\nlast ©' })
  expect(changed.doc.source).toBe(html.replace('old', 'new'))
})

it('allocates a readable suffix for an unkeyed element and skips occupied generated slide ids', () => {
  const html = '<section class=slide data-id=slide-2><p data-k=p></p><p data-k=p-2></p><p></p></section>'
  const doc = DeckDoc.parse(html)
  expect(doc.apply({ type: 'ensureKey', ref: { slide: 'slide-2', path: [2] } }).created).toEqual({ k: 'p-3' })
  const inserted = doc.apply({ type: 'insertSlide', atIndex: 1, html: '<section class=slide></section>' })
  expect(inserted.created).toEqual({ slideId: 'slide-3' })
  expect(inserted.doc.slides().map(s => s.id)).toEqual(['slide-2', 'slide-3'])
})

it('retains the decoded text when an append would complete an entity', () => {
  const html = '<section class=slide data-id=a><p>A &<!--end--></p></section>'
  const ref = { slide: 'a', path: [0] }
  const updated = DeckDoc.parse(html).apply({ type: 'setText', ref, text: 'A &amp;' }).doc
  expect(updated.element(ref)?.text).toBe('A &amp;')
  expect(updated.source).toContain('<!--end-->')
})

it('restores mixed line endings around a newly added notes aside', () => {
  const initial = '<section class=slide data-id=a>\r\n\t<p>old</p>\n</section>'
  roundTrip(initial, { type: 'setNotes', id: 'a', html: 'note' }, { type: 'setNotes', id: 'a', html: '' })
})

describe('slide labels', () => {
  const ids = ['title', 'why', 'how']
  const sections = ids.map(id => `<section class="slide" data-id="${id}">${id}</section>`)
  const labels = ['<!-- 1 TITLE -->\n', '', '<!-- 3 HOW -->\n\t<!-- second line -->\n  ']

  it.each([
    { name: 'attached comment runs', prefix: '', gaps: ['\n', '\n'], newline: '\n' },
    { name: 'a detached header', prefix: '<!-- deck header -->\n \t\n', gaps: ['\n', '\n'], newline: '\n' },
    { name: 'uneven blank lines and a detached middle comment', prefix: '', gaps: ['\n\t\n\n', '\n<!-- divider -->\n\n'], newline: '\n' },
    { name: 'CRLF with indented labels', prefix: '<!-- header -->\n\n\t', gaps: ['\n  ', '\n\t\n\t'], newline: '\r\n' },
  ])('moves every slide to every index and back with $name', ({ prefix, gaps, newline }) => {
    const blocks = sections.map((section, i) => labels[i] + section)
    const layout = (order: string[]) =>
      (prefix + order[0] + gaps[0] + order[1] + gaps[1] + order[2] + '\n<!-- footer -->').replaceAll('\n', newline)
    const original = layout(blocks)
    const doc = DeckDoc.parse(original)

    for (const [from, id] of ids.entries()) {
      for (const toIndex of ids.keys()) {
        const order = [...blocks]
        order.splice(toIndex, 0, order.splice(from, 1)[0]!)
        const moved = doc.apply({ type: 'moveSlide', id, toIndex }).doc
        expect(moved.source).toBe(layout(order))
        const restored = DeckDoc.parse(moved.source).apply({ type: 'moveSlide', id, toIndex: from })
        expect(restored.doc.source).toBe(original)
      }
    }
  })

  const header = '<!-- header -->\r\n \t\r\n'
  const label = '<!-- two-line\r\nlabel -->\r\n\t<!-- subtitle -->\r\n  '
  const source = header + '\t' + label + sections[0] + '\r\n' + sections[1]
  it('exposes the exact label range separately from the section range', () => {
    const doc = DeckDoc.parse(source)
    const [title, why] = doc.slides()
    const start = header.length + 1
    expect(title!.leading).toEqual({ start, end: start + label.length })
    expect(title!.range).toEqual({ start: start + label.length, end: start + label.length + sections[0]!.length })
    expect(doc.slideHtml('title')).toBe(sections[0])
    expect(why).not.toHaveProperty('leading')
  })

  it('breaks attachment across intervening text, elements and blank lines', () => {
    for (const barrier of ['text', '<hr>', '\n \t\n', '\r\n\r\n']) {
      const source = '<!-- detached -->' + barrier + '<!-- attached -->' + sections[0]
      const { leading } = DeckDoc.parse(source).slide('title')!
      expect(source.slice(leading!.start, leading!.end)).toBe('<!-- attached -->')
    }
  })

  it('deletes the whole label run and preserves the detached header', () => {
    const result = DeckDoc.parse(source).apply({ type: 'deleteSlide', id: 'title' })
    expect(result.doc.source).toBe(header + sections[1])
  })

  it('duplicates the section after the original and leaves its labels on the original', () => {
    const result = DeckDoc.parse(source).apply({ type: 'duplicateSlide', id: 'title', newId: 'copy' })
    expect(result.doc.source).toBe(source.replace(sections[0]!, sections[0] + '\r\n' + sections[0]!.replace('id="title"', 'id="copy"')))
    expect(result.doc.slide('copy')).not.toHaveProperty('leading')
  })

  it('inserts before the label run and replaces only the section', () => {
    const doc = DeckDoc.parse(source)
    const inserted = doc.apply({ type: 'insertSlide', atIndex: 0, html: sections[2]! }).doc
    const replaced = doc.apply({ type: 'replaceSlide', id: 'title', html: sections[0]!.replace('>title<', '>revised<') }).doc
    expect(inserted.source).toBe(source.replace(label, sections[2] + '\r\n' + label))
    expect(inserted.slide('how')).not.toHaveProperty('leading')
    expect(replaced.source).toBe(source.replace('>title<', '>revised<'))
  })
})
