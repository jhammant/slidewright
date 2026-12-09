import { documentPage } from './document'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { DeckDoc } from '@slidewright/core'
import { importPptx } from 'slidewright/decks'
import { chartOnlyPptx } from '../../../packages/cli/test/powerpoint-fixture'
import { clickMenu, test, type Fixture } from './fixture'

async function importFile(editor: Fixture, name: string, content: string | Uint8Array) {
  const path = join(editor.dir, '..', name)
  await writeFile(path, content)
  await editor.app.evaluate(({ dialog }, file) => {
    Object.assign(dialog, {
      showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
      showSaveDialog: async () => ({ canceled: false, filePath: file + '-deck' })
    })
  }, path)
  await clickMenu(editor.app, 'importDeck')
  return documentPage(editor.app, path + '-deck')
}

test('imports a Markdown outline through File and shows its slides in the navigator', async ({ editor }) => {
  const page = await importFile(editor, 'walk.md', '# A harbour walk\nFollow the coast.\n## The landing\nA place to pause.')

  const nav = page.getByRole('navigation', { name: 'Slide navigator' })
  await expect(nav.locator('[data-slide-id]')).toHaveCount(2)
  await expect(nav).toContainText('A harbour walk')
  await expect(nav).toContainText('The landing')
})

test('shows the PowerPoint report with the source slide and the Claude action', async ({ editor }) => {
  const page = await importFile(editor, 'walk.pptx', chartOnlyPptx())

  const report = page.getByRole('dialog', { name: 'Import report' })
  await expect(report.getByRole('listitem')).toHaveText(['Slides 1, 2: Chart shown as a placeholder.'])
  await expect(report.getByRole('button', { name: 'Tidy with Claude' })).toBeEnabled()
  await report.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator('[data-slide-id]')).toHaveCount(2)
})

test('exports pictures for every visible build and includes speaker notes', async ({ editor }) => {
  const path = join(editor.dir, '..', 'walk.pptx')
  const source = DeckDoc.parse(editor.before).slides().filter(s => !s.hidden)
  const expected = source.reduce((count, s) => count + 1 + s.stepCount, 0)
  await editor.app.evaluate(({ dialog }, filePath) => {
    Object.assign(dialog, { showSaveDialog: async () => ({ canceled: false, filePath }) })
  }, path)
  await editor.page.getByRole('button', { name: 'Export', exact: true }).click()
  const sheet = editor.page.getByRole('dialog', { name: 'Export deck' })
  await sheet.getByLabel('Format', { exact: true }).selectOption({ label: 'PowerPoint (pictures)' })
  await expect(sheet.getByLabel('Include speaker notes')).toBeChecked()
  await sheet.getByLabel('Add a slide per build', { exact: false }).check()
  await sheet.getByRole('button', { name: 'Choose file…' }).click()

  await sheet.getByRole('button', { name: 'Export', exact: true }).click()
  const next = sheet.getByRole('button', { name: /Continue export|Reveal in Finder/ })
  await expect(next).toBeVisible({ timeout: 30000 })
  if (await next.textContent() === 'Continue export') await next.click()
  await expect(sheet.getByRole('button', { name: 'Reveal in Finder' })).toBeVisible({ timeout: 30000 })

  const imported = importPptx(await readFile(path))
  const slides = DeckDoc.parse(imported.slidesHtml).slides()
  expect(imported.report).toEqual([])
  expect(slides).toHaveLength(expected)
  expect(slides[0]!.notes).toBe(source[0]!.notes)
})
