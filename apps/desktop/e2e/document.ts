import { basename } from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'

export async function documentPage(app: ElectronApplication, folder: string) {
  let found: Page | undefined
  await expect.poll(async () => {
    for (const page of app.windows()) {
      if (page.url().startsWith('app://editor/') &&
          (await page.locator('.document-title small').allTextContents()).includes(basename(folder))) {
        found = page
        return true
      }
    }
    return false
  }).toBe(true)
  const window = await app.browserWindow(found!)
  await expect.poll(() => window.evaluate(win => win.isVisible())).toBe(true)
  return found!
}

/**
 * Make this the window the menus act on. macOS does not hand focus to an app that is running behind
 * another one, so when real focus is withheld the window's own focus event stands in for it.
 */
export async function focus(app: ElectronApplication, page: Page) {
  const window = await app.browserWindow(page)
  await window.evaluate(win => { win.show(); win.focus(); if (!win.isFocused()) win.emit('focus') })
}
