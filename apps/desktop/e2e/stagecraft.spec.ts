import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { clickMenu, test, windowNamed } from './fixture'

const title = 'A field guide to Slidewright'
const current = (page: Page) => page.evaluate(() => window.deck.current)
const stageFrame = (page: Page) => page.frameLocator('iframe[title="Slide preview"]')
const lensX = (page: Page) => page.locator('[data-active] > [data-lens]').evaluate(el => parseFloat((el as HTMLElement).style.getPropertyValue('--lens-x')))

test('inserts a lens layer, edits it whole over the dimmed slide, puts it away and undoes to the original bytes', async ({ editor }) => {
  const { page, app, disk, before } = editor
  await page.locator('[data-slide-id="welcome"]').click()
  const canvas = stageFrame(page)
  const layer = canvas.locator('section[data-id="welcome"] > [data-lens]')
  const heading = canvas.locator('section[data-id="welcome"] > h1')

  await clickMenu(app, 'insertLens')

  await expect.poll(disk).toMatch(/<div data-lens data-k="[^"]+"><p>Write what the lens reveals here\.<\/p><\/div>\s*<aside class="notes">/)
  await expect(layer).toBeVisible()
  await expect(heading).toHaveCSS('opacity', '0.3')
  await expect(page.getByText('Editing the lens layer')).toBeVisible()
  // Selecting on the canvas opens the Format tab; clicking an open tab would close the inspector.
  await expect(page.getByRole('tab', { name: 'Format' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('region', { name: 'Lens layer' }).getByLabel('Lens shape').selectOption('square')
  await expect.poll(disk).toContain('data-lens-shape="square"')

  await page.getByRole('button', { name: 'Done', exact: true }).click()

  await expect(layer).toBeHidden()
  await expect(heading).toHaveCSS('opacity', '1')
  await page.getByRole('tab', { name: 'Slide' }).click()
  await expect(page.getByText('Lens layer', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Has a lens layer' }).click()
  await expect(layer).toBeVisible()
  await clickMenu(app, 'undo')
  await clickMenu(app, 'undo')
  await expect.poll(disk).toBe(before)
})

test('presents the lens under the pointer and from the Presenter preview, switches it with L, and softens earlier steps', async ({ editor }) => {
  const { page } = editor
  await page.locator('[data-slide-id="tide-table"]').click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(editor.app, title + ' - Slides')
  const presenter = await windowNamed(editor.app, title + ' - Presenter')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'tide-table', step: 0 })
  const layer = stage.locator('[data-active] > [data-lens]')
  const map = (await stage.locator('[data-active] > [data-k="map"]').boundingBox())!

  await stage.mouse.move(map.x + map.width / 2, map.y + map.height / 2)
  await expect(layer).toHaveClass(/\blens-on\b/)
  await stage.keyboard.press('l')
  await expect(layer).not.toHaveClass(/\blens-on\b/)
  await stage.keyboard.press('l')
  await expect(layer).toHaveClass(/\blens-on\b/)
  // The pointer leaving the window puts the lens away.
  await stage.evaluate(() => document.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })))
  await expect(layer).not.toHaveClass(/\blens-on\b/)

  // 70% across the slide is 304px into the map, which starts at 1040px of 1920.
  const gesture = (await presenter.getByLabel('Point or draw on the current slide').boundingBox())!
  await presenter.mouse.move(gesture.x + gesture.width * .7, gesture.y + gesture.height * .5)
  await expect(layer).toHaveClass(/\blens-on\b/)
  await expect.poll(async () => Math.abs(await lensX(stage) - 304)).toBeLessThan(8)
  await expect(presenter.frameLocator('[title="Current slide"]').locator('[data-active] > [data-lens]')).toHaveClass(/\blens-on\b/)
  await presenter.mouse.move(gesture.x - 20, gesture.y - 20)
  await expect(layer).not.toHaveClass(/\blens-on\b/)

  await stage.keyboard.press('ArrowRight')
  await stage.keyboard.press('ArrowRight')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'tide-table', step: 2 })
  const low = stage.locator('[data-active] [data-k="low"]')
  await expect(low).toHaveClass(/\bis-earlier\b/)
  await expect(low).toHaveCSS('opacity', '0.5')
  await expect(stage.locator('[data-active] [data-k="slack"]')).toHaveCSS('opacity', '1')
  await expect(stage.locator('[data-active] [data-k="title"]')).toHaveCSS('opacity', '1')
})

test('frames and tilts an image from the Format tab, keeps its outline on the untilted box, and softens steps from the Steps tab', async ({ editor }) => {
  const { page, dir, disk } = editor
  await page.locator('[data-slide-id="field-copy"]').click()
  const canvas = stageFrame(page)
  const image = canvas.locator('section[data-id="field-copy"] > img')
  await image.click()
  await expect(page.getByRole('tab', { name: 'Format' })).toHaveAttribute('aria-selected', 'true')
  const panel = page.getByRole('region', { name: 'Frame and tilt' })

  await panel.getByLabel('Frame', { exact: true }).selectOption('phone')
  await expect.poll(disk).toMatch(/<img data-k="map"[^>]* data-frame="phone"/)
  await expect.poll(() => image.evaluate(el => (el as HTMLElement).style.getPropertyValue('--frame-unit'))).not.toBe('')
  await panel.getByRole('slider', { name: 'Tilt left-right' }).press('End')
  await expect.poll(disk).toMatch(/<img data-k="map"[^>]* style="--tilt-x: 30deg"/)
  await expect.poll(() => image.evaluate(el => getComputedStyle(el).transform)).not.toBe('none')

  const boxes = await image.evaluate(el => {
    const main = document.querySelector<HTMLElement>('main.deck')!
    const scale = main.getBoundingClientRect().width / main.offsetWidth
    return { outline: document.querySelector('[data-editor-selection]')!.getBoundingClientRect().width,
      layout: (el as HTMLElement).offsetWidth * scale, tilted: el.getBoundingClientRect().width }
  })
  expect(Math.abs(boxes.outline - boxes.layout)).toBeLessThan(2)
  expect(Math.abs(boxes.tilted - boxes.layout)).toBeGreaterThan(2)
  await panel.getByRole('button', { name: 'Reset tilt' }).click()
  await expect.poll(disk).not.toContain('--tilt-x')

  await page.locator('[data-slide-id="landmarks"]').click()
  await page.getByRole('tab', { name: 'Steps' }).click()
  // The boxes show the deck's state, so they change once the edit lands.
  const slideFocus = page.getByRole('checkbox', { name: 'Soften earlier steps', exact: true })
  await slideFocus.click()
  await expect(slideFocus).toBeChecked()
  await expect.poll(disk).toContain('data-id="landmarks" data-title="Trace the route" data-focus="step"')
  await page.getByRole('button', { name: 'Step forward' }).click()
  await page.getByRole('button', { name: 'Step forward' }).click()
  await expect(canvas.locator('[data-k="gate"]')).toHaveClass(/\bis-earlier\b/)
  await expect(canvas.locator('[data-k="gate"]')).toHaveCSS('opacity', '0.5')
  const deckFocus = page.getByRole('checkbox', { name: 'Soften earlier steps on every slide' })
  await deckFocus.click()
  await expect(deckFocus).toBeChecked()
  await expect.poll(async () => JSON.parse(await readFile(join(dir, 'deck.json'), 'utf8')).focus).toBe('step')
})
