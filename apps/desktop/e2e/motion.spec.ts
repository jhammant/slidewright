import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { clickMenu, test, windowNamed } from './fixture'

const title = 'A field guide to Slidewright'
const stageTitle = title + ' - Slides'

test('toggling Morph edits only the slide attribute and undo restores its bytes', async ({ editor }) => {
  const { page, app, before, disk } = editor
  await page.locator('[data-slide-id="inlet"]').click()
  const morph = page.getByRole('checkbox', { name: 'Morph from previous slide' })
  await expect(morph).toBeChecked()

  // The box follows the file, which changes a moment after the click, so click and then wait for it.
  await morph.click()
  await expect(morph).not.toBeChecked()
  await expect.poll(disk).toBe(before.replace(' data-morph>', '>'))
  await clickMenu(app, 'undo')

  await expect.poll(disk).toBe(before)
  await expect(morph).toBeChecked()
})

test('Stage moves the keyed map to its static layout while Presenter follows with static previews', async ({ editor }) => {
  await clickMenu(editor.app, 'presentStart')
  const stage = await windowNamed(editor.app, stageTitle)
  const presenter = await windowNamed(editor.app, title + ' - Presenter')
  await expect(stage.locator('[data-presentation-blank]')).toBeHidden()
  await stage.emulateMedia({ reducedMotion: 'reduce' })
  const still = await stage.evaluate(() => {
    window.deck.next()
    const boxes = [...document.querySelectorAll('[data-active] [data-k]')].map(el => el.getBoundingClientRect().toJSON())
    const animations = document.getAnimations().length
    window.deck.prev()
    return { boxes, animations }
  })
  expect(still.animations).toBe(0)
  await stage.emulateMedia({ reducedMotion: 'no-preference' })

  const during = await stage.evaluate(() => {
    const start = document.querySelector('[data-active] [data-k="map"]')!.getBoundingClientRect().width
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    const map = document.querySelector('[data-active] [data-k="map"]')!
    return { start, width: map.getBoundingClientRect().width, effects: map.getAnimations().length }
  })
  expect(during.effects).toBeGreaterThan(0)
  expect(during.width).toBeCloseTo(during.start, 0)
  await expect(presenter.frameLocator('[title="Current slide"]').locator('[data-active]')).toHaveAttribute('data-id', 'inlet')
  const preview = presenter.frames().find(frame => frame.url().includes('control=preview'))!
  expect(await preview.evaluate(() => document.getAnimations().length)).toBe(0)
  await expect.poll(() => stage.evaluate(() => document.getAnimations().length)).toBe(0)
  const finalBoxes = await stage.locator('[data-active] [data-k]').evaluateAll(elements =>
    elements.map(el => el.getBoundingClientRect().toJSON()))
  expect(finalBoxes).toEqual(still.boxes)
})

test('Play on a Loop remembers its interval, advances builds, wraps, and reports the Stage position', async ({ editor }) => {
  await clickMenu(editor.app, 'presentLoop')
  const prompt = editor.page.getByRole('dialog', { name: 'Play on a Loop' })
  await prompt.getByRole('spinbutton').fill('0.2')
  await prompt.getByRole('button', { name: 'Play on a Loop' }).click()
  const stage = await windowNamed(editor.app, stageTitle)
  const presenter = await windowNamed(editor.app, title + ' - Presenter')
  await stage.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(stage.locator('[data-presentation-blank]')).toBeHidden()

  // Collect transitions in the page so a slow test runner cannot miss a build or a wrap.
  const frames = await stage.evaluate(() => new Promise<string[]>(resolve => {
    const seen: string[] = []
    let last = false
    function capture() {
      const { id, step } = window.deck.current
      seen.push(id + '/' + step)
      if (id === 'field-note') last = true
      if (last && id === 'welcome') {
        document.removeEventListener('deck:slide', capture)
        document.removeEventListener('deck:step', capture)
        document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
        resolve(seen)
      }
    }
    window.deck.goto('landmarks')
    document.addEventListener('deck:slide', capture)
    document.addEventListener('deck:step', capture)
  }))
  expect(frames).toEqual(['landmarks/1', 'landmarks/2', 'landmarks/3', 'three-cues/0', 'field-copy/0',
    'tide-table/0', 'tide-table/1', 'tide-table/2', 'tide-table/3', 'field-note/0', 'welcome/0'])
  await expect(stage.getByText('Loop paused')).toBeVisible()
  await expect(presenter.frameLocator('[title="Current slide"]').locator('[data-active]')).toHaveAttribute('data-id', 'welcome')
  expect(JSON.parse(await readFile(join(editor.dir, 'deck.json'), 'utf8')).loopSeconds).toBe(.2)
})

test('Scroll View opens the Stage at the selected slide with all builds revealed', async ({ editor }) => {
  await editor.page.locator('[data-slide-id="landmarks"]').click()
  await clickMenu(editor.app, 'presentScroll')
  const stage = await windowNamed(editor.app, stageTitle)

  await expect(stage.locator('html')).toHaveAttribute('data-mode', 'scroll')
  await expect(stage.locator('[data-active]')).toHaveAttribute('data-id', 'landmarks')
  await expect(stage.locator('.slide:visible')).toHaveCount(10)
  await expect(stage.locator('[data-s]:visible')).toHaveCount(9)
})

test('single-file export reads offline at phone width and lands on the linked slide', async ({ editor }) => {
  const path = join(editor.dir, '..', 'reader.html')
  await editor.app.evaluate(({ dialog }, path) => {
    Object.assign(dialog, { showSaveDialog: async () => ({ canceled: false, filePath: path }) })
  }, path)
  await clickMenu(editor.app, 'exportHtml')
  const sheet = editor.page.getByRole('dialog', { name: 'Export deck' })
  await sheet.getByRole('button', { name: 'Choose file…' }).click()
  await sheet.getByRole('button', { name: 'Export', exact: true }).click()
  const done = sheet.getByRole('button', { name: /Continue export|Reveal in Finder/ })
  await expect(done).toBeVisible({ timeout: 30000 })
  if (await done.textContent() === 'Continue export') await done.click()
  await expect(sheet.getByRole('button', { name: 'Reveal in Finder' })).toBeVisible()

  const layout = await editor.app.evaluate(async ({ BrowserWindow }, path) => {
    const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false,
      webPreferences: { sandbox: true, nodeIntegration: false } })
    try {
      await win.loadFile(path, { query: { mode: 'scroll' }, hash: 'landmarks' })
      return await win.webContents.executeJavaScript(`(() => {
        const slides = [...document.querySelectorAll('main.deck > section.slide')]
        const boxes = slides.map(s => s.getBoundingClientRect())
        return { protocol: location.protocol, hash: location.hash, count: slides.length,
          stacked: boxes.every((r, i) => r.width > 0 && Math.abs(r.width - document.documentElement.clientWidth) < 1 &&
            (!i || r.top >= boxes[i - 1].bottom - 1)), top: slides.find(s => s.dataset.id === 'landmarks').getBoundingClientRect().top,
          mode: document.documentElement.dataset.mode, cues: document.querySelectorAll('[data-s]:not(.is-on)').length }
      })()`)
    } finally { win.destroy() }
  }, path)
  expect(layout).toMatchObject({ protocol: 'file:', hash: '#landmarks', count: 10, stacked: true, mode: 'scroll', cues: 0 })
  expect(Math.abs(layout.top)).toBeLessThan(1)
})
