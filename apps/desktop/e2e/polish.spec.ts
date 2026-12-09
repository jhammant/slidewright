import { _electron, expect, type Locator } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { clickMenu, test } from './fixture'

const labels = ['Lead with evidence', 'Make it visual', 'Say it simply']
test.use({ script: JSON.stringify({ turns: labels.map(label => ({ contains: 'Direction: ' + label,
  edits: [{ path: 'slides.html', from: '>A field guide to Slidewright</h1>', to: '>' + label + '</h1>' }] })) }) })

// Resolve computed colors through Chromium, including light-dark() and color(srgb ...).
async function darkSurface(surface: Locator, text?: Locator) {
  await expect(surface).toBeVisible()
  const foreground = await (text ?? surface).evaluate(el => getComputedStyle(el).color)
  const reading = await surface.evaluate((el, fg) => {
    const ctx = document.createElement('canvas').getContext('2d')!
    function sample(color: string) {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data
      function linear(channel: number) {
        const value = channel / 255
        return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4
      }
      return { alpha, luminance: .2126 * linear(r!) + .7152 * linear(g!) + .0722 * linear(b!) }
    }
    const bg = sample(getComputedStyle(el).backgroundColor)
    return { ...bg, contrast: (sample(fg).luminance + .05) / (bg.luminance + .05) }
  }, foreground)
  expect(reading.alpha).toBe(255)
  expect(reading.luminance).toBeLessThan(.18)
  expect(reading.contrast).toBeGreaterThanOrEqual(4.5)
}

for (const [width, height] of [[1100, 700], [1320, 830]] as const) {
  test('all three alternatives fit at ' + width + ' × ' + height, async ({ editor: { app, page } }) => {
    test.setTimeout(90_000)
    const win = await app.browserWindow(page)
    await win.evaluate((window, size) => window.setSize(size.width, size.height), { width, height })
    await expect.poll(() => win.evaluate(window => window.getSize())).toEqual([width, height])
    await page.emulateMedia({ colorScheme: 'dark' })
    await clickMenu(app, 'ask/Show me three options')
    const dialog = page.getByRole('dialog', { name: 'Slide options' })
    await darkSurface(dialog)
    for (const label of labels) {
      const button = dialog.getByRole('button', { name: 'Pick ' + label })
      await expect(button).toBeEnabled({ timeout: 60_000 })
      // The option's picture is a before and after comparison over its live page.
      const comparison = dialog.getByRole('article').filter({ has: page.getByRole('heading', { name: label }) }).locator('.compare')
      for (const part of [button, dialog.getByRole('heading', { name: label }), comparison]) {
        await expect(part).toBeInViewport({ ratio: 1 })
        expect(await part.evaluate(el => {
          const box = el.getBoundingClientRect()
          return [[box.left + box.width / 2, box.top + 1], [box.left + box.width / 2, box.bottom - 1]].every(([x, y]) =>
            el.contains(document.elementFromPoint(x!, y!)))
        })).toBe(true)
      }
    }
    if (width === 1100) {
      await win.evaluate(window => window.setSize(700, 580))
      const lastPick = dialog.getByRole('button', { name: 'Pick Say it simply' })
      await lastPick.scrollIntoViewIfNeeded()
      await expect(lastPick).toBeInViewport({ ratio: 1 })
      expect(await dialog.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    }
  })
}

test('applies deck styles to the stage and thumbnails and records one undo and a version', async ({ editor: { app, page, dir } }) => {
  const css = () => readFile(join(dir, 'deck.css'), 'utf8')
  const original = await css()
  const tile = page.locator('[data-slide-id="welcome"] img')
  await expect(tile).toBeVisible({ timeout: 25000 })
  const thumbnail = await tile.getAttribute('src')
  await clickMenu(app, 'slideSource')
  await expect(page.getByLabel('Slide HTML')).toBeVisible()
  await clickMenu(app, 'deckStyles')
  const pane = page.getByRole('region', { name: 'Deck Styles' })
  const draft = pane.getByLabel('Deck CSS')
  await expect(page.getByLabel('Slide HTML')).toHaveCount(0)
  await expect(draft).toHaveValue(original)
  await draft.fill('.slide {')
  await pane.getByRole('button', { name: 'Apply' }).click()
  await expect(pane.getByRole('alert')).toContainText('brace')
  expect(await css()).toBe(original)

  const changed = original + '\n[data-id="welcome"] h1 { color: rgb(24, 135, 82) !important; }\n'
  await draft.fill(changed)
  await pane.getByRole('button', { name: 'Apply' }).click()

  await expect.poll(css).toBe(changed)
  await expect(page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] h1')).toHaveCSS('color', 'rgb(24, 135, 82)')
  await expect.poll(() => tile.getAttribute('src'), { timeout: 25000 }).not.toBe(thumbnail)
  await clickMenu(app, 'browseHistory')
  const history = page.getByRole('dialog', { name: 'Version History' })
  await expect(history.getByText('Edited deck styles')).toBeVisible()
  await history.getByRole('button', { name: 'Close' }).click()
  await clickMenu(app, 'undo')
  await expect.poll(css).toBe(original)
  await expect(tile).toHaveAttribute('src', thumbnail!, { timeout: 25000 })
  await clickMenu(app, 'slideSource')
  await expect(draft).toHaveCount(0)
  await expect(page.getByLabel('Slide HTML')).toBeVisible()
})

test('system dark appearance covers the editor, sheets and settings and preserves slide colors', async ({ editor: { app, page } }) => {
  const slide = page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"]')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(slide).toBeVisible()
  const authored = await slide.evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor])
  await page.emulateMedia({ colorScheme: 'dark' })
  for (const selector of ['.toolbar', '.navigator', '.inspector', '.stage', '.notes', 'footer']) await darkSurface(page.locator(selector))
  expect(await slide.evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor])).toEqual(authored)

  await clickMenu(app, 'export')
  const sheet = page.getByRole('dialog')
  await darkSurface(sheet, sheet.locator('#page-range-help'))
  await sheet.getByRole('button', { name: 'Close' }).click()
  await clickMenu(app, 'browseHistory')
  await darkSurface(sheet)
  await sheet.getByRole('button', { name: 'Close' }).click()
  await clickMenu(app, 'newDeck')
  await sheet.getByRole('button', { name: 'Describe it' }).click()
  await darkSurface(sheet, sheet.locator('.claude-data-notice'))
  await darkSurface(sheet.getByLabel('What is the talk about?'))
  await sheet.getByRole('button', { name: 'Close' }).click()
  const opened = app.waitForEvent('window', p => p.waitForURL('**#settings/**').then(() => true))
  await clickMenu(app, 'settings')
  const settings = await opened
  await settings.emulateMedia({ colorScheme: 'dark' })
  await darkSurface(settings.locator('.settings-window'))
  await darkSurface(settings.getByLabel('Appearance'))
})

test('the welcome window follows dark appearance', async ({ editor: { app, dir } }) => {
  await app.close()
  const reopened = await _electron.launch({ args: [resolve('.'), '--user-data-dir=' + join(dir, '..', 'profile')],
    env: { ...process.env, SLIDEWRIGHT_OPEN: '', SLIDEWRIGHT_TEST_CLAUDE: '[]', ELECTRON_RENDERER_URL: '' } })
  try {
    const welcome = await reopened.firstWindow()
    await welcome.emulateMedia({ colorScheme: 'dark' })
    await darkSurface(welcome.locator('.welcome-launch'), welcome.locator('.welcome-launch small'))
    await darkSurface(welcome.locator('.recent'), welcome.locator('.recent h2'))
  } finally { await reopened.close() }
})
