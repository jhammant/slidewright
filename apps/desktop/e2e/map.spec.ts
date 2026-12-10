import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Frame, type Page } from '@playwright/test'
import { clickMenu, test, windowNamed } from './fixture'

const title = 'A field guide to Slidewright'
const current = (page: Page | Frame) => page.evaluate(() => window.deck.current)

/** Wait until the camera and any Morph come to rest. */
async function rest(page: Page | Frame) {
  await expect.poll(() => page.evaluate(() => document.querySelector('main.deck')!.getAnimations({ subtree: true }).length)).toBe(0)
}

/** Whether the current slide fills the middle of the view once the camera rests. */
async function centred(page: Page) {
  await rest(page)
  return page.evaluate(() => {
    const box = document.querySelector('main.deck > section.slide[data-active]')!.getBoundingClientRect()
    return Math.abs(box.left + box.width / 2 - innerWidth / 2) < 2 && Math.abs(box.top + box.height / 2 - innerHeight / 2) < 2
  })
}

/** Slides placed on the map, and whether every one of them is inside the view. */
function mapShown(page: Page | Frame) {
  return page.evaluate(() => {
    const placed = Array.from(document.querySelectorAll<HTMLElement>('main.deck > section.slide[data-on-map]'))
    return { ids: placed.map(slide => slide.dataset.id), allInView: placed.every(slide => {
      const box = slide.getBoundingClientRect()
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
    }) }
  })
}

test('flies across the map while presenting, shows the whole talk with M and re-lays it for another route', async ({ editor }) => {
  const { page, app, dir } = editor
  await page.locator('[data-slide-id="welcome"]').click()
  await page.getByRole('combobox', { name: 'Move between slides' }).selectOption('fly')
  await expect.poll(() => readFile(join(dir, 'deck.json'), 'utf8')).toMatch(/"travel": ?"fly"/)

  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(app, title + ' - Slides')
  const presenter = await windowNamed(app, title + ' - Presenter')
  await expect(stage.locator('html')).toHaveAttribute('data-plane', '')
  await stage.keyboard.press('ArrowRight')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'inlet', step: 0 })
  expect(await stage.locator('main.deck').getAttribute('data-camera')).toBe('stay')
  // A key press during the Morph only finishes it, so let it play out.
  await rest(stage)
  await stage.keyboard.press('ArrowRight')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'folder', index: 2 })
  expect(await stage.locator('main.deck').getAttribute('data-camera')).toBe('pan')
  expect(await centred(stage)).toBe(true)

  await stage.keyboard.press('m')
  await expect(stage.locator('html')).toHaveAttribute('data-overview', '')
  await expect(presenter.getByRole('button', { name: 'Map', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await rest(stage)
  expect(await mapShown(stage)).toEqual({ allInView: true,
    ids: ['welcome', 'inlet', 'folder', 'readers', 'crossing', 'landmarks', 'three-cues', 'field-copy', 'tide-table', 'field-note'] })
  await expect(stage.locator('.deck-map-label')).toHaveText('Map · All slides — 3 of 10: A deck fits in a folder')
  // Slides already shown are a little dimmer, never greyed out.
  await expect(stage.locator('[data-id="welcome"]')).toHaveAttribute('data-visited', '')
  await expect(stage.locator('[data-id="welcome"]')).toHaveCSS('opacity', '0.88')
  await expect(stage.locator('[data-id="readers"]')).toHaveCSS('opacity', '1')
  await stage.keyboard.press('ArrowRight')
  await expect(stage.locator('.deck-map-label')).toHaveText('Map · All slides — 4 of 10: One stop, two audiences')
  await stage.keyboard.press('Enter')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'readers', index: 3 })
  await expect(stage.locator('html')).not.toHaveAttribute('data-overview', '')
  await expect(presenter.getByRole('button', { name: 'Map', exact: true })).toHaveAttribute('aria-pressed', 'false')
  expect(await centred(stage)).toBe(true)

  await presenter.getByLabel('Presentation route').selectOption('short-walk')
  await presenter.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(stage.locator('.deck-map-label')).toHaveText('Map · Short walk — Off route: One stop, two audiences')
  await rest(stage)
  // The visited slide the route leaves out stays on the map, in the group below the path.
  expect(await mapShown(stage)).toEqual({ allInView: true,
    ids: ['welcome', 'inlet', 'folder', 'readers', 'crossing', 'landmarks', 'field-copy', 'field-note'] })
  expect(await stage.evaluate(() => ['folder', 'readers', 'field-note'].map(id =>
    getComputedStyle(document.querySelector('[data-id="' + id + '"]')!).getPropertyValue('--map-y')))).toEqual(['2970', '2970', '1350'])
  await stage.keyboard.press('Escape')
  await expect(stage.locator('html')).not.toHaveAttribute('data-overview', '')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'readers', index: -1 })

  const fly = presenter.getByRole('checkbox', { name: 'Fly across the map' })
  await fly.click()
  await expect(fly).not.toBeChecked()
  await expect(stage.locator('html')).not.toHaveAttribute('data-plane', '')
  await presenter.getByRole('button', { name: 'End', exact: true }).click()
  await expect.poll(() => stage.isClosed() && presenter.isClosed()).toBe(true)
})

test('View → Map shows the deck as a read-only map and a click picks the slide to edit', async ({ editor }) => {
  const { page, app } = editor
  await page.locator('[data-slide-id="folder"]').click()

  await clickMenu(app, 'map')
  const view = page.getByRole('region', { name: 'Map of the deck' })
  await expect(view).toBeVisible()
  await expect.poll(() => page.frames().some(f => f.url().includes('control=map'))).toBe(true)
  const map = page.frames().find(f => f.url().includes('control=map'))!
  await expect(map.locator('html')).toHaveAttribute('data-overview', '')
  await rest(map)
  expect((await mapShown(map)).allInView).toBe(true)
  await page.frameLocator('iframe[title="Map of the deck"]').locator('section[data-id="crossing"]').click({ force: true })

  await expect(view).toBeHidden()
  await expect(page.locator('footer')).toContainText('Slide 5 of 11')
})
