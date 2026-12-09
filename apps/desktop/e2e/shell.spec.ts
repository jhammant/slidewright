import { _electron, expect } from '@playwright/test'
import { resolve, join } from 'node:path'
import { test, clickMenu } from './fixture'

test('Find jumps to the slide containing a word', async ({ editor }) => {
  const { page, app } = editor
  await clickMenu(app, 'find')
  await page.getByRole('searchbox', { name: 'Find across slides' }).fill('channel bends')
  await page.getByRole('search').getByRole('button', { name: /Trace the route/i }).first().click()
  await expect(page.frameLocator('iframe').locator('[data-active]')).toHaveAttribute('data-id', 'landmarks')
})

test('Settings opens from the application menu and switches tabs', async ({ editor }) => {
  const opened = editor.app.waitForEvent('window', page => page.waitForURL('**#settings/**').then(() => true))
  await clickMenu(editor.app, 'settings')
  const settings = await opened
  await expect(settings.getByLabel('Appearance')).toBeVisible()
  await clickMenu(editor.app, 'claudeSettings')
  await expect(settings.getByLabel('Connect using')).toBeVisible()
  await expect(settings.getByText(/Slidewright sends slide HTML/)).toBeVisible()
  await settings.getByRole('tab', { name: 'Presenting' }).click()
  await expect(settings.getByLabel('Hidden from screen sharing')).toBeVisible()
  await settings.getByRole('tab', { name: 'Plug-ins' }).click()
  await expect(settings.getByRole('tabpanel')).toContainText('No plug-ins installed')
  await settings.close()
})

test('the welcome window reopens a recent deck with its title and thumbnail', async ({ editor }) => {
  const { page, dir, app } = editor
  await expect(page.locator('[data-slide-id="welcome"] img')).toBeVisible({ timeout: 25000 })
  await app.close()
  const reopened = await _electron.launch({ args: [resolve('.'), '--user-data-dir=' + join(dir, '..', 'profile')],
    env: { ...process.env, SLIDEWRIGHT_OPEN: '', SLIDEWRIGHT_TEST_CLAUDE: '[]', ELECTRON_RENDERER_URL: '' } })
  try {
    const welcome = await reopened.firstWindow()
    for (const name of ['Blank deck', 'Describe it', 'Open Sample Deck']) {
      await expect(welcome.getByRole('button', { name, exact: true })).toBeVisible()
    }
    const recent = welcome.getByRole('button', { name: /A field guide to Slidewright/ })
    await expect(recent).toContainText(dir)
    await expect.poll(() => recent.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await recent.click()
    await expect(welcome.getByRole('navigation', { name: 'Slide navigator' })).toBeVisible()
  } finally { await reopened.close() }
})

test('Format commands preserve inline markup in a focused stage edit', async ({ editor }) => {
  const { page, app, disk, before } = editor
  const heading = page.frameLocator('iframe').locator('[data-id="welcome"] h1')
  await heading.dblclick()
  await clickMenu(app, 'italic')
  await expect(heading.locator('i,em')).toHaveText('A field guide to Slidewright')
  await heading.press('Tab')
  await expect.poll(disk).toMatch(/<(i|em)>A field guide to Slidewright<\/(i|em)>/)
  await clickMenu(app, 'undo')
  await expect.poll(disk).toBe(before)
})
