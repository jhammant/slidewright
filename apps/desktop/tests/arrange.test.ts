// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { DeckDoc, lintSlideSource, type Op } from '@slidewright/core'
import { arrange, bounds, snapMove, snapResize, touches } from '../src/agent/geometry'
import { contentRoot, groupMembers, isLayer, layerTree, onCanvas, selectMembers } from '../src/agent/selection'
import { capabilities } from '../src/agent/dom'
import { geometryOps } from '../src/shared/element-ops'
import { duplicateOps, orderOps, pasteOps, removeOps } from '../src/shared/arrange-operations'

const slide = { x: 0, y: 0, width: 400, height: 200 }
const box = { x: 20, y: 10, width: 60, height: 30 }
const section = (body: string) => '<section class="slide" data-id="one">' + body + '</section>'
const apply = (doc: DeckDoc, ops: Op[]) => ops.reduce((d, op) => d.apply(op).doc, doc)

afterEach(() => {
  delete capabilities.contentRoot
  delete capabilities.runtimeNodes
  document.body.replaceChildren()
})

it.each([
  ['slide centre', { x: 148, y: 0 }, .5, false, 150, 200],
  ['slide edge', { x: -9, y: 0 }, .5, false, -20, 0],
  ['outside six screen pixels', { x: -13, y: 0 }, 1, false, -13, undefined],
  ['Control suspends snapping', { x: 148, y: 0 }, .5, true, 148, undefined]
] as const)('snaps at %s', (_, delta, scale, control, x, guideX) => {
  const snap = snapMove(box, delta, [slide], false, scale, control)
  expect(snap).toMatchObject({ x, guideX })
})

it('uses another element’s centre on resize, keeping the opposite edge fixed', () => {
  const neighbor = { x: 190, y: 100, width: 20, height: 20 }
  const resize = snapResize(box, 'e', { x: 118, y: 0 }, [neighbor], false, 1, false)
  const free = snapResize(box, 'e', { x: 118, y: 0 }, [neighbor], false, 1, true)
  expect(resize).toMatchObject({ rect: { ...box, width: 180 }, guideX: 200, guideY: undefined })
  expect(free.rect.width).toBe(178)
})

it('snaps a changing centre during aspect-preserving resizing', () => {
  const target = { x: 164, y: 10, width: 0, height: 0 }
  const result = snapResize(box, 'se', { x: 224, y: 1 }, [target], true, 1, false)
  expect(result.rect.x + result.rect.width / 2).toBe(164)
  expect(result.rect.width / result.rect.height).toBe(2)
  expect(result.guideX).toBe(164)
})

it('counts edge contact and partial intersection for the marquee', () => {
  const marquee = { x: 75, y: 40, width: 80, height: 25 }
  const adjacent = { ...marquee, x: 81 }
  expect(touches(marquee, box)).toBe(true)
  expect(touches(adjacent, box)).toBe(false)
  expect(bounds([marquee, box])).toEqual({ x: 20, y: 10, width: 135, height: 55 })
})

it.each(['translate', 'left-top'] as const)('aligns and equally distributes unequal boxes using %s positions', mode => {
  const doc = DeckDoc.parse(section('<p>A</p><p>B</p><p>C</p>'))
  const els = doc.elements('one')
  const boxes = [{ x: 140, y: 83, width: 20, height: 25 }, { x: 20, y: 12, width: 40, height: 24 }, { x: 270, y: 160, width: 15, height: 16 }]
  for (const [kind, index, expected] of [
    ['left', 0, [-120, 0]], ['centre', 0, [2.5, 0]], ['right', 0, [125, 0]],
    ['top', 0, [0, -71]], ['middle', 0, [0, -1.5]], ['bottom', 0, [0, 68]],
    ['horizontal', 0, [15, 0]], ['vertical', 0, [0, 2.5]]
  ] as const) {
    const shifts = arrange(boxes, slide, kind)
    const el = els[index]!, delta = shifts[index]!
    const result = apply(doc, geometryOps({ type: 'moveCommit', ref: el.ref, ...delta }, el, mode).ops)
    expect([delta.x, delta.y]).toEqual(expected)
    expect(result.element(el.ref)?.style).toEqual(mode === 'translate' ? { translate: expected[0] + 'px ' + expected[1] + 'px' }
      : { left: Math.round(expected[0]) + 'px', top: Math.round(expected[1]) + 'px' })
  }
  expect(arrange([box], slide, 'middle')).toEqual([{ x: 0, y: 75 }])
  expect(arrange([box], slide, 'horizontal')).toEqual([{ x: 0, y: 0 }])
})

it('expands a group, isolates an individual member and excludes locked, hidden and runtime subtrees', () => {
  document.body.innerHTML = section('<header>Header</header><main><p data-group="g"><b>Text</b></p><p data-group="g">Other</p>' +
    '<p hidden data-group="g">Hidden</p><div data-locked data-group="g"><em>Locked</em></div><i class="runtime" data-group="g"></i></main>')
  capabilities.contentRoot = 'main'
  capabilities.runtimeNodes = ['.runtime']
  const [first, second] = document.querySelectorAll('p'), b = document.querySelector('b')!

  expect(groupMembers(b)).toEqual([first, second])
  expect(groupMembers(first!, true)).toEqual([first])
  expect(groupMembers(document.querySelector('em')!)).toEqual([])
  expect(selectMembers([first!, second!], groupMembers(b), true)).toEqual([])
  expect(selectMembers([b], [first!], true)).toEqual([first])
  for (const selector of ['header', '.runtime', 'main', '[hidden]', '[data-locked]', 'em']) expect(onCanvas(document.querySelector(selector)!)).toBe(false)
  expect(isLayer(document.querySelector('em')!)).toBe(true)
})

it('names and orders source-backed layers front first, retaining nested rows and positional refs', () => {
  document.body.innerHTML = section('<header>Outside</header><main><p style="position:absolute;z-index:4" data-k="first">One</p>' +
    '<div class="runtime"></div><p> Some   words <b>here</b></p><p hidden data-locked>Last</p></main>')
  capabilities.contentRoot = 'main'
  capabilities.runtimeNodes = ['.runtime']

  const tree = layerTree(contentRoot(document.querySelector('.slide')!)!)

  expect(tree.map(n => [n.name, n.ref.path])).toEqual([['first', [1, 0]], ['p · Last', [1, 2]], ['p · Some words here', [1, 1]]])
  expect(tree[1]).toMatchObject({ hidden: true, locked: true })
  expect(tree[2]!.children[0]?.name).toBe('b · here')
})

it.each([
  ['forward', 'ACBEDF'], ['backward', 'BADCEF'], ['front', 'ACEFBD'], ['back', 'BDACEF']
] as const)('reorders unkeyed siblings %s while preserving selection order', (order, expected) => {
  const html = section(Array.from('ABCDEF', c => '<p>' + c + '</p>').join(''))
  document.body.innerHTML = html
  const doc = DeckDoc.parse(html)
  const layers = layerTree(document.querySelector('.slide')!)
  const refs = [1, 3].map(i => ({ slide: 'one', path: [i] }))

  const result = orderOps(doc, refs, order, layers)
  const after = apply(doc, result.ops)

  expect(after.elements('one').map(el => el.text).join('')).toBe(expected)
  expect(result.refs.map(ref => after.element(ref)?.text)).toEqual(['B', 'D'])
})

it('duplicates, pastes and removes a group as batches with independent keys and group ids', () => {
  const doc = DeckDoc.parse(section('<p data-group="g">A</p><p data-k="b" data-group="g">B</p>'))
  const refs = doc.elements('one').map(el => el.ref)
  const root = { slide: 'one', path: [] }

  const duplicate = duplicateOps(doc, refs)
  const after = apply(doc, duplicate.ops)
  const fragments = doc.elements('one').map(({ range }) => doc.source.slice(range.start, range.end))
  const paste = pasteOps(fragments, after, root, 4)
  const pasted = apply(after, paste.ops)
  const removed = apply(pasted, removeOps(pasted, paste.refs))

  const groups = pasted.elements('one').map(el => el.attrs['data-group'])
  expect(groups).toEqual(['g', groups[1], 'g', groups[1], groups[4], groups[4]])
  expect(new Set(groups).size).toBe(3)
  expect(duplicate.refs.map(ref => after.element(ref)?.text)).toEqual(['A', 'B'])
  expect(removed.elements('one').map(el => el.text)).toEqual(['A', 'A', 'B', 'B'])
  expect(new Set(pasted.elements('one').map(el => el.k)).size).toBe(6)
})

it.each([
  ['two slides', section('a') + section('b')],
  ['changed id', section('a').replace('data-id="one"', 'data-id="two"')],
  ['missing id', section('a').replace('data-id="one"', '')],
  ['broken nested HTML', section('<div><span>broken</div>')],
  ['duplicate keys', section('<p data-k="a"></p><p data-k="a"></p>')]
])('rejects source with %s', (_, html) => {
  const issues = lintSlideSource(html!, 'one')
  expect(issues.some(i => i.severity === 'error')).toBe(true)
})

it('accepts well-formed source including optional HTML table wrappers', () => {
  const html = section('<h1>New title</h1><table><tr><td>One</td></tr></table>')
  expect(lintSlideSource(html, 'one')).toEqual([])
})
