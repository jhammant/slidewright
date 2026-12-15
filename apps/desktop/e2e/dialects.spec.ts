import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect, test, type ElectronApplication } from '@playwright/test'
import { clickMenu, mod } from './fixture'

async function withDeck(prepare: (dir: string, profile: string) => Promise<void>,
  run: (app: ElectronApplication, dir: string) => Promise<void>, file = '') {
  const temp = await mkdtemp(join(tmpdir(), 'slidewright-dialect-e2e-'))
  const dir = join(temp, 'deck'), profile = join(temp, 'profile')
  let app: ElectronApplication | undefined
  try {
    await mkdir(dir)
    await prepare(dir, profile)
    app = await _electron.launch({ args: [resolve('.'), '--user-data-dir=' + profile],
      env: { ...process.env, SLIDEWRIGHT_OPEN: '', ELECTRON_RENDERER_URL: '' } })
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, selected) => {
      Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [selected] }) })
    }, join(dir, file))
    await page.getByRole('button', { name: 'Open Deck…', exact: true }).click()
    await run(app, dir)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
}

test('opens Reveal, renders thumbnails and edits and reorders the original index.html', async () => {
  await withDeck(dir => cp(resolve('tests/fixtures/reveal-flat'), dir, { recursive: true }), async (app, dir) => {
    const page = await app.firstWindow()
    const disk = () => readFile(join(dir, 'index.html'), 'utf8')
    const before = await disk()
    const navigator = page.getByRole('navigation', { name: 'Slide navigator' })
    await expect(navigator.locator('[data-slide-id] img')).toHaveCount(2, { timeout: 25000 })
    const heading = page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="dawn"] h1')
    // Thumbnails and the editor capture a slide as soon as it is shown, so nothing may be mid-transition outside presenting.
    expect(await heading.evaluate(el => {
      const probe = el.ownerDocument.createElement('div')
      probe.style.transition = 'opacity 1s'
      el.closest('.reveal')!.append(probe)
      const duration = getComputedStyle(probe).transitionDuration
      probe.remove()
      return duration
    })).toBe('0s')
    await heading.dblclick()
    await heading.fill('At sunrise')
    await heading.press('Tab')
    await expect.poll(disk).toContain('>At sunrise</h1>')
    await navigator.locator('[data-slide-id="dawn"]').click()
    await clickMenu(app, 'moveDown')
    await expect.poll(async () => (await disk()).indexOf('>At sunrise<') > (await disk()).indexOf('>High tide<')).toBe(true)
    const after = await disk()
    expect(after.slice(after.indexOf('</div></div>'))).toBe(before.slice(before.indexOf('</div></div>')))
  }, 'index.html')
})

test('reload dialect restores the active slide, step and selection after a text edit', async () => {
  await withDeck(async (dir, profile) => {
    await cp(resolve('tests/fixtures/reload-plugin'), join(profile, 'dialects/example'), { recursive: true })
    await writeFile(join(dir, 'notes.txt'), 'Look up.')
    await writeFile(join(dir, 'content.html'), '<section class="slide" data-id="one"><div class="content">First</div></section>' +
      '<section class="slide" data-id="two"><div class="content"><h1>Second</h1><p data-s="2">Cloud</p></div></section>')
  }, async (app, dir) => {
    const page = await app.firstWindow()
    await page.locator('[data-slide-id="two"]').click()
    await page.getByRole('tab', { name: 'Steps' }).click()
    // The slide opens whole (step 2 of 2); one step back previews step 1.
    await page.getByRole('button', { name: 'Step back' }).click()
    await expect(page.locator('footer')).toContainText('Step 1 of 2')
    const frame = page.locator('iframe[title="Slide preview"]')
    const originalUrl = await frame.getAttribute('src')
    const heading = frame.contentFrame().locator('[data-id="two"] h1')
    await heading.dblclick()
    await heading.fill('Cloud cover')
    await heading.press(mod + '+Enter')
    await expect.poll(() => readFile(join(dir, 'content.html'), 'utf8')).toContain('>Cloud cover<')
    await expect(frame).not.toHaveAttribute('src', originalUrl!)
    await expect(frame.contentFrame().locator('[data-active]')).toHaveAttribute('data-id', 'two')
    await expect(frame.contentFrame().locator('[data-active]')).toHaveAttribute('data-step', '1')
    await expect(frame.contentFrame().locator('[data-editor-selection]')).toBeVisible()
    await expect(frame.contentFrame().locator('[data-move-grip]')).toHaveText('h1')
  })
})
