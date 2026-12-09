import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { documentPage } from './document'
import { clickMenu, test } from './fixture'

// Stand-in speech helpers, written once per worker. The talking helper says whatever a test
// appends to its "say" file, as one final with word timings that end just now. The "heard" file
// is how far helpers have read, so a helper started by Resume or a microphone switch carries on
// where the last one stopped, and a stopping helper sends what it has heard, as the real one does.
const helpers = mkdtempSync(join(tmpdir(), 'slidewright-voice-e2e-'))
const sayFile = join(helpers, 'say.txt')
const heardFile = join(helpers, 'heard.txt')
writeFileSync(sayFile, '')
writeFileSync(heardFile, '0')
function helper(name: string, body: string) {
  const path = join(helpers, name)
  writeFileSync(path, `#!/usr/bin/env node
const fs = require('node:fs')
const send = event => console.log(JSON.stringify(event))
if (process.argv[2] === 'check') { send({ available: true }); process.exit(0) }
const microphones = [{ id: 'built-in', name: 'Built-in microphone' }, { id: 'desk', name: 'Desk microphone' }]
if (process.argv[2] === 'devices') { send({ devices: microphones, default: 'built-in' }); process.exit(0) }
// The microphone named by --device when it is one of these, otherwise the system default.
const device = process.argv.indexOf('--device')
const microphone = (microphones.find(m => device > 0 && m.id === process.argv[device + 1]) ?? microphones[0]).name
let drain = () => {}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  if (line === 'stop') { drain(); send({ type: 'stopped' }); process.exit(0) }
})
${body}
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  return path
}
const talking = helper('talking', `
const zero = Date.now()
send({ type: 'ready', locale: 'en-GB', device: microphone })
send({ type: 'started', at: zero })
let busyUntil = 0
const pending = new Set()
drain = () => { for (const said of pending) { clearTimeout(said.timer); said.send() } }
setInterval(() => {
  const all = fs.readFileSync(${JSON.stringify(sayFile)}, 'utf8')
  const lines = all.slice(Number(fs.readFileSync(${JSON.stringify(heardFile)}, 'utf8'))).split('\\n').filter(Boolean)
  fs.writeFileSync(${JSON.stringify(heardFile)}, String(all.length))
  for (const text of lines) {
    // Speak in real time, one sentence after another: a final arrives when its last word has been said.
    const words = text.split(' '), step = 0.2
    const start = Math.max(busyUntil, (Date.now() - zero) / 1000), end = start + words.length * step
    busyUntil = end + 0.05
    const said = { send() {
      send({ type: 'level', rms: 0.3 })
      send({ type: 'final', text, start, end, words: words.map((word, i) => ({ text: word, start: start + i * step, end: start + i * step + step * 0.8 })) })
    } }
    said.timer = setTimeout(() => { pending.delete(said); said.send() }, Math.max(0, end * 1000 - (Date.now() - zero)))
    pending.add(said)
  }
}, 50)`)
const refused = helper('refused', `send({ type: 'error', code: 'microphone-denied', message: 'Microphone access was denied.' }); process.exit(1)`)

async function say(text: string) { appendFileSync(sayFile, text + '\n') }
const slide = (page: Page, id: string) => page.frameLocator('iframe').locator('[data-id="' + id + '"]')
const voice = (page: Page) => page.getByRole('region', { name: 'Voice review' })
async function start(page: Page, app: ElectronApplication) {
  await clickMenu(app, 'voiceReview')
  await expect(voice(page).getByText('Transcribed on this Mac. Nothing is sent until you choose Make these changes.')).toBeVisible()
}

test.describe('voice review with speech', () => {
  test.use({ speech: talking })

  test('turns speech and clicks on two slides into notes and changes that one undo reverses', async ({ editor: { page, app, disk, before } }) => {
    await start(page, app)
    await expect(voice(page).getByText(/^Listening/)).toBeVisible()

    await say('this heading is too long')
    await expect(voice(page).getByLabel('Transcript')).toContainText('this heading is too long')
    await slide(page, 'welcome').locator('h1').click()
    await expect(voice(page).getByRole('button', { name: /^Pin 1: Heading “A field guide to Slidewright”/ })).toBeVisible()
    const badges = page.frameLocator('iframe').locator('[data-voice-pin]')
    await expect(badges).toHaveText(['1'])

    await page.locator('[data-slide-id="inlet"]').click()
    await say('make this picture smaller')
    await expect(voice(page).getByLabel('Transcript')).toContainText('make this picture smaller')
    await slide(page, 'inlet').locator('img[data-k="landscape"]').click({ position: { x: 24, y: 24 } })
    await expect(badges).toHaveText(['2'])

    await voice(page).getByRole('button', { name: 'Done' }).click()
    await expect(voice(page).getByRole('heading', { name: 'Slide 1 · A field guide to Slidewright (welcome)' })).toBeVisible()
    await expect(voice(page).getByRole('heading', { name: 'Slide 2 · Salt Reed Inlet (inlet)' })).toBeVisible()
    await expect(voice(page).getByLabel('Note 1 text')).toHaveValue('this heading is too long [1]')
    await expect(voice(page).getByLabel('Note 2 text')).toHaveValue('make this picture smaller [2]')
    await page.locator('[data-slide-id="welcome"]').click()
    await expect(badges).toHaveText(['1'])
    expect(await disk()).toBe(before)

    await voice(page).getByRole('button', { name: 'Make these changes' }).click()
    const review = page.getByRole('region', { name: 'Proposed changes' })
    await expect(review).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('region', { name: 'What Claude did' })).toContainText('1 of 2 notes done.')
    await review.getByRole('button', { name: 'Accept selected' }).click()
    await expect.poll(disk).toBe(before.replace('<h1 data-k="title">', '<h1 data-k="title">Revised: '))
    await expect(voice(page).getByLabel('Note 1 text')).toHaveValue('make this picture smaller [2]')
    await expect(voice(page).getByText(/^Skipped:/)).toBeVisible()

    await clickMenu(app, 'undo')
    await expect.poll(disk).toBe(before)
  })

  test('switches to another microphone while listening and keeps what was said before and after', async ({ editor: { page, app } }) => {
    await start(page, app)
    await expect(voice(page).getByText(/^Listening/)).toBeVisible()
    const microphone = voice(page).getByLabel('Microphone', { exact: true })
    await expect(microphone.locator('option:checked')).toHaveText('System default (Built-in microphone)')
    await say('the title needs a verb')
    await expect(voice(page).getByLabel('Transcript')).toContainText('the title needs a verb')

    await microphone.selectOption({ label: 'Desk microphone' })
    await expect(microphone.locator('option:checked')).toHaveText('Desk microphone')
    await expect(voice(page).getByText(/^Listening/)).toBeVisible()
    await say('and the chart is too busy')
    await expect(voice(page).getByLabel('Transcript')).toContainText('and the chart is too busy')
    await voice(page).getByRole('button', { name: 'Done' }).click()

    await expect(voice(page).getByLabel('Note 1 text')).toHaveValue(/the title needs a verb/)
    const notes = await voice(page).getByRole('textbox', { name: /^Note \d+ text$/ }).evaluateAll(fields => fields.map(f => (f as HTMLTextAreaElement).value).join(' '))
    expect(notes).toContain('and the chart is too busy')
  })

  test('a click on a link while listening pins it, does not follow it and leaves the deck untouched', async ({ editor: { page, app, disk, before } }) => {
    await start(page, app)
    await slide(page, 'welcome').locator('a[href="#field-note"]').click()

    await expect(voice(page).getByRole('button', { name: /^Pin 1: Text “Press → or click to begin\./ })).toBeVisible()
    await expect(slide(page, 'welcome')).toHaveAttribute('data-active', /.*/)
    await expect(page.locator('footer')).toContainText('Slide 1 of')
    await slide(page, 'welcome').locator('a[href="#field-note"]').click({ modifiers: ['Meta'] })
    await expect(voice(page).getByRole('button', { name: /^Pin 2: Link “Skip to the field note”/ })).toBeVisible()
    await expect(slide(page, 'welcome').locator('[contenteditable]')).toHaveCount(0)
    await voice(page).getByRole('button', { name: 'Done' }).click()
    await expect(voice(page).getByLabel('Note 1 text')).toBeVisible()
    expect(await disk()).toBe(before)

    await voice(page).getByRole('button', { name: 'Discard' }).click()
    await expect(voice(page)).toHaveCount(0)
    await expect(page.frameLocator('iframe').locator('[data-voice-pin]')).toHaveCount(0)
    await slide(page, 'welcome').locator('h1').click()
    await expect(page.frameLocator('iframe').locator('[data-editor-selection]')).toBeVisible()
  })
})

test.describe('voice review without the microphone', () => {
  test.use({ speech: refused })

  test('explains the refusal and still takes typed notes with pins', async ({ editor: { page, app } }) => {
    await start(page, app)
    await expect(voice(page).getByRole('alert')).toContainText('Slidewright is not allowed to use the microphone.')
    await expect(voice(page).getByRole('button', { name: 'Open System Settings' })).toBeVisible()
    await expect(voice(page).getByRole('button', { name: 'Pause' })).toHaveCount(0)

    await voice(page).getByLabel('Type a note').fill('shorter please')
    await voice(page).getByLabel('Type a note').press('Enter')
    await expect(voice(page).getByLabel('Transcript')).toContainText('shorter please')
    await slide(page, 'welcome').locator('h1').click()
    await expect(voice(page).getByRole('button', { name: /^Pin 1/ })).toBeVisible()
    await voice(page).getByRole('button', { name: 'Done' }).click()
    await voice(page).getByRole('button', { name: 'Copy as Markdown' }).click()

    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(
      '## Slide 1 · A field guide to Slidewright (welcome)\n\n- shorter please [1]\n' +
      '  - [1] Heading “A field guide to Slidewright” · data-k="title"\n')
  })

  test('keeps an unfinished review when the deck closes and restores it on Continue', async ({ editor: { page, app, dir } }) => {
    await start(page, app)
    await voice(page).getByLabel('Type a note').fill('use the brand colour')
    await voice(page).getByLabel('Type a note').press('Enter')
    await expect(voice(page).getByLabel('Transcript')).toContainText('use the brand colour')
    await slide(page, 'welcome').locator('h1').click()
    await expect(voice(page).getByRole('button', { name: /^Pin 1/ })).toBeVisible()

    const closed = page.waitForEvent('close', { timeout: 10_000 })
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(win => win.webContents.getURL().startsWith('app://editor/'))!.close()
    })
    await closed
    await app.evaluate(({ Menu }) => { Menu.getApplicationMenu()!.getMenuItemById('open-deck')!.click() })
    const reopened = await documentPage(app, dir)
    await reopened.getByRole('tab', { name: 'Claude' }).click()

    const draft = reopened.getByRole('complementary', { name: 'Unfinished voice review' })
    await expect(draft).toContainText('Unfinished voice review · 1 note')
    await draft.getByRole('button', { name: 'Continue' }).click()
    await expect(voice(reopened).getByLabel('Note 1 text')).toHaveValue('use the brand colour [1]')
    await expect(voice(reopened).getByRole('list', { name: 'Pins in note 1' })).toContainText('Heading “A field guide to Slidewright”')
    await expect(reopened.frameLocator('iframe').locator('[data-voice-pin="1"]')).toBeVisible()
  })
})
