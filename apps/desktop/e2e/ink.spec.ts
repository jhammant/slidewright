import { expect, type Page } from '@playwright/test'
import { clickMenu, test, windowNamed } from './fixture'

const title = 'A field guide to Slidewright'
const current = (page: Page) => page.evaluate(() => window.deck.current)
const map = 'main.deck [data-active] [data-k="map"]'
type Box = { x: number; y: number; width: number; height: number }
const box = (page: Page, selector: string) => page.locator(selector).evaluate(el => {
  const { x, y, width, height } = el.getBoundingClientRect()
  return { x, y, width, height }
})
/** Where the ink sits as fractions of the map's box: it should stay put however the map moves. Measured in one go, as each redraw replaces the path. */
const onMap = (page: Page) => page.evaluate(selector => {
  const ink = document.querySelector('svg.deck-ink path')?.getBoundingClientRect()
  const anchor = document.querySelector(selector)?.getBoundingClientRect()
  return ink && anchor ? [(ink.x - anchor.x) / anchor.width, (ink.y - anchor.y) / anchor.height, ink.width / anchor.width, ink.height / anchor.height] : null
}, map)
const near = (a: number[] | null, b: number[] | null) => !!a && !!b && a.every((n, i) => Math.abs(n - b[i]!) < .03)

test('ink drawn on the Slides window sticks to the map through a resize and a morph, Z removes it, and the Presenter draws and clears too', async ({ editor }) => {
  const { page, app } = editor
  await page.locator('[data-slide-id="welcome"]').click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(app, title + ' - Slides')
  const presenter = await windowNamed(app, title + ' - Presenter')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'welcome', step: 0 })

  await stage.keyboard.press('d')
  await expect(presenter.getByText('Drawing', { exact: true })).toBeVisible()
  await expect(presenter.getByRole('button', { name: 'Draw' })).toHaveAttribute('aria-pressed', 'true')
  const start: Box = await box(stage, map)
  const at = (x: number, y: number) => [start.x + start.width * x, start.y + start.height * y] as const
  await stage.mouse.move(...at(.3, .3))
  await stage.mouse.down()
  for (const [x, y] of [[.5, .25], [.7, .35], [.7, .55], [.5, .65], [.3, .55]] as const) await stage.mouse.move(...at(x, y), { steps: 4 })
  await stage.mouse.up()

  await expect(stage.locator('svg.deck-ink path')).toHaveCount(1)
  await expect(stage.locator('main.deck svg, main.deck path')).toHaveCount(0)
  expect(await current(stage)).toMatchObject({ id: 'welcome', step: 0 })
  await expect(presenter.frameLocator('[title="Current slide"]').locator('svg.deck-ink path')).toHaveCount(1)
  const drawn = await onMap(stage)
  expect(drawn?.[2]).toBeGreaterThan(.3)

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(win => win.getTitle().endsWith(' - Slides'))!.setContentSize(800, 450)
  })
  await expect.poll(async () => (await box(stage, map)).width).not.toBeCloseTo(start.width, 0)
  await expect.poll(async () => near(await onMap(stage), drawn)).toBe(true)

  await stage.keyboard.press('ArrowRight')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'inlet' })
  await expect.poll(async () => (await box(stage, map)).width).toBeLessThan(start.width / 2)
  await expect.poll(async () => near(await onMap(stage), drawn)).toBe(true)

  await stage.keyboard.press('z')
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(0)
  await expect(presenter.frameLocator('[title="Current slide"]').locator('svg.deck-ink path')).toHaveCount(0)

  // The Presenter's current preview draws on the Slides window too, and the Present menu clears everything.
  const pad = (await presenter.getByLabel('Point or draw on the current slide').boundingBox())!
  await presenter.mouse.move(pad.x + pad.width * .2, pad.y + pad.height * .2)
  await presenter.mouse.down()
  await presenter.mouse.move(pad.x + pad.width * .4, pad.y + pad.height * .4, { steps: 6 })
  await presenter.mouse.up()
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(1)
  await clickMenu(app, 'inkClear')
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(0)
  await expect(presenter.frameLocator('[title="Current slide"]').locator('svg.deck-ink path')).toHaveCount(0)
  await clickMenu(app, 'inkDraw')
  await expect(presenter.getByText('Drawing', { exact: true })).toBeHidden()
})

/** Where the first stroke sits as fractions of an element's box, measured in one go. */
const inkOn = (page: Page, selector: string) => page.evaluate(selector => {
  const ink = document.querySelector('svg.deck-ink path')?.getBoundingClientRect()
  const anchor = document.querySelector(selector)?.getBoundingClientRect()
  return ink && anchor ? [(ink.x - anchor.x) / anchor.width, (ink.y - anchor.y) / anchor.height, ink.width / anchor.width, ink.height / anchor.height] : null
}, selector)
const settled = (page: Page) => expect.poll(() => page.evaluate(() => document.querySelector('main.deck')!.getAnimations({ subtree: true }).length)).toBe(0)
const lensX = (page: Page) => page.locator('[data-lens]').evaluate(el => el.classList.contains('lens-on') ? parseFloat((el as HTMLElement).style.getPropertyValue('--lens-x')) : null)

test('the pen and the lens share the pointer: with the pen on it only draws, with it off it moves the lens, on the Slides window and from the Presenter', async ({ editor }) => {
  const { page, app } = editor
  await page.locator('[data-slide-id="tide-table"]').click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(app, title + ' - Slides')
  const presenter = await windowNamed(app, title + ' - Presenter')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'tide-table' })
  const area: Box = await box(stage, map)
  const slide: Box = await box(stage, 'main.deck > section[data-active]')
  // Lens positions are design pixels from the left of the map the lens layer covers.
  const design = (clientX: number) => (clientX - area.x) * 1920 / slide.width
  const [x, y] = [area.x + area.width / 2, area.y + area.height / 2]
  await stage.mouse.move(x - 4, y)
  await stage.mouse.move(x, y)
  await expect.poll(() => lensX(stage)).toBeCloseTo(design(x), -1)

  await stage.keyboard.press('d')
  await expect.poll(() => lensX(stage)).toBeNull()
  await stage.mouse.down()
  await stage.mouse.move(x + 60, y + 30, { steps: 4 })
  await stage.mouse.up()
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(1)
  expect(await lensX(stage)).toBeNull()
  await stage.keyboard.press('d')
  await expect.poll(() => lensX(stage)).toBeCloseTo(design(x + 60), -1)

  // From the Presenter: hovering its current slide aims the Stage's lens, until the pen is picked up there.
  const pad = (await presenter.getByLabel('Point or draw on the current slide').boundingBox())!
  await presenter.mouse.move(pad.x + pad.width * .59, pad.y + pad.height * .5)
  await presenter.mouse.move(pad.x + pad.width * .6, pad.y + pad.height * .5)
  const aimed = design(slide.x + slide.width * .6)
  await expect.poll(() => lensX(stage)).toBeCloseTo(aimed, -1)
  await presenter.keyboard.press('d')
  await expect(presenter.getByText('Drawing', { exact: true })).toBeVisible()
  await expect.poll(() => lensX(stage)).toBeNull()
  await presenter.mouse.down()
  await presenter.mouse.move(pad.x + pad.width * .7, pad.y + pad.height * .6, { steps: 4 })
  await presenter.mouse.up()
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(2)
  expect(await lensX(stage)).toBeNull()

  // Putting the pen down hands the lens back to the Slides window's own pointer, not to where the Presenter last aimed it.
  await presenter.keyboard.press('d')
  await expect(presenter.getByText('Drawing', { exact: true })).toBeHidden()
  expect(Math.abs(design(x + 60) - aimed)).toBeGreaterThan(50)
  await expect.poll(() => lensX(stage)).toBeCloseTo(design(x + 60), -1)
})

test('with fly, ink travels with its slide to the next one and back, stays on its slide on the map, and a click on the map picks a slide', async ({ editor }) => {
  const { page, app } = editor
  await page.locator('[data-slide-id="welcome"]').click()
  await page.getByRole('combobox', { name: 'Move between slides' }).selectOption('fly')
  await page.locator('[data-slide-id="folder"]').click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(app, title + ' - Slides')
  await expect(stage.locator('html')).toHaveAttribute('data-plane', '')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'folder' })
  await settled(stage)
  const heading = 'main.deck > section[data-id="folder"] h2'
  const start: Box = await box(stage, heading)
  await stage.keyboard.press('d')
  await stage.mouse.move(start.x + start.width * .1, start.y + start.height * .2)
  await stage.mouse.down()
  for (const [x, y] of [[.3, .1], [.5, .5], [.3, .9]] as const) await stage.mouse.move(start.x + start.width * x, start.y + start.height * y, { steps: 3 })
  await stage.mouse.up()
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(1)
  const drawn = await inkOn(stage, heading)

  await stage.keyboard.press('ArrowRight')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'readers' })
  await settled(stage)
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(0)
  await stage.keyboard.press('ArrowLeft')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'folder' })
  await settled(stage)
  await expect.poll(async () => near(await inkOn(stage, heading), drawn)).toBe(true)

  await stage.keyboard.press('m')
  await expect(stage.locator('html')).toHaveAttribute('data-overview', '')
  await settled(stage)
  await expect.poll(async () => (await box(stage, heading)).width).toBeLessThan(start.width / 2)
  await expect.poll(async () => near(await inkOn(stage, heading), drawn)).toBe(true)

  const other: Box = await box(stage, 'main.deck > section[data-id="crossing"]')
  await stage.mouse.click(other.x + other.width / 2, other.y + other.height / 2)
  await expect.poll(() => current(stage)).toMatchObject({ id: 'crossing' })
  await expect(stage.locator('html')).not.toHaveAttribute('data-overview', '')
  await expect(stage.locator('svg.deck-ink path')).toHaveCount(0)
})
