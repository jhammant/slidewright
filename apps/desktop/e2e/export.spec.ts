import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Locator } from '@playwright/test'
import { clickMenu, test, type Fixture } from './fixture'

async function destination({ app, page }: Fixture, path: string, png = false) {
  await app.evaluate(({ dialog }, path) => {
    Object.assign(dialog, {
      showSaveDialog: async () => ({ canceled: false, filePath: path }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [path] })
    })
  }, path)
  const sheet = page.getByRole('dialog', { name: 'Export deck' })
  await sheet.getByRole('button', { name: png ? 'Choose folder…' : 'Choose file…' }).click()
  return sheet
}

async function finish(sheet: Locator) {
  await sheet.getByRole('button', { name: 'Export', exact: true }).click()
  const next = sheet.getByRole('button', { name: /Continue export|Reveal in Finder/ })
  await expect(next).toBeVisible({ timeout: 30000 })
  if (await next.textContent() === 'Continue export') await next.click()
  await expect(sheet.getByRole('button', { name: 'Reveal in Finder' })).toBeVisible({ timeout: 30000 })
}

test('exports the sample as ten design-sized PDF pages and expands builds, notes and ranges', async ({ editor }) => {
  const path = join(editor.dir, '..', 'handout.pdf')
  await editor.page.getByRole('button', { name: 'Export', exact: true }).click()
  const sheet = await destination(editor, path)

  await finish(sheet)
  const pdf = (await readFile(path)).toString('latin1')
  expect(pdf.startsWith('%PDF-')).toBe(true)
  expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(10)
  expect(pdf).toMatch(/\/MediaBox\s*\[\s*0\s+0\s+1440(?:\.0+)?\s+810(?:\.0+)?\s*\]/)

  await sheet.getByLabel('Include hidden slides').check()
  await sheet.getByLabel('One page per step', { exact: false }).check()
  await sheet.getByLabel('Add a notes page', { exact: false }).check()
  // Eleven slides, six additional builds and eleven notes pages. Include the last page.
  await sheet.getByLabel('Page range', { exact: true }).fill('11-15,28')
  await finish(sheet)
  expect((await readFile(path, 'latin1')).match(/\/Type\s*\/Page\b/g)).toHaveLength(6)
})

test('exports from the File menu and presents the single HTML file at file://', async ({ editor }) => {
  const path = join(editor.dir, '..', 'portable.html')
  await clickMenu(editor.app, 'exportHtml')
  const sheet = await destination(editor, path)
  await expect(sheet.getByLabel('Format', { exact: true })).toHaveValue('html')

  await finish(sheet)
  const result = await editor.app.evaluate(async ({ BrowserWindow }, path) => {
    const player = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false } })
    try {
      await player.loadFile(path)
      return await player.webContents.executeJavaScript(`({
        protocol: location.protocol, count: window.deck.count, mode: document.documentElement.dataset.mode,
        notes: document.querySelectorAll('aside.notes').length,
        images: Array.from(document.images).every(img => img.src.startsWith('data:') && img.naturalWidth > 0)
      })`)
    } finally { player.destroy() }
  }, path)
  expect(result).toEqual({ protocol: 'file:', count: 10, mode: 'present', notes: 0, images: true })
  await sheet.getByRole('button', { name: 'Close' }).click()
  await editor.page.getByRole('button', { name: 'Export', exact: true }).click()
  await expect(editor.page.getByRole('dialog', { name: 'Export deck' }).getByLabel('Format', { exact: true })).toHaveValue('html')
})

test('exports each visible slide as a two-times design-size PNG', async ({ editor }) => {
  const path = join(editor.dir, '..', 'images')
  await mkdir(path)
  await clickMenu(editor.app, 'exportPng')
  await expect(editor.page.getByRole('dialog', { name: 'Export deck' }).getByLabel('Format', { exact: true })).toHaveValue('png')
  await editor.page.getByLabel('Image scale').selectOption('2')
  const sheet = await destination(editor, path, true)

  await finish(sheet)
  const names = (await readdir(path)).sort()
  expect(names).toHaveLength(10)
  expect(names[0]).toBe('01-welcome.png')
  expect(names[8]).toBe('09-tide-table.png')
  expect(names[9]).toBe('10-field-note.png')
  for (const name of names) {
    const image = await readFile(join(path, name))
    expect(image.subarray(1, 4).toString()).toBe('PNG')
    expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([3840, 2160])
  }
})

test('quits with the export sheet and thumbnail window open', async ({ editor: { app, page } }) => {
  await clickMenu(app, 'exportPdf')
  await expect(page.getByRole('dialog', { name: 'Export deck' })).toBeVisible()
  const running = app.process()
  await app.close()
  await expect.poll(() => running.exitCode).toBe(0)
})
