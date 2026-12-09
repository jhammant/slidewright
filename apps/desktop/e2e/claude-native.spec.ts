import { documentPage, focus } from './document'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DeckDoc } from '@slidewright/core'
import { expect } from '@playwright/test'
import { clickMenu, test } from './fixture'

const from = '>A field guide to Slidewright</h1>'
const change = (title: string) => ({ path: 'slides.html', from, to: '>' + title + '</h1>' })
const directions = ['Lead with evidence', 'Make it visual', 'Say it simply']

test.describe('alternatives', () => {
  test.use({ script: JSON.stringify({ turns: directions.map(label => ({ contains: 'Direction: ' + label, edits: [change(label)] })) }) })
  test('shows the original with three alternatives and reviews the picked slide before applying it', async ({ editor: { page, app, disk, before } }) => {
    await clickMenu(app, 'ask/Show me three options')
    const options = page.getByRole('dialog', { name: 'Slide options' })
    await expect(options.locator('iframe')).toHaveCount(4)
    expect(await options.evaluate(el => el.clientWidth >= innerWidth * .8 && el.clientHeight >= innerHeight * .8)).toBe(true)
    for (const label of directions) await expect(options.frameLocator('iframe[title="' + label + '"]').locator('[data-id="welcome"] h1')).toHaveText(label)
    await options.getByRole('button', { name: 'Pick Make it visual' }).click()
    expect(await disk()).toBe(before)
    await page.getByRole('button', { name: 'Accept selected' }).click()
    await expect.poll(disk).toBe(before.replace(from, change('Make it visual').to))
    await clickMenu(app, 'undo')
    await expect.poll(disk).toBe(before)
  })
})

const rows = ['A new route', 'What changed', 'Next steps'].map(title => ({ title, point: title + ' point', layout: 'body' }))
test.describe('Describe it', () => {
  test.use({ script: JSON.stringify({ turns: [{ contains: 'Return only a JSON array of slides', summary: JSON.stringify(rows) },
    ...[rows[1], rows[0], rows[2]].map((r, i) => ({ contains: 'Edit only the placeholder slide slide-' + (i + 1) + '.',
      edits: [{ path: 'slides.html', from: r!.point + '</p>', to: r!.point + '</p><aside class="notes">Explain the route.</aside>' }] }))] }) })
  test('builds a three-slide deck from the edited outline and opens the accepted folder', async ({ editor: { page, app, dir, disk, before } }) => {
    const path = join(dirname(dir), 'New route')
    await clickMenu(app, 'newDeck')
    const wizard = page.getByRole('dialog', { name: 'New deck' })
    await expect(wizard.getByRole('button', { name: 'Blank deck' })).toBeVisible()
    await wizard.getByRole('button', { name: 'Describe it' }).click()
    await wizard.getByLabel('What is the talk about?').fill('Choose a route')
    await wizard.getByLabel('Audience').fill('Field teams')
    await wizard.getByRole('button', { name: 'Generate outline' }).click()
    await wizard.getByRole('button', { name: 'Move down' }).first().click()
    await wizard.getByLabel('Slide 1 title').fill('Lead with the change')
    await wizard.getByRole('button', { name: 'Build', exact: true }).click()
    await expect(wizard.getByRole('navigation', { name: 'Draft slide navigator' }).getByRole('button')).toHaveCount(3, { timeout: 90000 })
    expect(await wizard.evaluate(el => el.clientWidth >= innerWidth * .8 && el.clientHeight >= innerHeight * .8)).toBe(true)
    await expect(wizard.getByRole('img', { name: rows[2]!.title })).toBeVisible()
    await expect(stat(path)).rejects.toThrow('ENOENT')
    expect(await disk()).toBe(before)
    await app.evaluate(({ dialog }, folder) => { Object.assign(dialog, { showSaveDialog: async () => ({ canceled: false, filePath: folder }) }) }, path)
    await wizard.getByRole('button', { name: 'Accept and save deck…' }).click()
    await expect((await documentPage(app, path)).locator('[data-slide-id]')).toHaveCount(3)
    const saved = DeckDoc.parse(await readFile(join(path, 'slides.html'), 'utf8')).slides()
    expect(saved.map(s => s.title)).toEqual(['Lead with the change', rows[0]!.title, rows[2]!.title])
    expect(saved.every(s => s.notes)).toBe(true)
  })
})

test.describe('review', () => {
  test.use({ script: JSON.stringify({ turns: [{ contains: 'Review the deck as', summary: JSON.stringify([
    { slide: 'welcome', severity: 'medium', kind: 'title', reason: 'The opening title needs a point.' }]) },
    { contains: 'Resolve these review findings', edits: [change('Start at the inlet')] }] }) })
  test('starts a scoped proposal from a finding', async ({ editor: { page, app, disk, before } }) => {
    await clickMenu(app, 'ask/Review the deck')
    await page.locator('article').filter({ hasText: 'The opening title needs a point.' }).getByRole('button', { name: 'Fix', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Proposed changes' }).getByRole('checkbox')).toHaveCount(1)
    expect(await disk()).toBe(before)
  })
})

test.describe('translated copy', () => {
  const translated = 'Guide de terrain'
  test.use({ script: JSON.stringify({ turns: [{ contains: 'into French', edits: [change(translated)] }] }) })
  test('keeps the proposal on cancel and clears the source review once the translated deck is saved', async ({ editor }) => {
    const { app, page, dir, disk, before } = editor
    const folder = join(dirname(dir), 'guide-fr')
    await focus(app, page)
    await clickMenu(app, 'claude')
    const ask = page.getByRole('dialog', { name: 'Ask Claude' })
    await ask.getByLabel('Claude scope').selectOption('deck')
    await ask.getByRole('button', { name: 'Translate as a separate copy' }).click()
    await ask.getByLabel('Message Claude').fill('French')
    await ask.getByRole('button', { name: 'Send', exact: true }).click()
    const review = page.getByRole('region', { name: 'Proposed changes' })
    const accept = review.getByRole('button', { name: 'Accept translated copy' })
    await expect(accept).toBeEnabled({ timeout: 30000 })
    await app.evaluate(({ dialog }) => { Object.assign(dialog, { showSaveDialog: async () => ({ canceled: true }) }) })

    await accept.click()
    await expect(accept).toBeEnabled()
    await app.evaluate(({ dialog }, filePath) => { Object.assign(dialog, { showSaveDialog: async () => ({ canceled: false, filePath }) }) }, folder)
    await accept.click()

    const copy = await documentPage(app, folder)
    await expect(copy.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] h1')).toHaveText(translated)
    await focus(app, page)
    await expect(review).toHaveCount(0)
    expect(await disk()).toBe(before)
  })
})
