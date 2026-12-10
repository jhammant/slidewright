// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { DeckDoc, type Op } from '@slidewright/core'
import { frameMargin, frameRect } from '../src/agent/frame-shape'
import { frameOps, unframeOps, unframedStyle } from '../src/shared/frames'

const slide = { x: 0, y: 0, width: 1920, height: 1080 }
const apply = (doc: DeckDoc, ops: Op[]) => ops.reduce((d, op) => d.apply(op).doc, doc)

it('makes a portrait picture a laptop as wide as the picture was tall, where the picture was and inside the slide', () => {
  // Arrange
  const map = { x: 1056, y: 120, width: 768, height: 840 }

  // Act
  const laptop = frameRect(map, slide, .67)

  // Assert
  expect(frameMargin(slide)).toBe(81)
  expect(laptop).toEqual({ x: 999, y: 258.6, width: 840, height: 562.8 })
})

it('keeps the width of a landscape picture in a laptop and the height of a portrait one in a phone', () => {
  // Arrange
  const landscape = { x: 300, y: 200, width: 900, height: 500 }, portrait = { x: 1200, y: 100, width: 500, height: 800 }

  // Act
  const laptop = frameRect(landscape, slide, .67), phone = frameRect(portrait, slide, 2)

  // Assert
  expect(laptop).toEqual({ x: 300, y: 148.5, width: 900, height: 603 })
  expect(phone).toEqual({ x: 1250, y: 100, width: 400, height: 800 })
})

it('makes a full-bleed picture a phone that stands inside the slide with a margin, centred where the picture was', () => {
  // Act
  const phone = frameRect(slide, slide, 2.09)

  // Assert
  expect(phone).toEqual({ x: 740.38, y: 81, width: 439.23, height: 918 })
})

it('keeps a browser window the shape and place of an element that is already inside the slide', () => {
  // Arrange
  const box = { x: 200, y: 300, width: 600, height: 400 }

  // Act
  const browser = frameRect(box, slide, undefined)

  // Assert
  expect(browser).toEqual(box)
})

it('frames, changes device and unframes in single edits, and None restores the size, fit and place from before', () => {
  // Arrange
  const source = '<section class="slide" data-id="s"><img data-k="map" src="a.png" alt="Map" style="object-fit: contain"></section>'
  const doc = DeckDoc.parse(source)
  const ref = { slide: 's', k: 'map' }

  // Act
  const laptop = apply(doc, frameOps(doc.element(ref)!, { frame: 'laptop', width: 960, height: 645, offset: { x: -12.5, y: 4 } }))
  const tilted = apply(laptop, [{ type: 'setStyle', ref, props: { '--tilt-x': '-12deg' } }])
  const phone = apply(tilted, frameOps(tilted.element(ref)!, { frame: 'phone', width: 300, height: 626, offset: { x: 40, y: 0 } }))
  const none = apply(phone, unframeOps(phone.element(ref)!))
  const straightBack = apply(laptop, unframeOps(laptop.element(ref)!))

  // Assert
  const framed = laptop.element(ref)!
  expect(framed.attrs['data-frame']).toBe('laptop')
  expect(framed.style).toMatchObject({ width: '960px', height: '645px', translate: '-12.5px 4px', 'object-fit': 'cover' })
  expect(unframedStyle(framed.attrs['data-sw-unframed'])).toEqual({ width: '', height: '', translate: '', 'object-fit': 'contain' })
  expect(phone.element(ref)!.attrs['data-sw-unframed']).toBe(framed.attrs['data-sw-unframed'])
  expect(phone.element(ref)!.style).toMatchObject({ width: '300px', height: '626px', '--tilt-x': '-12deg' })
  expect(none.element(ref)!.attrs).not.toHaveProperty('data-frame')
  expect(none.element(ref)!.attrs).not.toHaveProperty('data-sw-unframed')
  expect(none.element(ref)!.style).toEqual({ 'object-fit': 'contain', '--tilt-x': '-12deg' })
  expect(straightBack.source).toBe(source)
})

it('places a frame with whole-pixel left and top in decks that position absolutely, and keys an unkeyed element', () => {
  // Arrange
  const doc = DeckDoc.parse('<section class="slide" data-id="s"><div data-block="chart" style="left: 10px; top: 20px"></div></section>')
  const el = doc.element({ slide: 's', path: [0] })!

  // Act
  const ops = frameOps(el, { frame: 'browser', width: 640.5, height: 400, offset: { x: 81.4, y: 99.6 } }, 'left-top')
  const after = apply(doc, ops)

  // Assert
  expect(ops[0]).toEqual({ type: 'ensureKey', ref: el.ref })
  const framed = after.element({ slide: 's', path: [0] })!
  expect(framed.style).toEqual({ left: '81px', top: '100px', width: '640.5px', height: '400px' })
  expect(unframedStyle(framed.attrs['data-sw-unframed'])).toEqual({ width: '', height: '', left: '10px', top: '20px' })
})
