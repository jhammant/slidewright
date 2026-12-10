import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type CDPSession, type Page } from '@playwright/test'
import { clickMenu, test, windowNamed, type Fixture } from './fixture'

// Synthetic touch and pen input through the Chrome DevTools Protocol, as a touch screen or a stylus would send it.
// It exercises the page's handling of touch and pen pointer events; it is not a test on real hardware.

const title = 'A field guide to Slidewright'
type Point = readonly [number, number]
const current = (page: Page) => page.evaluate(() => window.deck.current)
const settled = (page: Page) => expect.poll(() => page.evaluate(() => document.querySelector('main.deck')!.getAnimations({ subtree: true }).length)).toBe(0)
const lensX = (page: Page) => page.locator('[data-lens]').evaluate(el => el.classList.contains('lens-on') ? parseFloat((el as HTMLElement).style.getPropertyValue('--lens-x')) : null)

async function cdp(page: Page) {
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  return session
}

const touch = (session: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
  session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: .6 })) })

/** Points from a to b, `count` steps after a. */
const line = (a: Point, b: Point, count = 10): Point[] => Array.from({ length: count }, (_, i) => [a[0] + (b[0] - a[0]) * (i + 1) / count, a[1] + (b[1] - a[1]) * (i + 1) / count])

/** One finger down at the first point, through the rest, and up. */
async function fingerDrag(session: CDPSession, points: Point[]) {
  await touch(session, 'touchStart', [points[0]!])
  for (const point of points.slice(1)) await touch(session, 'touchMove', [point])
  await touch(session, 'touchEnd', [])
}

/** A stylus pressing at the first point, moving through the rest with pressure, and lifting. */
async function penDrag(session: CDPSession, points: Point[]) {
  const pen = { pointerType: 'pen' as const, button: 'left' as const, force: .5 }
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0]![0], y: points[0]![1], pointerType: 'pen', force: 0 })
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0]![0], y: points[0]![1], buttons: 1, clickCount: 1, ...pen })
  for (const [x, y] of points.slice(1)) await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 1, ...pen })
  const [x, y] = points.at(-1)!
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, buttons: 0, clickCount: 1, ...pen })
}

/** Count what a drag must not cause: cancelled pointers, scrolling and selected text. */
async function watch(page: Page) {
  await page.evaluate(() => {
    const seen = { cancel: 0, pen: 0, touch: 0, scrolled: 0 }
    Object.assign(window, { seen })
    addEventListener('pointercancel', () => seen.cancel++, true)
    // The pen's own pointerdown stops at the player, so its moves show which kind of pointer drew.
    addEventListener('pointermove', event => { if (event.pointerType === 'pen' || event.pointerType === 'touch') seen[event.pointerType]++ }, true)
    addEventListener('scroll', () => seen.scrolled++, true)
  })
}
const seen = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { seen: Record<'cancel' | 'pen' | 'touch' | 'scrolled', number> }).seen,
  scroll: [scrollX, scrollY, document.scrollingElement?.scrollTop ?? 0], selected: getSelection()?.toString() ?? '' }))

/** The window boxes of the ink's strokes. */
const strokes = (page: Page) => page.locator('svg.deck-ink path').evaluateAll(paths => paths.map(path => {
  const { x, y, width, height } = path.getBoundingClientRect()
  return { x, y, width, height }
}))

async function play({ page, app }: Fixture, slide: string) {
  await page.locator(`[data-slide-id="${slide}"]`).click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(app, title + ' - Slides')
  const presenter = await windowNamed(app, title + ' - Presenter')
  await expect.poll(() => current(stage)).toMatchObject({ id: slide })
  await settled(stage)
  return { stage, presenter }
}

/** A drag across the middle of a box, as points from 20% to 70% across and 30% to 60% down. */
function across(box: { x: number; y: number; width: number; height: number }): Point[] {
  const at = (x: number, y: number): Point => [box.x + box.width * x, box.y + box.height * y]
  return [at(.2, .3), ...line(at(.2, .3), at(.7, .3)), ...line(at(.7, .3), at(.7, .6))]
}

test('a finger or a stylus draws one unbroken stroke on the Slides window, and a second finger does not disturb it', async ({ editor }) => {
  const { stage } = await play(editor, 'welcome')
  const session = await cdp(stage)
  await watch(stage)
  await stage.keyboard.press('d')
  const slide = (await stage.locator('main.deck > section[data-active]').boundingBox())!
  const drag = across(slide)

  const drawn = expect.objectContaining({ width: expect.closeTo(slide.width * .5, -1), height: expect.closeTo(slide.height * .3, -1) })
  await fingerDrag(session, drag)
  await expect.poll(() => strokes(stage)).toEqual([drawn])
  await penDrag(session, drag.map(([x, y]) => [x, y + slide.height * .3]))
  await expect.poll(() => strokes(stage)).toEqual([drawn, drawn])

  // A second finger lands, moves and lifts while the first draws: the stroke follows only the first.
  await stage.keyboard.press('Shift+z')
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(0)
  const other: Point = [slide.x + slide.width * .9, slide.y + slide.height * .9]
  await touch(session, 'touchStart', [drag[0]!])
  for (const point of drag.slice(1, 6)) await touch(session, 'touchMove', [point])
  await touch(session, 'touchStart', [drag[5]!, other])
  for (const [i, point] of drag.slice(6, 12).entries()) await touch(session, 'touchMove', [point, [other[0] - 8 * i, other[1] - 8 * i]])
  for (const point of drag.slice(12)) await touch(session, 'touchMove', [point])
  await touch(session, 'touchEnd', [])
  await expect.poll(() => strokes(stage)).toEqual([drawn])

  expect(await seen(stage)).toEqual({ cancel: 0, pen: expect.any(Number), touch: expect.any(Number), scrolled: 0, scroll: [0, 0, 0], selected: '' })
  expect(await seen(stage)).not.toMatchObject({ pen: 0 })
  expect(await seen(stage)).not.toMatchObject({ touch: 0 })
  expect(await current(stage)).toMatchObject({ id: 'welcome', step: 0 })
})

test('a finger or a stylus on the Presenter’s current slide draws one stroke on the Slides window', async ({ editor }) => {
  const { stage, presenter } = await play(editor, 'welcome')
  const session = await cdp(presenter)
  await watch(presenter)
  await presenter.keyboard.press('d')
  await expect(presenter.getByText('Drawing', { exact: true })).toBeVisible()
  const pad = (await presenter.getByLabel('Point or draw on the current slide').boundingBox())!
  const slide = (await stage.locator('main.deck > section[data-active]').boundingBox())!

  const drawn = expect.objectContaining({ width: expect.closeTo(slide.width * .5, -1), height: expect.closeTo(slide.height * .3, -1) })
  // The Slides window gets the stroke as it grows and then whole, so wait for the whole of it.
  await fingerDrag(session, across(pad))
  await expect.poll(() => strokes(stage)).toEqual([drawn])
  await penDrag(session, across(pad).map(([x, y]) => [x, y + pad.height * .3]))
  await expect.poll(() => strokes(stage)).toEqual([drawn, drawn])
  expect(await seen(presenter)).toMatchObject({ cancel: 0, scrolled: 0, selected: '' })
  expect(await seen(presenter)).not.toMatchObject({ pen: 0 })
  expect(await seen(presenter)).not.toMatchObject({ touch: 0 })
  expect(await current(stage)).toMatchObject({ id: 'welcome', step: 0 })
})

test('a finger drags the lens on the Slides window and from the Presenter, and lifting it puts the lens away', async ({ editor }) => {
  const { stage, presenter } = await play(editor, 'tide-table')
  const session = await cdp(stage)
  await watch(stage)
  const area = (await stage.locator('main.deck [data-active] [data-k="map"]').boundingBox())!
  const slide = (await stage.locator('main.deck > section[data-active]').boundingBox())!
  const design = (clientX: number) => (clientX - area.x) * 1920 / slide.width
  const start: Point = [area.x + area.width * .4, area.y + area.height / 2]
  const end: Point = [area.x + area.width * .6, area.y + area.height / 2]

  await touch(session, 'touchStart', [start])
  await expect.poll(() => lensX(stage)).toBeCloseTo(design(start[0]), -1)
  for (const point of line(start, end)) await touch(session, 'touchMove', [point])
  await expect.poll(() => lensX(stage)).toBeCloseTo(design(end[0]), -1)
  await touch(session, 'touchEnd', [])
  await expect.poll(() => lensX(stage)).toBeNull()
  expect(await seen(stage)).toMatchObject({ cancel: 0, scrolled: 0, selected: '' })
  expect(await seen(stage)).not.toMatchObject({ touch: 0 })

  const remote = await cdp(presenter)
  const pad = (await presenter.getByLabel('Point or draw on the current slide').boundingBox())!
  const from: Point = [pad.x + pad.width * .55, pad.y + pad.height * .5], to: Point = [pad.x + pad.width * .65, pad.y + pad.height * .5]
  await touch(remote, 'touchStart', [from])
  for (const point of line(from, to)) await touch(remote, 'touchMove', [point])
  await expect.poll(() => lensX(stage)).toBeCloseTo(design(slide.x + slide.width * .65), -1)
  await touch(remote, 'touchEnd', [])
  await expect.poll(() => lensX(stage)).toBeNull()
  expect(await current(stage)).toMatchObject({ id: 'tide-table' })
})

test('with fly, a trackpad pinch and a two-finger pinch on a touch screen open the map and close it again', async ({ editor }) => {
  const { page, dir } = editor
  await page.locator('[data-slide-id="welcome"]').click()
  await page.getByRole('combobox', { name: 'Move between slides' }).selectOption('fly')
  await expect.poll(() => readFile(join(dir, 'deck.json'), 'utf8')).toMatch(/"travel": ?"fly"/)
  const { stage } = await play(editor, 'inlet')
  await expect(stage.locator('html')).toHaveAttribute('data-plane', '')
  const session = await cdp(stage)
  const [x, y] = await stage.evaluate(() => [innerWidth / 2, innerHeight / 2])
  const html = stage.locator('html')

  for (const gestureSourceType of ['mouse', 'touch'] as const) {
    await session.send('Input.synthesizePinchGesture', { x, y, scaleFactor: .5, gestureSourceType })
    await expect(html).toHaveAttribute('data-overview', '')
    await settled(stage)
    // Pinching back in over a slide on the map flies to that slide: here, the one the talk is on.
    const here = (await stage.locator('main.deck > section[data-id="inlet"]').boundingBox())!
    await session.send('Input.synthesizePinchGesture', { x: here.x + here.width / 2, y: here.y + here.height / 2, scaleFactor: 2, gestureSourceType })
    await expect(html).not.toHaveAttribute('data-overview')
    await settled(stage)
    expect(await current(stage)).toMatchObject({ id: 'inlet' })
  }
})

test.describe('while recording', () => {
  test.use({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })

  test('on the recorded Slides window a finger moves the lens, draws one stroke and pinches the map open and shut', async ({ editor }) => {
    const { page, app } = editor
    await clickMenu(app, 'recordTalk')
    await page.getByRole('dialog', { name: 'Record Talk' }).getByRole('button', { name: 'Start Recording' }).click()
    const stage = await windowNamed(app, title + ' - Slides')
    const presenter = await windowNamed(app, title + ' - Presenter')
    await expect(presenter.getByRole('status').filter({ hasText: /^Recording \d:\d\d$/ })).toBeVisible({ timeout: 15000 })
    await expect(stage.locator('canvas[layoutsubtree] main.deck')).toHaveCount(1)
    await expect.poll(async () => {
      if ((await current(stage)).id !== 'tide-table') await stage.keyboard.press('ArrowRight')
      return (await current(stage)).id
    }, { timeout: 20000 }).toBe('tide-table')
    await settled(stage)
    const session = await cdp(stage)
    await watch(stage)

    const area = (await stage.locator('main.deck [data-active] [data-k="map"]').boundingBox())!
    const slide = (await stage.locator('main.deck > section[data-active]').boundingBox())!
    const design = (clientX: number) => (clientX - area.x) * 1920 / slide.width
    const start: Point = [area.x + area.width * .4, area.y + area.height / 2]
    const end: Point = [area.x + area.width * .6, area.y + area.height / 2]
    await touch(session, 'touchStart', [start])
    for (const point of line(start, end)) await touch(session, 'touchMove', [point])
    await expect.poll(() => lensX(stage)).toBeCloseTo(design(end[0]), -1)
    await touch(session, 'touchEnd', [])
    await expect.poll(() => lensX(stage)).toBeNull()

    await stage.keyboard.press('d')
    await fingerDrag(session, across(slide))
    await expect.poll(() => strokes(stage)).toEqual([expect.objectContaining({ width: expect.closeTo(slide.width * .5, -1), height: expect.closeTo(slide.height * .3, -1) })])
    await stage.keyboard.press('d')

    const [x, y] = await stage.evaluate(() => [innerWidth / 2, innerHeight / 2])
    await session.send('Input.synthesizePinchGesture', { x, y, scaleFactor: .5, gestureSourceType: 'touch' })
    await expect(stage.locator('html')).toHaveAttribute('data-overview', '')
    await settled(stage)
    const here = (await stage.locator('main.deck > section[data-id="tide-table"]').boundingBox())!
    await session.send('Input.synthesizePinchGesture', { x: here.x + here.width / 2, y: here.y + here.height / 2, scaleFactor: 2, gestureSourceType: 'touch' })
    await expect(stage.locator('html')).not.toHaveAttribute('data-overview')
    expect(await current(stage)).toMatchObject({ id: 'tide-table' })
    expect(await seen(stage)).toMatchObject({ cancel: 0, scrolled: 0, selected: '' })
  })
})
