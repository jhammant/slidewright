import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { clickMenu, test, windowNamed } from './fixture'

const title = 'A field guide to Slidewright'
const current = (page: Page) => page.evaluate(() => window.deck.current)

test('shares one ordinary Stage and keeps the protected Presenter in step through builds, edits and jumps', async ({ editor }) => {
  const { page, app, dir } = editor
  await page.locator('[data-slide-id="landmarks"]').click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(editor.app, title + ' - Slides')
  const presenter = await windowNamed(editor.app, title + ' - Presenter')
  // Query the native flag in Playwright's main-process context only.
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .filter(win => / - (Slides|Presenter)$/.test(win.getTitle())).map(win =>
      ({ title: win.getTitle(), protected: process.platform !== 'linux' && win.isContentProtected(), fullscreen: win.isFullScreen() })))
  expect(windows).toHaveLength(2)
  expect(windows).toContainEqual({ title: title + ' - Slides', protected: false, fullscreen: false })
  if (process.platform !== 'linux') expect(windows).toContainEqual({ title: title + ' - Presenter', protected: true, fullscreen: false })
  for (const [width, height] of [[1100, 700], [1440, 900]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows().find(w => w.getTitle().endsWith(' - Presenter'))!.setContentSize(size[0], size[1])
    }, [width, height] as const)
    const strip = presenter.getByRole('navigation', { name: 'Slide strip' })
    await expect(strip).toBeInViewport({ ratio: 1 })
    expect(await presenter.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true)
  }
  await expect.poll(() => current(stage)).toMatchObject({ id: 'landmarks', step: 0 })
  await expect(presenter.getByText('6 of 10', { exact: true })).toBeVisible()
  await expect(presenter.frameLocator('[title="Next click"]').locator('[data-active]')).toHaveAttribute('data-step', '1')
  await presenter.keyboard.press('ArrowRight')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'landmarks', step: 1 })
  await expect(presenter.getByText('Step 1 of 3', { exact: true })).toBeVisible()

  await stage.locator('[data-active] h2').click()
  await expect(presenter.getByText('Step 2 of 3', { exact: true })).toBeVisible()
  const path = join(dir, 'slides.html')
  await writeFile(path, (await readFile(path, 'utf8')).replace('At the gate, point out', 'New notes: point out'))
  await expect(presenter.locator('.pr-note-text')).toContainText('New notes')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'landmarks', step: 2 })
  await presenter.getByRole('button', { name: 'Blank', exact: true }).click()
  await expect(stage.locator('[data-presentation-blank]')).toBeVisible()
  await expect(stage.locator('[data-presentation-blank]')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await presenter.keyboard.press('b')
  await expect(stage.locator('[data-presentation-blank]')).toBeHidden()

  const strip = presenter.getByRole('navigation', { name: 'Slide strip' })
  await expect(strip.getByRole('button')).toHaveCount(10)
  await strip.getByRole('button', { name: 'Slide 1, ' + title, exact: true }).click()
  await expect.poll(() => current(stage)).toMatchObject({ id: 'welcome', step: 0 })
  await presenter.keyboard.press('1')
  await presenter.keyboard.press('0')
  await presenter.keyboard.press('Enter')
  await expect(presenter.getByText('End of deck', { exact: true })).toBeVisible()
  await expect.poll(() => current(stage)).toMatchObject({ id: 'field-note' })
  await presenter.getByRole('button', { name: 'End', exact: true }).click()
  await expect.poll(() => stage.isClosed() && presenter.isClosed()).toBe(true)
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
})

test('rehearses in a single private window and keeps a second start in the same session', async ({ editor }) => {
  const { page, app } = editor
  await app.evaluate(({ Menu }) => {
    const original = Menu.prototype.popup
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = original
      this.getMenuItemById('rehearse')!.click()
      options?.callback?.()
    }
  })
  await page.getByRole('button', { name: 'Playback options' }).click()
  const presenter = await windowNamed(editor.app, title + ' - Presenter')
  await expect(presenter.getByText('Rehearsal', { exact: true })).toBeVisible()
  await presenter.keyboard.press('ArrowRight')
  await expect(presenter.frameLocator('[title="Current slide"]').locator('[data-active]')).toHaveAttribute('data-id', 'inlet')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => / - (Slides|Presenter)$/.test(w.getTitle())).length)).toBe(1)
  await presenter.close()
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
})

test('Play from Start in the Present menu opens the first visible slide', async ({ editor }) => {
  await editor.page.locator('[data-slide-id="landmarks"]').click()
  await clickMenu(editor.app, 'presentStart')
  const stage = await windowNamed(editor.app, title + ' - Slides')
  await expect.poll(() => current(stage)).toMatchObject({ id: 'welcome', step: 0 })
})
