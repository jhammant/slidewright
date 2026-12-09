import { expect, type Locator, type Page } from '@playwright/test'
import { clickMenu, mod, test } from './fixture'

const heading = { path: 'slides.html', from: '>A field guide to Slidewright</h1>', to: '>An inlet field guide</h1>' }
const labels = ['Lead with evidence', 'Make it visual', 'Say it simply']
const [, visual] = labels as [string, string, string]

const stageWidth = (page: Page) => page.locator('iframe[title="Slide preview"]').evaluate(el => el.getBoundingClientRect().width)
const width = (part: Locator) => part.evaluate(el => el.getBoundingClientRect().width)

test.describe('before and after', () => {
  test.use({ script: JSON.stringify([heading]) })
  test('wipes between Before and After, remembers side by side, and opens large with live pages', async ({ editor: { page } }) => {
    await page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] h1').click()
    await page.keyboard.press(mod + '+k')
    await page.getByLabel('Message Claude').fill('Tighten this heading')
    await page.getByLabel('Message Claude').press('Enter')
    const review = page.getByRole('region', { name: 'Proposed changes' })
    const compare = review.locator('.compare')
    const slider = compare.getByRole('slider', { name: 'Before and after' })
    await expect(slider).toHaveAttribute('aria-valuenow', '50')
    for (const name of ['Before welcome', 'After welcome']) {
      await expect.poll(() => compare.getByRole('img', { name }).evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    }

    await slider.press('ArrowRight')
    await expect(slider).toHaveAttribute('aria-valuenow', '55')
    await slider.press('End')
    await expect(slider).toHaveAttribute('aria-valuenow', '100')
    const picture = compare.locator('.compare-picture')
    const box = (await picture.boundingBox())!
    await page.mouse.move(box.x + box.width * .25, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * .3, box.y + box.height / 2)
    await page.mouse.up()
    expect(Number(await slider.getAttribute('aria-valuenow'))).toBeGreaterThan(20)
    expect(Number(await slider.getAttribute('aria-valuenow'))).toBeLessThan(40)
    await expect(compare.getByText('Before', { exact: true })).toHaveClass(/start/)
    await expect(compare.getByText('After', { exact: true })).toHaveClass(/end/)

    await compare.getByRole('button', { name: 'Side by side' }).click()
    await expect(compare.getByRole('slider')).toHaveCount(0)
    await expect(compare.getByRole('img')).toHaveCount(2)
    expect(await page.evaluate(() => localStorage.getItem('slidewright.compare.mode'))).toBe('sideBySide')
    await compare.getByRole('button', { name: 'Wipe' }).click()
    await expect(slider).toBeVisible()

    const smallWidth = await width(picture)
    const position = (await slider.getAttribute('aria-valuenow'))!
    await compare.getByRole('button', { name: 'Open large' }).click()
    const large = page.getByRole('dialog', { name: 'Before and after: A field guide to Slidewright' })
    await expect(large.frameLocator('iframe[title="Before welcome"]').locator('[data-id="welcome"] h1')).toHaveText('A field guide to Slidewright')
    await expect(large.frameLocator('iframe[title="After welcome"]').locator('[data-id="welcome"] h1')).toHaveText('An inlet field guide')
    await expect(large.getByRole('slider', { name: 'Before and after' })).toHaveAttribute('aria-valuenow', position)
    const largeWidth = await width(large.locator('.compare-picture'))
    expect(largeWidth).toBeGreaterThan(smallWidth * 2)
    expect(largeWidth).toBeLessThanOrEqual(await stageWidth(page) + 2)
    await page.keyboard.press('Escape')
    await expect(large).toHaveCount(0)

    await picture.dblclick()
    await expect(large).toBeVisible()
    await large.getByRole('button', { name: 'Close' }).click()
    await expect(large).toHaveCount(0)
  })
})

test.describe('three options', () => {
  test.use({ script: JSON.stringify({ turns: labels.map(label => ({ contains: 'Direction: ' + label,
    edits: [{ path: 'slides.html', from: '>A field guide to Slidewright</h1>', to: '>' + label + '</h1>' }] })) }) })
  test('compares each option with the original and keeps it uncovered in the dialog', async ({ editor: { page, app } }) => {
    test.setTimeout(90_000)
    await clickMenu(app, 'ask/Show me three options')
    const dialog = page.getByRole('dialog', { name: 'Slide options' })
    await expect(dialog.locator('iframe')).toHaveCount(4)
    for (const label of labels) {
      await expect(dialog.getByRole('button', { name: 'Pick ' + label })).toBeEnabled({ timeout: 60_000 })
      const option = dialog.getByRole('article').filter({ has: page.getByRole('heading', { name: label }) }).locator('.compare')
      await expect(option.getByRole('slider', { name: 'Before and after' })).toBeVisible()
      await expect(option.getByText('Original', { exact: true })).toBeVisible()
      await expect(option.frameLocator('iframe[title="' + label + '"]').locator('[data-id="welcome"] h1')).toHaveText(label)
      await expect(option).toBeInViewport({ ratio: 1 })
    }
    const option = dialog.getByRole('article').filter({ has: page.getByRole('heading', { name: visual }) }).locator('.compare')
    await option.getByRole('button', { name: 'Open large' }).click()
    const large = page.getByRole('dialog', { name: 'Before and after: ' + visual })
    await expect(large.frameLocator('iframe[title="Original welcome"]').locator('[data-id="welcome"] h1')).toHaveText('A field guide to Slidewright')
    await expect(large.frameLocator('iframe[title="' + visual + '"]').locator('[data-id="welcome"] h1')).toHaveText(visual)
    await page.keyboard.press('Escape')
    await expect(large).toHaveCount(0)
    await expect(dialog).toBeVisible()
  })
})

test.describe('version history', () => {
  test.use({ historyInterval: '300' })
  test('wipes between a version and the deck as it is now', async ({ editor: { page, app, disk } }) => {
    await clickMenu(app, 'saveVersion')
    const save = page.getByRole('dialog', { name: 'Save a Version' })
    await save.getByLabel('Version name (optional)').fill('Before the walk')
    await save.getByRole('button', { name: 'Save', exact: true }).click()
    const title = page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] h1')
    await title.dblclick()
    await title.fill('Revised field guide')
    await title.press('Tab')
    await expect.poll(disk).toContain('>Revised field guide</h1>')

    await clickMenu(app, 'browseHistory')
    const sheet = page.getByRole('dialog', { name: 'Version History' })
    await sheet.getByRole('navigation', { name: 'Versions' }).getByRole('button', { name: /Before the walk/ }).click()
    const detail = sheet.getByRole('region', { name: 'Slides in version' })
    await detail.getByRole('button', { name: /changed/i }).click()
    const compare = detail.locator('.compare')
    await expect(compare.getByRole('slider', { name: 'Before and after' })).toBeVisible()
    await expect(compare.getByText('Now', { exact: true })).toHaveClass(/end/)
    await expect(compare.locator('.compare-label.start')).toHaveText(/\d/)
    await expect(compare.frameLocator('iframe[title^="Then"]').locator('[data-id="welcome"] h1')).toHaveText('A field guide to Slidewright')
    await expect(compare.frameLocator('iframe[title^="Now"]').locator('[data-id="welcome"] h1')).toHaveText('Revised field guide')
    await compare.getByRole('button', { name: 'Open large' }).click()
    const large = page.getByRole('dialog', { name: 'Before and after: A field guide to Slidewright' })
    await expect(large.frameLocator('iframe[title^="Now"]').locator('[data-id="welcome"] h1')).toHaveText('Revised field guide')
    await page.keyboard.press('Escape')
    await expect(large).toHaveCount(0)
    await expect(sheet).toBeVisible()
  })
})

test.describe('live thumbnails', () => {
  test('a resting pointer plays the slide and scrubs its steps; leaving puts the picture back', async ({ editor: { page } }) => {
    const tile = page.locator('[data-slide-id="landmarks"]')
    const picture = tile.locator('.thumb')
    // Opening the deck leaves the pointer resting over the navigator; start from the toolbar.
    await page.mouse.move(1, 1)
    await tile.scrollIntoViewIfNeeded()
    await expect(tile.locator('img')).toBeVisible({ timeout: 25000 })
    await expect(page.locator('iframe.live-thumb')).toHaveCount(0)
    const box = (await picture.boundingBox())!
    const at = (fraction: number) => page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2)
    await at(.1)
    const live = tile.locator('iframe.live-thumb')
    await expect(live).toHaveCount(1)
    const frame = tile.frameLocator('iframe.live-thumb')
    await expect(frame.locator('[data-id="landmarks"][data-active]')).toHaveCount(1)
    await expect(frame.locator('html')).toHaveAttribute('data-mode', 'present')
    await expect(frame.locator('html')).not.toHaveAttribute('data-preview', /.*/)
    await expect(tile.locator('.live-step')).toHaveText('Step 0 of 3')

    await at(.6)
    await expect(tile.locator('.live-step')).toHaveText('Step 2 of 3')
    await expect(frame.locator('[data-k="channel"]')).toHaveClass(/is-on/)
    await expect(frame.locator('[data-k="landing"]')).not.toHaveClass(/is-on/)
    await at(.98)
    await expect(tile.locator('.live-step')).toHaveText('Step 3 of 3')
    await expect(frame.locator('[data-k="landing"]')).toHaveClass(/is-on/)

    await tile.click({ position: { x: box.width * .5, y: box.height / 2 } })
    await expect(tile).toHaveAttribute('aria-pressed', 'true')
    await page.mouse.move(1, 1)
    await expect(page.locator('iframe.live-thumb')).toHaveCount(0)

    const welcome = page.locator('[data-slide-id="welcome"]')
    await welcome.hover()
    await expect(welcome.locator('iframe.live-thumb')).toHaveCount(1)
    await expect(welcome.locator('.live-step')).toHaveCount(0)
    await expect(page.locator('iframe.live-thumb')).toHaveCount(1)
  })

  test('Preview Steps plays the selected slide once and then shows its picture again', async ({ editor: { page, app } }) => {
    const tile = page.locator('[data-slide-id="landmarks"]')
    await tile.click()
    await page.mouse.move(1, 1)
    await clickMenu(app, 'previewSteps')
    await expect(tile.locator('.live-step')).toHaveText('Step 1 of 3', { timeout: 5000 })
    await expect(tile.locator('.live-step')).toHaveText('Step 3 of 3', { timeout: 5000 })
    await expect(tile.locator('iframe.live-thumb')).toHaveCount(0, { timeout: 5000 })
  })
})
