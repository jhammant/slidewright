import { documentPage } from './document'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect } from '@playwright/test'
import { clickMenu, menuEnabled, test, type Fixture } from './fixture'

// An ASCII-only PDF with an actual xref table. The pages share a Helvetica font.
function riverPdf(count = 2) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + count + ' /Kids [' + Array.from({ length: count }, (_, i) => (5 + i * 2) + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Title (River notes) >>'
  ]
  for (let i = 0; i < count; i++) {
    const [width, height] = i ? [200, 300] as const : [400, 200] as const
    const stream = `BT /F1 20 Tf 16 ${height - 32} Td (${i ? 'Landing' : 'Headwaters'}) Tj 0 -65 Td /F1 12 Tf (${i ? 'Watch the tide.' : 'Follow the river.'}) Tj ET\n`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${6 + i * 2} 0 R >>`,
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream')
  }
  let source = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f \n']
  for (const [index, object] of objects.entries()) {
    offsets.push(String(source.length).padStart(10, '0') + ' 00000 n \n')
    source += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'
  }
  const xref = source.length
  return source + 'xref\n0 ' + offsets.length + '\n' + offsets.join('') +
    'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R /Info 4 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
}

async function importFile(editor: Fixture, content: string) {
  const file = join(dirname(editor.dir), 'river.pdf')
  const folder = file + '-deck'
  await writeFile(file, content)
  await editor.app.evaluate(({ dialog }, { file, folder }) => {
    Object.assign(dialog, {
      showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
      showSaveDialog: async () => ({ canceled: false, filePath: folder })
    })
  }, { file, folder })
  await clickMenu(editor.app, 'importDeck')
  return folder
}

test('imports searchable PDF pages with non-blank PNGs in their original proportions', async ({ editor }) => {
  const folder = await importFile(editor, riverPdf())
  const page = await documentPage(editor.app, folder)
  const report = page.getByRole('dialog', { name: 'Import report' })
  await expect(report.getByRole('button', { name: 'Rebuild all with Claude' })).toBeEnabled()
  await report.getByRole('button', { name: 'Close' }).click()

  await expect(page.locator('[data-slide-id]')).toHaveCount(2)
  const preview = page.frameLocator('iframe[title="Slide preview"]')
  for (const [i, words] of ['Follow the river.', 'Watch the tide.'].entries()) {
    const id = 'page-' + (i + 1)
    await page.locator(`[data-slide-id="${id}"]`).click()
    const slide = preview.locator(`section[data-id="${id}"]`)
    await expect(slide.locator('.pdf-words')).toContainText(words)
    await expect(slide.locator('.pdf-words')).toHaveCSS('clip-path', 'inset(50%)')
    const picture = slide.getByRole('img', { name: 'Page ' + (i + 1) + ' of River notes' })
    await expect(picture).toBeVisible()
    await expect(picture).toHaveCSS('object-fit', 'contain')
    await expect.poll(() => picture.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(i ? 1280 : 1920)
    const bytes = await readFile(join(folder, 'assets', id + '.png'))
    expect(bytes.subarray(1, 4).toString()).toBe('PNG')
    const pixels = await editor.app.evaluate(({ nativeImage }, base64) => {
      const image = nativeImage.createFromDataURL('data:image/png;base64,' + base64)
      const bitmap = image.toBitmap()
      let ink = 0, paper = 0
      for (let offset = 0; offset < bitmap.length; offset += 4) {
        if (bitmap[offset]! < 64) ink++
        if (bitmap[offset]! > 245) paper++
      }
      return { ...image.getSize(), ink, paper }
    }, bytes.toString('base64'))
    expect([pixels.width, pixels.height]).toEqual(i ? [1280, 1920] : [1920, 960])
    expect(pixels.ink).toBeGreaterThan(100)
    expect(pixels.paper).toBeGreaterThan(pixels.ink)
  }
  await clickMenu(editor.app, 'find')
  await page.getByRole('searchbox').fill('watch the tide')
  await expect(page.getByRole('search').getByRole('button', { name: /Landing/ })).toBeVisible()
})

test('a damaged PDF leaves the current deck open and the destination unpublished', async ({ editor }) => {
  const folder = await importFile(editor, '%PDF-1.7\nbroken')

  await expect(editor.page.getByRole('status').filter({ hasText: 'This PDF is damaged or unreadable.' })).toBeVisible()
  await expect(editor.page.locator('[data-slide-id="welcome"]')).toBeVisible()
  await expect(readFile(folder)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('cancelling a PDF import discards the staged pages', async ({ editor }) => {
  await importFile(editor, riverPdf(100))

  await editor.page.getByRole('dialog', { name: 'Import PDF' }).getByRole('button', { name: 'Cancel' }).click()

  await expect(editor.page.getByRole('dialog')).toHaveCount(0)
  expect((await readdir(dirname(editor.dir))).filter(name => name.includes('river.pdf-deck'))).toEqual([])
  await expect(editor.page.locator('[data-slide-id="welcome"]')).toBeVisible()
})

test.describe('PDF rebuild', () => {
  const original = '<section class="slide pdf-page" data-id="page-1" data-title="Headwaters">\n' +
    '<img src="assets/page-1.png" alt="Page 1 of River notes">\n' +
    '<div class="pdf-words"><p>Headwaters</p>\n<p>Follow the river.</p></div>\n</section>'
  const rebuilt = '<section class="slide" data-id="page-1" data-title="Headwaters"><h1>Headwaters</h1><p>Follow the river.</p></section>'
  const second = (html: string) => html.replaceAll('page-1', 'page-2').replace('Page 1', 'Page 2')
    .replaceAll('Headwaters', 'Landing').replace('Follow the river.', 'Watch the tide.')
  const edit = { path: 'slides.html', from: original, to: rebuilt }
  test.use({ script: JSON.stringify({ turns: [
    { contains: 'Scope: whole deck.', edits: [edit, { path: edit.path, from: second(original), to: second(rebuilt) }] },
    { contains: 'Rebuild each pdf-page slide in scope', edits: [edit] }
  ] }) })

  test('reviews a slide rebuild and restores the page on undo', async ({ editor }) => {
    test.setTimeout(90_000)
    const folder = await importFile(editor, riverPdf())
    const page = await documentPage(editor.app, folder)
    const source = () => readFile(join(folder, 'slides.html'), 'utf8')
    await page.getByRole('dialog', { name: 'Import report' }).getByRole('button', { name: 'Close' }).click()
    const before = await source()
    expect(before).toContain(original)
    const action = 'ask/Rebuild this slide as editable'
    await clickMenu(editor.app, action)
    const accept = page.getByRole('button', { name: 'Accept selected' })
    await expect(accept).toBeEnabled({ timeout: 60_000 })
    expect(await source()).toBe(before)

    await accept.click()

    await expect.poll(source).toBe(before.replace(original, rebuilt))
    await expect.poll(() => menuEnabled(editor.app, action)).toBe(false)
    await clickMenu(editor.app, 'undo')
    await expect.poll(source).toBe(before)
    await expect.poll(() => menuEnabled(editor.app, action)).toBe(true)
  })

  test('the report proposes a rebuild of every page for review', async ({ editor }) => {
    test.setTimeout(90_000)
    const folder = await importFile(editor, riverPdf())
    const page = await documentPage(editor.app, folder)
    const source = () => readFile(join(folder, 'slides.html'), 'utf8')
    const report = page.getByRole('dialog', { name: 'Import report' })
    await expect(report).toBeVisible()
    const before = await source()

    await report.getByRole('button', { name: 'Rebuild all with Claude' }).click()

    const review = page.getByRole('region', { name: 'Proposed changes' })
    await expect(review.getByRole('checkbox')).toHaveCount(2, { timeout: 60_000 })
    expect(await source()).toBe(before)
    await review.getByRole('button', { name: 'Accept selected' }).click()
    await expect.poll(source).toBe(before.replace(original, rebuilt).replace(second(original), second(rebuilt)))
  })
})
