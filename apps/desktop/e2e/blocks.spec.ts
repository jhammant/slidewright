import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { clickMenu, test, windowNamed, type Fixture } from './fixture'

const title = 'A field guide to Slidewright'
const heading = '>A field guide to Slidewright</h1>'
// A fictional block: count the reeds along the path. The slide keeps "0 reeds" as its still picture.
const markup = '\n  <div class="reed-tally" data-block="reed-tally" data-k="tally"><output>0</output> reeds counted</div>'
const script = `deck.block('reed-tally', (element, api) => {
  const output = element.querySelector('output')
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Count a reed'
  const show = state => { output.textContent = String(state && state.count || 0) }
  button.addEventListener('click', () => {
    const count = Number(output.textContent) + 1
    show({ count })
    api.setState({ count })
  })
  api.onState(show)
  show(api.state)
  element.append(button)
})
`
const blockTurn = { contains: 'Build an interactive block on this slide', edits: [
  { path: 'slides.html', from: heading, to: heading + markup },
  { path: 'blocks/reed-tally.js', from: '', to: script }] }

const current = (page: Page) => page.evaluate(() => window.deck.current)
const stageFrame = (page: Page) => page.frameLocator('iframe[title="Slide preview"]')

/** Insert > Interactive Block… on the welcome slide through the scripted Claude backend, then accept. */
async function insertBlock({ page, app, disk, before }: Fixture) {
  await page.locator('[data-slide-id="welcome"]').click()
  await clickMenu(app, 'insertBlock')
  const ask = page.getByRole('dialog', { name: 'Ask Claude' })
  await ask.getByLabel('Message Claude').fill('A counter for the reeds along the path')
  await ask.getByRole('button', { name: 'Send', exact: true }).click()
  const accept = page.getByRole('region', { name: 'Proposed changes' }).getByRole('button', { name: 'Accept selected' })
  await expect(accept).toBeEnabled({ timeout: 30000 })
  expect(await disk()).toBe(before)
  await accept.click()
  await expect.poll(disk).toBe(before.replace(heading, heading + markup))
}

/** Answer the app's "Allow?" prompts in order, and record each question. */
async function answerPrompts(app: ElectronApplication, answers: number[]) {
  await app.evaluate(({ dialog }, answers) => {
    const asked: string[] = []
    Object.assign(globalThis, { asked })
    Object.assign(dialog, { showMessageBox: async (...args: unknown[]) => {
      const options = args.find(a => a && typeof a === 'object' && 'message' in a) as { message: string }
      asked.push(options.message)
      return { response: answers.shift() ?? 1, checkboxChecked: false }
    } })
  }, answers)
}
const asked = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)

test.describe('interactive blocks', () => {
  test.use({ script: JSON.stringify({ turns: [blockTurn] }) })

  test('inserts a block with Claude, accepts it as one undo and restores the original bytes', async ({ editor }) => {
    const { app, dir, disk, before } = editor
    await insertBlock(editor)
    expect(await readFile(join(dir, 'blocks/reed-tally.js'), 'utf8')).toBe(script)

    await clickMenu(app, 'undo')

    await expect.poll(disk).toBe(before)
    await expect(stat(join(dir, 'blocks/reed-tally.js'))).rejects.toThrow('ENOENT')
  })

  test('Try it operates the block on the canvas without editing the slide', async ({ editor }) => {
    const { page, disk } = editor
    await insertBlock(editor)
    const saved = await disk()
    const block = stageFrame(page).locator('[data-block="reed-tally"]')
    await expect(block.locator('button')).toHaveCount(0)

    await block.locator('output').click()
    // Accepting Claude's change leaves the Claude tab showing; the block's controls are under Format.
    await page.getByRole('tab', { name: 'Format' }).click()
    const tryIt = page.getByRole('region', { name: 'Interactive block' }).getByLabel('Try it')
    await tryIt.click()
    await expect(tryIt).toBeChecked()
    await block.getByRole('button', { name: 'Count a reed' }).click()
    await block.getByRole('button', { name: 'Count a reed' }).click()

    await expect(block.locator('output')).toHaveText('2')
    expect(await disk()).toBe(saved)
    await tryIt.click()
    await expect(tryIt).not.toBeChecked()
    await expect(block.locator('button')).toHaveCount(0)
    await expect(block.locator('output')).toHaveText('0')
  })

  test('presents the block, operates it without advancing, and the Stage follows the Presenter', async ({ editor }) => {
    const { page } = editor
    await insertBlock(editor)
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    const stage = await windowNamed(editor.app, title + ' - Slides')
    const presenter = await windowNamed(editor.app, title + ' - Presenter')
    await expect.poll(() => current(stage)).toMatchObject({ id: 'welcome', step: 0 })
    const onStage = stage.locator('[data-block="reed-tally"]')

    await onStage.getByRole('button', { name: 'Count a reed' }).click()
    await onStage.getByRole('button', { name: 'Count a reed' }).press('Space')
    await onStage.getByRole('button', { name: 'Count a reed' }).press('ArrowRight')

    await expect(onStage.locator('output')).toHaveText('2')
    expect(await current(stage)).toMatchObject({ id: 'welcome', step: 0 })
    const preview = presenter.frameLocator('[title="Current slide"]').locator('[data-block="reed-tally"]')
    await expect(preview.locator('output')).toHaveText('2')

    await preview.getByRole('button', { name: 'Count a reed' }).click()

    await expect(preview.locator('output')).toHaveText('3')
    await expect(onStage.locator('output')).toHaveText('3')
    expect(await current(stage)).toMatchObject({ id: 'welcome', step: 0 })
    await stage.keyboard.press('Escape')
    await stage.locator('[data-active] h1').click()
    await expect.poll(() => current(stage)).toMatchObject({ id: 'inlet' })
  })

  test('exports the still state of the block to PDF', async ({ editor }) => {
    const { app, page, dir } = editor
    await insertBlock(editor)
    const path = join(dir, '..', 'blocks.pdf')
    await app.evaluate(({ dialog }, path) => { Object.assign(dialog, { showSaveDialog: async () => ({ canceled: false, filePath: path }) }) }, path)
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Export deck' })
    await sheet.getByLabel('Format', { exact: true }).selectOption('pdf')
    await sheet.getByRole('button', { name: 'Choose file…' }).click()

    await sheet.getByRole('button', { name: 'Export', exact: true }).click()
    const next = sheet.getByRole('button', { name: /Continue export|Reveal in Finder/ })
    await expect(next).toBeVisible({ timeout: 30000 })
    if (await next.textContent() === 'Continue export') await next.click()
    await expect(sheet.getByRole('button', { name: 'Reveal in Finder' })).toBeVisible({ timeout: 30000 })

    const pdf = await getDocument({ data: new Uint8Array(await readFile(path)) }).promise
    const text = (await (await pdf.getPage(1)).getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ')
    expect(text).toContain('reeds counted')
    expect(text).not.toContain('Count a reed')
  })
})

test.describe('web embeds', () => {
  let server: Server
  let port = 0
  const hosts: string[] = []
  test.beforeEach(async () => {
    hosts.length = 0
    server = createServer((req, res) => {
      hosts.push(req.headers.host ?? '')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Demo</title><h1>Local demo page</h1>')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })
  test.afterEach(async () => { await new Promise(resolve => server.close(resolve)) })

  async function insertEmbed({ page, app }: Fixture, url: string) {
    await clickMenu(app, 'insertEmbed')
    const sheet = page.getByRole('dialog', { name: 'Insert Web Page' })
    await sheet.getByLabel('Web page address').fill(url)
    await sheet.getByRole('button', { name: 'Insert', exact: true }).click()
    await expect(sheet).toHaveCount(0)
  }

  test('asks once for a local page, plays it, and blocks a second origin the user refused', async ({ editor }) => {
    const { page, app, dir } = editor
    const allowed = 'http://127.0.0.1:' + port
    const refused = 'http://localhost:' + port
    await answerPrompts(app, [0, 1])
    await page.locator('[data-slide-id="welcome"]').click()

    await insertEmbed(editor, allowed + '/demo')
    await insertEmbed(editor, refused + '/other')

    await expect.poll(async () => JSON.parse(await readFile(join(dir, 'deck.json'), 'utf8')).embeds).toEqual([allowed, refused])
    expect(await asked(app)).toEqual(['This deck wants to show pages from 127.0.0.1:' + port + '. Allow?',
      'This deck wants to show pages from localhost:' + port + '. Allow?'])
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    const stage = await windowNamed(app, title + ' - Slides')
    await expect(stage.frameLocator('iframe[src="' + allowed + '/demo"]').locator('h1')).toHaveText('Local demo page')
    await expect(stage.locator('iframe[src="' + refused + '/other"]')).toHaveAttribute('data-embed-state', 'placeholder')
    await expect(stage.locator('iframe[src="' + refused + '/other"]')).toHaveAttribute('srcdoc', /Not allowed here/)
    expect(await asked(app)).toHaveLength(2)
    expect(hosts.every(host => host === '127.0.0.1:' + port)).toBe(true)
    expect(hosts.length).toBeGreaterThan(0)
  })

  test('opens a placeholder in the browser only after confirming the destination', async ({ editor }) => {
    const { app, page } = editor
    const url = 'http://127.0.0.1:' + port + '/demo'
    await answerPrompts(app, [1, 0, 1])
    await app.evaluate(({ shell }) => {
      const opened: string[] = []
      Object.assign(globalThis, { opened })
      Object.assign(shell, { openExternal: async (url: string) => { opened.push(url) } })
    })
    const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)
    await page.locator('[data-slide-id="welcome"]').click()
    await insertEmbed(editor, url)
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    const stage = await windowNamed(app, title + ' - Slides')
    const link = stage.frameLocator('iframe[data-embed]').getByRole('link', { name: url })

    // Playwright does not allow for the slide's scale inside a frame, so work out where a person would click.
    const click = async () => {
      const inner = await link.evaluate(a => { const r = a.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
      const point = await stage.locator('iframe[data-embed]').evaluate((frame: HTMLElement, inner) => {
        const { x, y, width } = frame.getBoundingClientRect()
        const scale = width / frame.offsetWidth
        return { x: x + (frame.clientLeft + inner.x) * scale, y: y + (frame.clientTop + inner.y) * scale }
      }, inner)
      await stage.mouse.click(point.x, point.y)
    }

    await click()
    await expect.poll(() => asked(app)).toHaveLength(2)
    expect(await opened()).toEqual([])
    await click()

    await expect.poll(opened).toEqual([url])
    expect(hosts).toEqual([])
  })

  test('exports a web page as a placeholder with its address as a link', async ({ editor }) => {
    const { page, app, dir } = editor
    const url = 'http://127.0.0.1:' + port + '/demo'
    await answerPrompts(app, [0])
    await page.locator('[data-slide-id="welcome"]').click()
    await insertEmbed(editor, url)
    const path = join(dir, '..', 'embed.pdf')
    await app.evaluate(({ dialog }, path) => { Object.assign(dialog, { showSaveDialog: async () => ({ canceled: false, filePath: path }) }) }, path)
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: 'Export deck' })
    await sheet.getByLabel('Format', { exact: true }).selectOption('pdf')
    await sheet.getByRole('button', { name: 'Choose file…' }).click()

    await sheet.getByRole('button', { name: 'Export', exact: true }).click()
    const next = sheet.getByRole('button', { name: /Continue export|Reveal in Finder/ })
    await expect(next).toBeVisible({ timeout: 30000 })
    if (await next.textContent() === 'Continue export') await next.click()
    await expect(sheet.getByRole('button', { name: 'Reveal in Finder' })).toBeVisible({ timeout: 30000 })

    const first = await (await getDocument({ data: new Uint8Array(await readFile(path)) }).promise).getPage(1)
    const text = (await first.getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ')
    expect(text).toContain('Web page')
    expect(text).toContain(url)
    expect((await first.getAnnotations()).map(a => a.url)).toContain(url)
    expect(hosts).toEqual([])
  })
})
