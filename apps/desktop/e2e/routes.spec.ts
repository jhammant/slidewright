import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { clickMenu, menuEnabled, mod, test, windowNamed } from './fixture'

test('edits, presents and exports one cut, including appendix returns and phone navigation', async ({ editor }) => {
  const { app, page, disk, before, dir } = editor
  const nav = page.getByRole('navigation', { name: 'Slide navigator' })
  await nav.getByRole('button', { name: 'Manage routes…' }).click()
  const manage = page.getByRole('dialog', { name: 'Manage routes' })
  await manage.getByLabel('Route title').fill('Lantern walk')
  await manage.getByLabel('Target minutes').fill('8')
  await manage.getByRole('button', { name: 'Add route' }).click()
  await expect(manage.getByLabel('Route to edit')).toHaveValue('lantern-walk')
  await manage.getByRole('button', { name: 'Done' }).click()

  await nav.locator('[data-slide-id="inlet"]').click()
  await nav.locator('[data-slide-id="folder"]').click({ modifiers: ['Shift'] })
  const exclude = nav.getByLabel('Leave out of this route')
  await exclude.click()
  await expect(exclude).toBeChecked()
  await expect(nav.getByText('Left out', { exact: true })).toHaveCount(2)
  await expect.poll(disk).not.toBe(before)
  await clickMenu(app, 'undo')
  await expect.poll(disk).toBe(before)
  await expect(exclude).not.toBeChecked()
  await exclude.click()
  await expect(exclude).toBeChecked()

  await nav.locator('[data-slide-id="welcome"]').click()
  await page.frameLocator('iframe[title="Slide preview"]').locator('[data-active] h1').click()
  await page.getByLabel('Link to slide…').selectOption('high-water')
  await expect.poll(disk).toContain('<a href="#high-water">')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(app, 'A field guide to Slidewright - Slides')
  const presenter = await windowNamed(app, 'A field guide to Slidewright - Presenter')
  const active = stage.locator('section[data-active]')
  await expect(presenter.getByText('1 of 7', { exact: true })).toBeVisible()
  await active.getByRole('link', { name: 'A field guide to Slidewright' }).click()
  await expect(active).toHaveAttribute('data-id', 'high-water')
  await presenter.getByRole('button', { name: 'Back to A field guide to Slidewright' }).click()
  await expect(active).toHaveAttribute('data-id', 'welcome')

  await presenter.getByRole('button', { name: 'Phone Remote…' }).click()
  const phone = presenter.getByRole('dialog', { name: 'Phone Remote' })
  await phone.getByRole('button', { name: 'Turn On' }).click()
  const address = await phone.getByLabel('Remote address').innerText()
  expect((await fetch(address + '/command', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'next' }) })).status).toBe(204)
  await expect(active).toHaveAttribute('data-id', 'readers')
  await phone.getByRole('button', { name: 'Close' }).click()
  await expect(presenter.getByText('2 of 7', { exact: true })).toBeVisible()
  await presenter.getByLabel('Presentation route').selectOption('short-walk')
  await expect(active).toHaveAttribute('data-id', 'readers')
  await expect(presenter.getByText('Off route · 6 slides', { exact: true })).toBeVisible()
  await presenter.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(active).toHaveAttribute('data-id', 'crossing')
  await presenter.getByRole('button', { name: 'End', exact: true }).click()

  const path = join(dir, '..', 'lantern.pdf')
  await app.evaluate(({ dialog }, path) => { Object.assign(dialog, { showSaveDialog: async () => ({ canceled: false, filePath: path }) }) }, path)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Export deck' })
  await sheet.getByLabel('Format', { exact: true }).selectOption('pdf')
  await sheet.getByLabel('Route', { exact: true }).selectOption('lantern-walk')
  await sheet.getByRole('button', { name: 'Choose file…' }).click()
  await sheet.getByRole('button', { name: 'Export', exact: true }).click()
  const next = sheet.getByRole('button', { name: /Continue export|Reveal in Finder/ })
  await expect(next).toBeVisible({ timeout: 30000 })
  if (await next.textContent() === 'Continue export') await next.click()
  await expect(sheet.getByRole('button', { name: 'Reveal in Finder' })).toBeVisible({ timeout: 30000 })
  expect((await readFile(path, 'latin1')).match(/\/Type\s*\/Page\b/g)).toHaveLength(7)
})

test('keeps on-route strip and number moves ordinary and restores the original build after an appendix reload', async ({ editor }) => {
  const { page, app, dir } = editor
  await page.getByLabel('Slide route').selectOption('short-walk')
  await page.locator('[data-slide-id="folder"]').click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(app, 'A field guide to Slidewright - Slides')
  const presenter = await windowNamed(app, 'A field guide to Slidewright - Presenter')
  const active = stage.locator('section[data-active]')
  const strip = presenter.getByRole('navigation', { name: 'Slide strip' })
  const back = presenter.getByRole('button', { name: /^Back to / })
  await expect(active).toHaveAttribute('data-id', 'folder')
  await expect(back).toHaveCount(0)

  await strip.getByRole('button', { name: 'Slide 1, A field guide to Slidewright', exact: true }).click()
  await expect(active).toHaveAttribute('data-id', 'welcome')
  await expect(back).toHaveCount(0)
  await presenter.keyboard.press('4')
  await presenter.keyboard.press('Enter')
  await expect(active).toHaveAttribute('data-id', 'landmarks')
  await expect(back).toHaveCount(0)
  await presenter.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(active).toHaveAttribute('data-step', '1')
  await strip.getByRole('button', { name: 'Off route, The high-water route', exact: true }).click()
  await expect(active).toHaveAttribute('data-id', 'high-water')
  await expect(back).toHaveText('Back to Trace the route')

  const revision = new URL(stage.url()).searchParams.get('r')
  await appendFile(join(dir, 'deck.css'), '\n/* Updated field guide colours. */\n')
  await expect.poll(() => new URL(stage.url()).searchParams.get('r')).not.toBe(revision)
  await expect(active).toHaveAttribute('data-id', 'high-water')
  await back.click()

  await expect(active).toHaveAttribute('data-id', 'landmarks')
  await expect(active).toHaveAttribute('data-step', '1')
  await expect(back).toHaveCount(0)
})

test('keeps an unkeyed image selected through linking and subsequent inspector edits', async ({ editor }) => {
  const { page, disk, app } = editor
  const html = '<section class="slide" data-id="welcome"><img src="assets/inlet.svg" alt="Reeds by the landing"></section>'
  await page.evaluate(html => window.slidewright.apply({ type: 'replaceSlide', id: 'welcome', html }, 'Prepare field guide'), html)
  const frame = page.frameLocator('iframe[title="Slide preview"]')
  await frame.getByRole('img', { name: 'Reeds by the landing' }).click()
  await page.getByLabel('Link to slide…').selectOption('inlet')
  const alt = page.getByRole('textbox', { name: 'Alt text' })
  await expect(frame.locator('[data-active] a[href="#inlet"] img')).toHaveAttribute('data-k', /.+/)
  await expect(alt).toHaveValue('Reeds by the landing')

  await alt.fill('The landing in winter')
  await alt.press('Enter')

  const linked = frame.locator('[data-active] a[href="#inlet"]')
  await expect(linked.locator('img')).toHaveAttribute('alt', 'The landing in winter')
  await expect(linked).not.toHaveAttribute('aria-label')
  await clickMenu(app, 'undo')
  await expect(linked.locator('img')).toHaveAttribute('alt', 'Reeds by the landing')
  await clickMenu(app, 'undo')
  await expect.poll(disk).toContain(html)
})

test('suspends native Duplicate while entering a route title and restores it on dismissal', async ({ editor }) => {
  const { page, app, disk, before } = editor
  await expect.poll(() => menuEnabled(app, 'editDuplicate')).toBe(true)
  await page.getByRole('button', { name: 'Manage routes…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Manage routes' })
  await dialog.getByLabel('Route title').fill('Morning walk')

  await expect.poll(() => menuEnabled(app, 'editDuplicate')).toBe(false)
  await dialog.getByLabel('Route title').press(mod + '+d')
  await dialog.getByRole('button', { name: 'Done' }).click()

  await expect.poll(() => menuEnabled(app, 'editDuplicate')).toBe(true)
  expect(await disk()).toBe(before)
})
