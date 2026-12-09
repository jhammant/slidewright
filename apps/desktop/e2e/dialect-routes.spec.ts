import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect, test } from '@playwright/test'
import { windowNamed } from './fixture'
import { sample } from '../tests/fixtures/routes-plugin/index.mjs'

test('switches route, presents, follows a link and Back, and exports a per-route PDF for a plug-in deck', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'slidewright-dialect-routes-e2e-'))
  const dir = join(temp, 'deck'), profile = join(temp, 'profile')
  await mkdir(dir)
  for (const [name, text] of Object.entries(sample)) await writeFile(join(dir, name), text)
  await cp(resolve('tests/fixtures/routes-plugin'), join(profile, 'dialects/routes'), { recursive: true })
  const app = await _electron.launch({ args: [resolve('.'), '--user-data-dir=' + profile],
    env: { ...process.env, SLIDEWRIGHT_OPEN: '', ELECTRON_RENDERER_URL: '' } })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, selected) => {
      Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [selected] }) })
    }, dir)
    await page.getByRole('button', { name: 'Open Deck…', exact: true }).click()
    const nav = page.getByRole('navigation', { name: 'Slide navigator' })
    await nav.getByLabel('Slide route').selectOption('brief')
    await expect(nav.locator('[data-slide-id="demo"]').getByText('Left out', { exact: true })).toBeVisible()

    await nav.locator('[data-slide-id="welcome"]').click()
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    const stage = await windowNamed(app, 'Lighthouse talk - Slides')
    const presenter = await windowNamed(app, 'Lighthouse talk - Presenter')
    const active = stage.locator('section[data-active]')
    await expect(presenter.getByText('1 of 4', { exact: true })).toBeVisible()
    await presenter.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(active).toHaveAttribute('data-id', 'lamp')
    await active.getByRole('link', { name: 'Lens detail' }).click()
    await expect(active).toHaveAttribute('data-id', 'lens')
    await expect(active).toHaveAttribute('data-step', '1')
    await presenter.getByRole('button', { name: 'Back to The lamp' }).click()
    await expect(active).toHaveAttribute('data-id', 'lamp')
    await active.getByRole('link', { name: 'Lens detail' }).click()
    await presenter.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(active).toHaveAttribute('data-id', 'weather')
    await presenter.getByLabel('Presentation route').selectOption('')
    await expect(presenter.getByText('4 of 5', { exact: true })).toBeVisible()
    await presenter.getByRole('button', { name: 'End', exact: true }).click()

    const path = join(temp, 'brief.pdf')
    await app.evaluate(({ dialog }, path) => { Object.assign(dialog, { showSaveDialog: async () => ({ canceled: false, filePath: path }) }) }, path)
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Export deck' })
    await sheet.getByLabel('Format', { exact: true }).selectOption('pdf')
    await sheet.getByLabel('Route', { exact: true }).selectOption('brief')
    await sheet.getByRole('button', { name: 'Choose file…' }).click()
    await sheet.getByRole('button', { name: 'Export', exact: true }).click()
    const next = sheet.getByRole('button', { name: /Continue export|Reveal in Finder/ })
    await expect(next).toBeVisible({ timeout: 30000 })
    if (await next.textContent() === 'Continue export') await next.click()
    await expect(sheet.getByRole('button', { name: 'Reveal in Finder' })).toBeVisible({ timeout: 30000 })
    expect((await readFile(path, 'latin1')).match(/\/Type\s*\/Page\b/g)).toHaveLength(4)
  } finally {
    await app.close()
    await rm(temp, { recursive: true, force: true })
  }
})
