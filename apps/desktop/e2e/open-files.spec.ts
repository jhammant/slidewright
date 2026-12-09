import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron, expect, test, type ElectronApplication } from '@playwright/test'
import { documentPage } from './document'
import { copySample } from '../../../examples/copy-sample'

let root: string
let app: ElectronApplication | undefined
test.beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'sw-open-files-')) })
test.afterEach(async () => {
  try { await app?.close() }
  finally { app = undefined; await rm(root, { recursive: true, force: true }) }
})

async function launch(path: string, options: string[] = []) {
  app = await _electron.launch({ args: [...options, resolve('.'), '--user-data-dir=' + join(root, 'profile'), path],
    env: { ...process.env, SLIDEWRIGHT_OPEN: '', ELECTRON_RENDERER_URL: '', SLIDEWRIGHT_TEST_CLAUDE: '[]' } })
  return app
}

test('launching with slides.html opens its deck', async () => {
  const folder = join(root, 'Field notes')
  await copySample(folder)

  const page = await documentPage(await launch(join(folder, 'slides.html')), folder)

  await expect(page.locator('[data-slide-id="welcome"]')).toBeVisible()
})

test('launching with Markdown asks only for the destination and opens the imported deck', async () => {
  const source = join(root, 'River outline.md')
  const folder = join(root, 'Imported walk')
  const picker = join(root, 'picker.cjs')
  await writeFile(source, '# A river walk\nFollow the bank.\n## Landing\nStop here.')
  // Load the picker double before main so even the first cold-launch dialog is captured.
  await writeFile(picker, `const { dialog } = require('electron')
    dialog.showOpenDialog = async () => { throw new Error('Unexpected source picker') }
    dialog.showSaveDialog = async (_owner, options) => {
      require('node:fs').writeFileSync(${JSON.stringify(join(root, 'prompt'))}, options.defaultPath)
      return { canceled: false, filePath: ${JSON.stringify(folder)} }
    }`)

  const page = await documentPage(await launch(source, ['-r', picker]), folder)

  expect(basename(await readFile(join(root, 'prompt'), 'utf8'))).toBe('River outline')
  await expect(page.getByRole('navigation', { name: 'Slide navigator' })).toContainText('Landing')
  expect(await readFile(join(folder, 'slides.html'), 'utf8')).toContain('Follow the bank.')
})

test('launching with loose HTML shows the import hint on the welcome screen', async () => {
  const path = join(root, 'page.html')
  await writeFile(path, '<h1>Just a page</h1>')

  const page = await (await launch(path)).firstWindow()

  await expect(page.getByRole('status').filter({ hasText: /outside a recognized deck.*File > Import/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open Deck…', exact: true })).toBeVisible()
  await expect(page.locator('[data-slide-id]')).toHaveCount(0)
})
