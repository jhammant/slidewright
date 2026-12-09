import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect, test as base, type Page, type ElectronApplication } from '@playwright/test'
import { DeckDoc } from '@slidewright/core'
import { copySample } from '../../../examples/copy-sample'

export interface Fixture { page: Page; app: ElectronApplication; dir: string; before: string; disk(): Promise<string> }
export const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
export const test = base.extend<{ editor: Fixture; script: string; historyInterval: string; speech: string; args: string[] }>({
  historyInterval: ['', { option: true }],
  /** A stand-in speech helper for voice review. Empty uses the built one. */
  speech: ['', { option: true }],
  script: ['[]', { option: true }],
  /** Extra Chromium switches for this test only, such as fake media devices. */
  args: [[], { option: true }],
  editor: async ({ script, historyInterval, speech, args }, use) => {
    const temp = await mkdtemp(join(tmpdir(), 'slidewright-e2e-'))
    let app: ElectronApplication | undefined
    let closed = false
    try {
      const dir = join(temp, 'deck')
      await copySample(dir)
      const disk = () => readFile(join(dir, 'slides.html'), 'utf8')
      const before = await disk()
      app = await _electron.launch({ args: [resolve('.'), '--user-data-dir=' + join(temp, 'profile'), ...args],
        env: { ...process.env, SLIDEWRIGHT_OPEN: '', ELECTRON_RENDERER_URL: '', SLIDEWRIGHT_TEST_CLAUDE: script, SLIDEWRIGHT_TEST_HISTORY_INTERVAL_MS: historyInterval,
          ...(speech && { SLIDEWRIGHT_SPEECH: speech }) }, timeout: 15000 })
      // After close() Playwright disposes the app object, so remember that it happened.
      app.on('close', () => { closed = true })
      const page = await app.firstWindow()
      // Use the real Open Deck action with only the OS folder picker supplied.
      await app.evaluate(({ dialog }, folder) => {
        Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [folder] }) })
      }, dir)
      await page.getByRole('button', { name: 'Open Deck…', exact: true }).click()
      await expect(page.locator('[data-slide-id]')).toHaveCount(DeckDoc.parse(before).slides().length)
      await use({ page, app, dir, before, disk })
    } finally {
      if (app && !closed) await app.close()
      await rm(temp, { recursive: true, force: true })
    }
  }
})

export async function menuEnabled(app: ElectronApplication, id: string) {
  return app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()?.getMenuItemById(id)?.enabled ?? false, id)
}
export async function clickMenu(app: ElectronApplication, id: string) {
  await expect.poll(() => menuEnabled(app, id)).toBe(true)
  await app.evaluate(({ Menu, BrowserWindow }, id) => {
    Menu.getApplicationMenu()!.getMenuItemById(id)!.click(undefined, BrowserWindow.getFocusedWindow(), undefined)
  }, id)
}

export async function windowNamed(app: ElectronApplication, name: string) {
  async function match() {
    for (const page of app.windows()) if (await page.title().catch(() => '') === name) return page
  }
  await expect.poll(async () => Boolean(await match())).toBe(true)
  return (await match())!
}
