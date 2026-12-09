import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { clickMenu, test } from './fixture'

const heading = '>A field guide to Slidewright</h1>'
const added = '\n  <p data-k="tide-line">Tide tables for the whole week</p>'
const stage = 'iframe[title="Slide preview"]'

test.describe('Save, Package and Add', () => {
  test.use({ script: JSON.stringify({ turns: [{ contains: 'Add what the request describes to the scoped slide',
    edits: [{ path: 'slides.html', from: heading, to: heading + added }], summary: 'Added the line under the heading.' }] }) })

  test('Add asks Claude for something new on the current slide and leaves the file alone until it is accepted', async ({ editor: { page, disk, before } }) => {
    await page.locator('[data-slide-id="welcome"]').click()
    await page.getByRole('button', { name: 'Add +', exact: true }).click()
    const ask = page.getByRole('dialog', { name: 'Ask Claude' })
    await expect(ask.getByText('Add to this slide…', { exact: true }).first()).toBeVisible()
    await ask.getByLabel('Message Claude').fill('A line saying tide tables cover the whole week')
    await ask.getByRole('button', { name: 'Send', exact: true }).click()
    const accept = page.getByRole('region', { name: 'Proposed changes' }).getByRole('button', { name: 'Accept selected' })
    await expect(accept).toBeEnabled({ timeout: 30000 })
    expect(await disk()).toBe(before)
    await accept.click()
    await expect.poll(disk).toContain('Tide tables for the whole week')
    await expect(page.frameLocator(stage).locator('[data-k="tide-line"]')).toHaveText('Tide tables for the whole week')
  })

  test('Add is also in the Insert menu', async ({ editor: { page, app } }) => {
    await page.locator('[data-slide-id="welcome"]').click()
    await clickMenu(app, 'addWithClaude')
    await expect(page.getByRole('dialog', { name: 'Ask Claude' }).getByLabel('Message Claude')).toBeFocused()
  })

  test('Save keeps a named version, and the status bar says the deck is saved', async ({ editor: { page } }) => {
    await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: /version/i })
    await expect(sheet).toBeVisible()
  })

  test('Package opens the export sheet set to one HTML file', async ({ editor: { page } }) => {
    await page.getByRole('button', { name: 'Package', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Export deck' })
    await expect(sheet.getByLabel('Format')).toHaveValue('html')
  })
})

test.describe('the Claude button during a voice review', () => {
  const helpers = mkdtempSync(join(tmpdir(), 'slidewright-toolbar-speech-'))
  const refused = join(helpers, 'refused')
  writeFileSync(refused, `#!/usr/bin/env node
const send = event => console.log(JSON.stringify(event))
if (process.argv[2] === 'check') { send({ available: true }); process.exit(0) }
send({ type: 'error', code: 'microphone-denied', message: 'Microphone access was refused.' })
process.exit(1)
`, { mode: 0o755 })
  test.use({ speech: refused })

  test('goes back to the chat, and the chat offers the way back to the review', async ({ editor: { page, app } }) => {
    await clickMenu(app, 'voiceReview')
    const voice = page.getByRole('region', { name: 'Voice review' })
    await expect(voice).toBeVisible()
    await page.getByRole('tab', { name: 'Format' }).click()
    await expect(voice).toBeHidden()

    await page.getByRole('tab', { name: 'Claude' }).click()
    await expect(page.getByLabel('Message Claude')).toBeVisible()
    await expect(voice).toBeHidden()

    await page.getByRole('button', { name: 'Back to voice review' }).click()
    await expect(voice).toBeVisible()
    // With the review showing in the Claude tab, the Claude button swaps it for the chat instead of closing the panel.
    await page.getByRole('tab', { name: 'Claude' }).click()
    await expect(page.getByLabel('Message Claude')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Back to voice review' })).toBeVisible()
  })
})
