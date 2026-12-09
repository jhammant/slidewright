import { expect } from '@playwright/test'
import { clickMenu, menuEnabled, mod, test } from './fixture'

const heading = { path: 'slides.html', from: '>A field guide to Slidewright</h1>', to: '>An inlet field guide</h1>' }
const caption = { path: 'slides.html', from: 'Start with the view from the landing.', to: 'Start at the landing.' }

test.describe('element review', () => {
  test.use({ script: JSON.stringify([heading]) })
  test('accepts one element change and one undo restores the original bytes', async ({ editor: { page, disk, before, app } }) => {
    await page.frameLocator('iframe').locator('[data-id="welcome"] h1').click()
    await page.keyboard.press(mod + '+k')
    await expect(page.getByLabel('Claude scope')).toHaveValue('element')
    await page.getByLabel('Message Claude').fill('Tighten this heading')
    await page.getByLabel('Message Claude').press('Enter')
    const review = page.getByRole('region', { name: 'Proposed changes' })
    await expect(review.getByRole('checkbox')).toHaveCount(1)
    for (const name of ['Before welcome', 'After welcome']) {
      await expect.poll(() => review.getByRole('img', { name }).evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    }
    expect(await disk()).toBe(before)
    await review.getByText('Source diff').click()
    await expect(review.locator('ins')).toContainText('An inlet field guide')
    await review.getByRole('button', { name: 'Accept selected' }).click()
    await expect.poll(disk).toBe(before.replace(heading.from, heading.to))
    await clickMenu(app, 'undo')
    await expect.poll(disk).toBe(before)
  })
  test('discarding a proposal preserves the live deck', async ({ editor: { page, disk, before, app } }) => {
    await page.getByRole('tab', { name: 'Claude' }).click()
    await page.getByRole('button', { name: 'Improve layout' }).click()
    await page.getByRole('region', { name: 'Proposed changes' }).getByText('Discard', { exact: true }).click()
    await expect(page.getByText('Discarded proposal.')).toBeVisible()
    expect(await disk()).toBe(before)
    await expect.poll(() => menuEnabled(app, 'undo')).toBe(false)
  })
})

test.describe('partial review', () => {
  test.use({ script: JSON.stringify([heading, caption]) })
  test('accepts only the checked slide from a two-slide proposal', async ({ editor: { page, disk, before } }) => {
    await page.getByRole('tab', { name: 'Claude' }).click()
    await page.getByLabel('Claude scope').selectOption('deck')
    await page.getByRole('button', { name: 'Tighten every slide' }).click()
    const review = page.getByRole('region', { name: 'Proposed changes' })
    await expect(review.getByRole('checkbox')).toHaveCount(2)
    await review.getByLabel('Salt Reed Inlet').uncheck()
    await review.getByRole('button', { name: 'Accept selected' }).click()
    await expect.poll(disk).toBe(before.replace(heading.from, heading.to))
  })
})
