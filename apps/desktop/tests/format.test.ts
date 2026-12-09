import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeckDoc } from '@slidewright/core'
import { expect, it } from 'vitest'
import { designRect, resizeRect, snapMove } from '../src/agent/geometry'
import { geometryOps, insertionPoint, styleOps } from '../src/shared/element-ops'
import { onePerItem, reorderStepOps, stepGroups } from '../src/renderer/elements'
import { copyAsset } from '../src/main/assets'

const rect = { x: 10, y: 20, width: 100, height: 50 }
const slide = 'first'
const source = '<section class="slide" data-id="first"><h1>Title</h1><main><ul data-s="1"><li>One</li><li data-s="2" data-s-end="3" data-fx="rise">Two</li></ul></main><aside class="notes">Private</aside></section>'

it('removes stage offset and scale from coordinates and dimensions', () => {
  const stage = { x: 36, y: 12, width: 960, height: 540 }
  const element = { x: 41, y: 22, width: 50, height: 25 }

  expect(designRect(element, stage, .5)).toEqual(rect)
})

it('snaps at six design pixels to the nearest edge or centre and keeps a locked axis stationary', () => {
  const targets = [{ x: 0, y: 0, width: 400, height: 200 }, { x: 221, y: 135, width: 7, height: 7 }]
  expect(snapMove(rect, { x: 84, y: 0 }, targets, false)).toMatchObject({ x: 90, guideX: 200 })
  expect(snapMove(rect, { x: 83, y: 0 }, targets, false)).toMatchObject({ x: 83, guideX: undefined })
  expect(snapMove(rect, { x: 112, y: 27 }, targets, true)).toEqual({ x: 111, y: 0, guideX: 221, guideY: undefined })
})

it('anchors the opposite corner and maintains aspect ratio even when the pointer crosses the anchor', () => {
  expect(resizeRect(rect, 'nw', { x: -30, y: 4 }, true)).toEqual({ x: -20, y: 5, width: 130, height: 65 })
  expect(resizeRect(rect, 's', { x: 40, y: 10 }, true)).toEqual({ ...rect, width: 120, height: 60 })
  expect(resizeRect(rect, 'e', { x: -200, y: 4 }, true)).toMatchObject({ width: 2, height: 1 })
  expect(resizeRect(rect, 'nw', { x: -30, y: 4 }, false)).toEqual({ x: -20, y: 24, width: 130, height: 46 })
})

it('translates an unkeyed gesture into a labelled batch and offsets only the copy on Alt-drag', () => {
  const ref = { slide, path: [0] }
  const el = DeckDoc.parse(source).element(ref)!
  const move = geometryOps({ type: 'moveCommit', ref, x: 13, y: -7 }, el)
  const copy = geometryOps({ type: 'moveCommit', ref, x: 2, y: 10, duplicate: true }, el)
  const doc = copy.ops.reduce((d, op) => d.apply(op).doc, DeckDoc.parse(source))

  expect(move).toMatchObject({ label: 'Move h1', ops: [{ type: 'ensureKey', ref },
    { type: 'setStyle', ref, props: { translate: '13px -7px' } }] })
  expect(doc.element(ref)?.style).toEqual({})
  expect(doc.element(copy.target)).toMatchObject({ k: 'h1', style: { translate: '2px 10px' } })
  expect(geometryOps({ type: 'resizeCommit', ref: { ...ref, k: 'heading' }, width: 60, height: 35,
    offset: { x: -10, y: 0 } }, el).ops).toHaveLength(1)
})

it('writes whole-pixel left and top for a drag in an absolutely placed deck', () => {
  const ref = { slide, path: [0], k: 'heading' }
  const el = DeckDoc.parse(source).element({ slide, path: [0] })!

  const move = geometryOps({ type: 'moveCommit', ref, x: 309.04, y: 346.5 }, el, 'left-top')

  expect(move.ops).toMatchObject([{ type: 'setStyle', props: { left: '309px', top: '347px' } }])
})

it('derives ordered steps including inherited visibility, a hide-only step and no notes', () => {
  const doc = DeckDoc.parse(source)
  const groups = stepGroups(doc.elements(slide), doc.slide(slide)!.stepCount)
  expect(groups.map(group => group.map(el => el.tag))).toEqual([['h1','main'], ['ul','li'], ['li'], []])
})

it('assigns successive steps to direct children in one batch, preserving effects and adding stable keys', () => {
  const doc = DeckDoc.parse(source)
  const list = doc.element({ slide, path: [1, 0] })!
  const ops = onePerItem(list, 3)
  const after = ops.reduce((d, op) => d.apply(op).doc, doc)

  expect(after.element(list.ref)?.children.map(el => [el.k, el.step, el.stepEnd, el.fx]))
    .toEqual([['li', 4, undefined, undefined], ['li-2', 5, 6, 'rise']])
  expect(after.element(list.ref)?.step).toBe(1)
  expect(insertionPoint(slide, doc.elements(slide))).toEqual({ parent: { slide, path: [1] }, index: 1 })
})

it('imports concurrent assets with safe, unique names and preserves both originals', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sw-copy-'))
  try {
    const original = Buffer.from('image')
    const names = await Promise.all(['../../Sea view.PNG', 'C:\\photos\\Sea view.png'].map(name => copyAsset(dir, name, original, false)))
    expect(names.sort()).toEqual(['assets/Sea-view-2.png', 'assets/Sea-view.png'])
    for (const name of names) expect(await readFile(join(dir, name))).toEqual(original)
    await expect(copyAsset(dir, 'unsafe.html', original, false)).rejects.toThrow('image file')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('moves an inline text run as a box and returns its authored display on the last geometry reset', () => {
  const original = '<section class="slide" data-id="first"><p>Meet <em data-k="name" style="display: inline">Ada</em></p></section>'
  const doc = DeckDoc.parse(original)
  const el = doc.element({ slide, k: 'name' })!
  const moved = styleOps(el, { translate: '10px 5px', width: '40px' }, true).reduce((d, op) => d.apply(op).doc, doc)
  const sized = styleOps(moved.element(el.ref)!, { translate: null }).reduce((d, op) => d.apply(op).doc, moved)
  const reset = styleOps(sized.element(el.ref)!, { width: null }).reduce((d, op) => d.apply(op).doc, sized)

  expect(sized.element(el.ref)!.style.display).toBe('inline-block')
  expect(reset.source).toBe(original)
})

it('reorders a hide-only click without putting a hide before its reveal', () => {
  const doc = DeckDoc.parse(source)
  const order = [3, 1, 2]
  const ops = reorderStepOps(slide, doc.elements(slide), order)
  const updated = ops.reduce((d, op) => d.apply(op).doc, doc)

  expect(ops.some(op => op.type === 'reorderSteps')).toBe(true)
  expect(updated.element({ slide, path: [1, 0] })?.step).toBe(2)
  expect(updated.element({ slide, path: [1, 0, 1] })).toMatchObject({ step: 3, stepEnd: 4, fx: 'rise' })
})
