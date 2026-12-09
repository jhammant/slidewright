import { expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { clickMenu, mod, test, type Fixture } from './fixture'

async function editHeading({ page }: Fixture, slide: string, text: string) {
  const heading = page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="' + slide + '"] :is(h1,h2)').first()
  await heading.dblclick()
  await heading.fill(text)
  await heading.press('Tab')
}
async function browse({ app, page }: Fixture) {
  await clickMenu(app, 'browseHistory')
  return page.getByRole('dialog', { name: 'Version History' })
}

test.describe('named versions', () => {
  test.use({ historyInterval: '300' })
  test('saves, compares, restores original bytes, and undoes from the keyboard', async ({ editor }) => {
    const { app, page, before, disk, dir } = editor
    await clickMenu(app, 'saveVersion')
    const save = page.getByRole('dialog', { name: 'Save a Version' })
    await save.getByLabel('Version name (optional)').fill('Before review')
    await save.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(save).toHaveCount(0)
    await editHeading(editor, 'welcome', 'Revised field guide')
    await expect.poll(disk).toContain('>Revised field guide</h1>')
    const edited = await disk()
    await expect.poll(async () => JSON.parse(await readFile(join(dir, '.slidewright/history/index.json'), 'utf8')).length).toBe(2)

    const sheet = await browse(editor)
    const versions = sheet.getByRole('navigation', { name: 'Versions' })
    await expect(versions.getByRole('button')).toHaveCount(2)
    await versions.getByRole('button', { name: /Before review.*1 slide changed/ }).click()
    const tile = sheet.getByRole('region', { name: 'Slides in version' }).getByRole('button', { name: /changed/i })
    await expect.poll(() => tile.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth), { timeout: 25000 }).toBeGreaterThan(0)
    await tile.click()
    await expect(sheet.frameLocator('iframe[title^="Then"]').locator('[data-id="welcome"] h1')).toHaveText('A field guide to Slidewright')
    await expect(sheet.frameLocator('iframe[title^="Now"]').locator('[data-id="welcome"] h1')).toHaveText('Revised field guide')
    await sheet.getByRole('button', { name: 'Restore This Version' }).click()

    await expect.poll(disk).toBe(before)
    await expect(sheet).toHaveCount(0)
    await page.keyboard.press(mod + '+z')
    await expect.poll(disk).toBe(edited)
  })
})

test('restores only the selected slide', async ({ editor }) => {
  await editHeading(editor, 'welcome', 'Edited first heading')
  await editor.page.locator('[data-slide-id="folder"]').click()
  await editHeading(editor, 'folder', 'Edited second heading')
  await expect.poll(editor.disk).toContain('Edited second heading')

  const sheet = await browse(editor)
  await sheet.getByRole('button', { name: /Opened/ }).click()
  const region = sheet.getByRole('region', { name: 'Slides in version' })
  await region.getByRole('button', { name: /A deck fits in a folder.*changed/i }).click()
  await sheet.getByRole('button', { name: 'Restore This Slide' }).click()

  await expect.poll(editor.disk).toBe(editor.before.replace('>A field guide to Slidewright</h1>', '>Edited first heading</h1>'))
})

test.describe('Claude history', () => {
  test.use({ script: JSON.stringify([{ path: 'slides.html', from: '>My field guide</h1>', to: '>A revised guide</h1>' }]) })
  test('keeps the live edit just before accepting a proposal', async ({ editor }) => {
    await editHeading(editor, 'welcome', 'My field guide')
    await expect.poll(editor.disk).toContain('>My field guide</h1>')
    const prior = await editor.disk()
    await editor.page.locator('[data-slide-id="welcome"]').click()
    await editor.page.getByRole('tab', { name: 'Claude' }).click()
    await editor.page.getByRole('button', { name: 'Improve layout' }).click()
    await editor.page.getByRole('region', { name: 'Proposed changes' }).getByRole('button', { name: 'Accept selected' }).click()
    await expect.poll(editor.disk).toContain('>A revised guide</h1>')

    const sheet = await browse(editor)
    await sheet.getByRole('button', { name: /Before Claude's changes/ }).click()
    await sheet.getByRole('button', { name: 'Restore This Version' }).click()

    await expect.poll(editor.disk).toBe(prior)
  })
})
