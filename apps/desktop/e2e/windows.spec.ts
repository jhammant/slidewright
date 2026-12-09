import { expect, _electron, type Page } from '@playwright/test'
import { readFile, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { clickMenu, menuEnabled, test, windowNamed, type Fixture } from './fixture'
import { documentPage, focus } from './document'
import { copySample } from '../../../examples/copy-sample'

const title = 'Second field guide'
async function openFolder({ app }: Fixture, folder: string) {
  await app.evaluate(({ dialog }, folder) => {
    Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [folder] }) })
  }, folder)
  await clickMenu(app, 'open-deck')
}
async function openSecond(editor: Fixture) {
  const dir = join(dirname(editor.dir), 'second')
  await copySample(dir)
  const manifest = join(dir, 'deck.json')
  await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')), title }))
  await writeFile(join(dir, 'assets/survey.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>')
  await openFolder(editor, dir)
  const page = await documentPage(editor.app, dir)
  return { dir, page, disk: () => readFile(join(dir, 'slides.html'), 'utf8') }
}
async function edit(page: Page, text: string) {
  const heading = page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] h1')
  await heading.dblclick()
  await heading.fill(text)
  await heading.press('Tab')
}

test('File opens a second document and its protocol serves only that window’s deck', async ({ editor }) => {
  const second = await openSecond(editor)
  const original = editor.page.locator('iframe[title="Slide preview"]')
  const other = second.page.locator('iframe[title="Slide preview"]')

  await expect(editor.page.locator('.document-title')).toContainText('A field guide to Slidewright')
  await expect(second.page.locator('.document-title')).toContainText(title)
  const source = (await original.getAttribute('src'))!
  const target = (await other.getAttribute('src'))!
  expect(new URL(source).host).not.toBe(new URL(target).host)
  const win = await editor.app.browserWindow(second.page)
  const statuses = await win.evaluate(async (window, urls) => Promise.all(urls.map(async url =>
    (await window.webContents.session.fetch(new URL('/assets/survey.svg', url).href)).status)), [source, target])
  expect(statuses).toEqual([404, 200])
})

test('menu state and undo follow focus while two windows save to their own folders', async ({ editor }) => {
  const second = await openSecond(editor)
  await edit(second.page, 'Second revision')
  await expect.poll(second.disk).toContain('>Second revision</h1>')
  await focus(editor.app, editor.page)
  await expect.poll(() => menuEnabled(editor.app, 'undo')).toBe(false)
  await edit(editor.page, 'First revision')
  await expect.poll(editor.disk).toContain('>First revision</h1>')
  await clickMenu(editor.app, 'undo')
  await expect.poll(editor.disk).toBe(editor.before)
  expect(await second.disk()).toContain('>Second revision</h1>')

  await focus(editor.app, second.page)
  await expect.poll(() => menuEnabled(editor.app, 'redo')).toBe(false)
  await clickMenu(editor.app, 'undo')
  await expect.poll(second.disk).toBe(editor.before)
  await focus(editor.app, editor.page)
  await expect.poll(() => menuEnabled(editor.app, 'redo')).toBe(true)
})

test('opening an alias focuses the existing document and closing its neighbour leaves it editable', async ({ editor }) => {
  const second = await openSecond(editor)
  await edit(second.page, 'Second revision')
  await expect.poll(() => menuEnabled(editor.app, 'undo')).toBe(true)
  const alias = join(dirname(editor.dir), 'first-alias')
  await symlink(editor.dir, alias, 'dir')
  await openFolder(editor, alias)

  // The menus now act on the first document, which has nothing to undo.
  await expect.poll(() => menuEnabled(editor.app, 'undo')).toBe(false)
  expect(editor.app.windows().filter(page => page.url() === editor.page.url())).toHaveLength(2)
  const closed = second.page.waitForEvent('close')
  await (await editor.app.browserWindow(second.page)).evaluate(win => win.close())
  await closed
  await edit(editor.page, 'Still editing')
  await expect.poll(editor.disk).toContain('>Still editing</h1>')
})

test('Paste copies a slide and its asset after the source closes and preserves a conflicting asset', async ({ editor }) => {
  const second = await openSecond(editor)
  const original = await readFile(join(editor.dir, 'assets/survey.svg'))
  const existing = await readFile(join(second.dir, 'assets/survey.svg'))
  await focus(editor.app, editor.page)
  await editor.page.locator('[data-slide-id="welcome"]').click()
  await clickMenu(editor.app, 'copy')
  await focus(editor.app, second.page)
  await expect.poll(() => menuEnabled(editor.app, 'paste')).toBe(true)
  const closed = editor.page.waitForEvent('close')
  await (await editor.app.browserWindow(editor.page)).evaluate(win => win.close())
  await closed
  await second.page.locator('[data-slide-id="welcome"]').click()
  await clickMenu(editor.app, 'paste')

  await expect.poll(second.disk).toContain('src="assets/survey-2.svg"')
  await expect(second.page.locator('[data-slide-id="welcome-2"]')).toBeVisible()
  expect(await readFile(join(second.dir, 'assets/survey-2.svg'))).toEqual(original)
  expect(await readFile(join(second.dir, 'assets/survey.svg'))).toEqual(existing)
  expect(await editor.disk()).toBe(editor.before)
  await clickMenu(editor.app, 'undo')
  await expect.poll(second.disk).toBe(editor.before)
  await expect.poll(async () => readFile(join(second.dir, 'assets/survey-2.svg')).then(() => true, () => false)).toBe(false)
})

test('one deck presents while the other is edited, then hands over Stage and Presenter', async ({ editor }) => {
  const second = await openSecond(editor)
  await focus(editor.app, editor.page)
  await clickMenu(editor.app, 'presentStart')
  const stage = await windowNamed(editor.app, 'A field guide to Slidewright - Slides')
  const presenter = await windowNamed(editor.app, 'A field guide to Slidewright - Presenter')
  await focus(editor.app, second.page)
  await edit(second.page, 'Private edit')
  await expect.poll(second.disk).toContain('>Private edit</h1>')
  await expect(stage.locator('[data-active] h1')).toHaveText('A field guide to Slidewright')
  await clickMenu(editor.app, 'presentStart')
  const nextStage = await windowNamed(editor.app, title + ' - Slides')
  await expect.poll(() => stage.isClosed() && presenter.isClosed()).toBe(true)
  await expect(nextStage.locator('[data-active] h1')).toHaveText('Private edit')
})

test('quit stops at a document with a Deck Styles draft and leaves the draft intact', async ({ editor }) => {
  const second = await openSecond(editor)
  await clickMenu(editor.app, 'deckStyles')
  await second.page.getByLabel('Deck CSS').fill('.slide { color: plum }')
  await editor.app.evaluate(({ app, dialog }) => {
    Object.assign(dialog, { showMessageBox: async () => ({ response: 0 }) })
    app.quit()
  })
  await expect.poll(() => editor.page.isClosed()).toBe(true)
  await expect(second.page.getByLabel('Deck CSS')).toHaveValue('.slide { color: plum }')
  await second.page.getByRole('button', { name: 'Discard draft' }).click()
})

test('a normal relaunch restores both documents from the profile', async ({ editor }) => {
  const second = await openSecond(editor)
  await editor.app.close()
  const reopened = await _electron.launch({ args: [resolve('.'), '--user-data-dir=' + join(dirname(editor.dir), 'profile')],
    env: { ...process.env, SLIDEWRIGHT_OPEN: '', ELECTRON_RENDERER_URL: '', SLIDEWRIGHT_TEST_CLAUDE: '' } })
  try {
    await expect((await documentPage(reopened, editor.dir)).locator('.document-title')).toContainText('A field guide to Slidewright')
    await expect((await documentPage(reopened, second.dir)).locator('.document-title')).toContainText(title)
  } finally { await reopened.close() }
})

test('New Window opens a welcome screen that becomes the next document in place', async ({ editor }) => {
  const { app } = editor
  const opened = app.waitForEvent('window', { predicate: page => page.waitForURL('app://editor/index.html').then(() => true) })
  await clickMenu(app, 'newWindow')
  const welcome = await opened
  await expect(welcome.getByRole('button', { name: 'Open Deck…', exact: true })).toBeVisible()
  await expect.poll(() => menuEnabled(app, 'presentStart')).toBe(false)
  const dir = join(dirname(editor.dir), 'from-welcome')
  await copySample(dir)

  await openFolder(editor, dir)

  await expect(welcome.locator('.document-title small')).toHaveText('from-welcome')
  await expect(editor.page.locator('.document-title small')).toHaveText('deck')
  expect(app.windows().filter(page => page.url() === editor.page.url())).toHaveLength(2)
})

test('the latest element copy pastes its image into another window and undoes both together', async ({ editor }) => {
  const second = await openSecond(editor)
  const sourceAsset = await readFile(join(editor.dir, 'assets/survey.svg'))
  const targetAsset = await readFile(join(second.dir, 'assets/survey.svg'))
  await focus(editor.app, second.page)
  await clickMenu(editor.app, 'tab/slide')
  const older = second.page.getByRole('region', { name: 'Layers' }).getByRole('button', { name: 'title', exact: true })
  await older.click()
  await expect(older).toHaveAttribute('aria-pressed', 'true')
  await clickMenu(editor.app, 'copy')

  await focus(editor.app, editor.page)
  await clickMenu(editor.app, 'tab/slide')
  const map = editor.page.getByRole('region', { name: 'Layers' }).getByRole('button', { name: 'map', exact: true })
  await map.click()
  await expect(map).toHaveAttribute('aria-pressed', 'true')
  await clickMenu(editor.app, 'copy')
  await expect.poll(() => editor.app.evaluate(async ({ clipboard }) => {
    const item = (await clipboard.read()).find(item => item.types.includes('text/html'))
    return item && (await item.getType('text/html')).text()
  })).toMatch(/<img[^>]+data-k="map"/)
  const closed = editor.page.waitForEvent('close')
  await (await editor.app.browserWindow(editor.page)).evaluate(win => win.close())
  await closed
  await focus(editor.app, second.page)
  await clickMenu(editor.app, 'paste')

  await expect.poll(second.disk).toContain('src="assets/survey-2.svg"')
  await expect(second.page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] img[data-k="map-copy"]')).toHaveCount(1)
  expect(await readFile(join(second.dir, 'assets/survey-2.svg'))).toEqual(sourceAsset)
  await clickMenu(editor.app, 'undo')
  await expect.poll(second.disk).toBe(editor.before)
  await expect.poll(() => readFile(join(second.dir, 'assets/survey-2.svg')).then(() => true, () => false)).toBe(false)
  expect(await readFile(join(second.dir, 'assets/survey.svg'))).toEqual(targetAsset)
})
