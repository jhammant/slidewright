import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { clickMenu, test, windowNamed, type Fixture } from './fixture'

const title = 'A field guide to Slidewright'
const current = (page: Page) => page.evaluate(() => window.deck.current)
const kept = (dir: string) => readdir(join(dir, '.slidewright', 'recordings')).catch(() => [] as string[])

/** The box types at the top level of an MP4 file, and the handler types of its tracks. */
function mp4Outline(bytes: Buffer) {
  const boxes: string[] = []
  for (let at = 0; at + 8 <= bytes.length;) {
    const size = bytes.readUInt32BE(at)
    boxes.push(bytes.toString('latin1', at + 4, at + 8))
    if (size < 8) break
    at += size
  }
  const handlers = [...bytes.toString('latin1').matchAll(/hdlr[\s\S]{8}(vide|soun)/g)].map(m => m[1])
  return { boxes, handlers }
}

/** Save dialogs answer with `file`; message boxes take their default; End's confirmation answers End. */
async function stubDialogs(app: ElectronApplication, file: string) {
  await app.evaluate(({ dialog }, file) => {
    const asked: string[] = []
    Object.assign(globalThis, { asked })
    Object.assign(dialog, {
      showSaveDialog: async (...args: unknown[]) => {
        const options = args.find(a => a && typeof a === 'object' && 'defaultPath' in a) as { defaultPath: string }
        asked.push('save ' + options.defaultPath.split('/').pop())
        return { canceled: false, filePath: file }
      },
      showMessageBox: async (...args: unknown[]) => {
        const options = args.find(a => a && typeof a === 'object' && 'message' in a) as { message: string; defaultId?: number }
        asked.push(options.message)
        return { response: options.defaultId ?? 0, checkboxChecked: false }
      },
      showMessageBoxSync: () => 1
    })
  }, file)
}
const asked = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)

/** The share of the recording's lower right (where the first slide's map is drawn) that is not the paper colour. */
const lowerRightInk = (stage: Page) => stage.evaluate(() => {
  const canvas = document.querySelector('canvas[layoutsubtree]') as HTMLCanvasElement
  const context = canvas.getContext('2d')!
  const [r, g, b] = context.getImageData(4, 4, 1, 1).data
  const x = Math.round(canvas.width * .7), y = Math.round(canvas.height * .6)
  const pixels = context.getImageData(x, y, Math.round(canvas.width * .25), Math.round(canvas.height * .3)).data
  let ink = 0, all = 0
  for (let i = 0; i < pixels.length; i += 4 * 31, all++) {
    if (Math.abs(pixels[i]! - r!) + Math.abs(pixels[i + 1]! - g!) + Math.abs(pixels[i + 2]! - b!) > 40) ink++
  }
  return ink / all
})

/** Insert > Camera on the first slide, then Present > Record Talk… with the fake devices. */
async function startRecording({ page, app, disk }: Fixture) {
  await page.locator('[data-slide-id="welcome"]').click()
  await clickMenu(app, 'insertCamera')
  await expect.poll(disk).toContain('<div data-camera data-k="camera" style="position: absolute;')
  await clickMenu(app, 'recordTalk')
  const sheet = page.getByRole('dialog', { name: 'Record Talk' })
  await expect(sheet.getByText('This deck has a camera element.')).toBeVisible()
  await expect(sheet.getByRole('radio', { name: '1080p (1920 × 1080)' })).toBeChecked()
  await sheet.getByRole('button', { name: 'Start Recording' }).click()
  await expect(sheet).toBeHidden({ timeout: 15000 })
  const stage = await windowNamed(app, title + ' - Slides')
  const presenter = await windowNamed(app, title + ' - Presenter')
  await expect(presenter.getByRole('status').filter({ hasText: /^Recording \d:\d\d$/ })).toBeVisible({ timeout: 15000 })
  return { stage, presenter }
}

test.describe('record talk', () => {
  test.use({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })

  test('inserts a camera element, changes its shape, previews the live camera on the canvas and lists cameras in Settings', async ({ editor }) => {
    const { page, app, disk } = editor
    await page.locator('[data-slide-id="welcome"]').click()
    await clickMenu(app, 'insertCamera')
    const panel = page.getByRole('region', { name: 'Camera' })
    const canvas = page.frameLocator('iframe[title="Slide preview"]')

    await panel.getByLabel('Camera shape').selectOption('circle')
    await expect.poll(disk).toMatch(/<div data-camera data-k="camera" style="[^"]*" data-camera-shape="circle"><\/div>/)
    await panel.getByLabel('Mirror').click()
    await expect.poll(disk).toContain('data-camera-shape="circle" data-camera-mirror="off"></div>')
    await expect(canvas.locator('[data-camera]')).toHaveCSS('border-radius', '50%')
    await expect(canvas.locator('[data-camera] > video')).toHaveCount(0)
    await panel.getByLabel('Show camera').check()
    await expect(canvas.locator('[data-camera] > video[data-camera-feed]')).toHaveCount(1)
    await panel.getByLabel('Show camera').uncheck()
    await expect(canvas.locator('[data-camera] > video')).toHaveCount(0)

    await clickMenu(app, 'settings')
    await expect.poll(() => app.windows().some(w => w.url().includes('#settings'))).toBe(true)
    const settings = app.windows().find(w => w.url().includes('#settings'))!
    await expect(settings.getByRole('combobox', { name: 'Camera' }).locator('option')).toContainText(['System default', 'fake_device_0'])
  })

  test('records the slide area with the camera and microphone, through pause and two slides, to an MP4', async ({ editor }) => {
    const { app, dir } = editor
    const file = join(dir, '..', 'walk - talk.mp4')
    await stubDialogs(app, file)
    const { stage, presenter } = await startRecording(editor)

    await expect(stage.locator('canvas[layoutsubtree] main.deck')).toHaveCount(1)
    await expect(stage.locator('[data-camera] > video[data-camera-feed]')).toHaveCount(1)
    await presenter.waitForTimeout(1200)
    await presenter.getByRole('group', { name: 'Recording' }).getByRole('button', { name: 'Pause' }).click()
    await expect(presenter.getByRole('status').filter({ hasText: /^Recording paused/ })).toBeVisible()
    await presenter.getByRole('group', { name: 'Recording' }).getByRole('button', { name: 'Resume' }).click()
    await presenter.getByRole('button', { name: 'Next', exact: true }).click()
    await expect.poll(() => current(stage)).toMatchObject({ id: 'inlet' })
    await presenter.waitForTimeout(800)
    await presenter.getByRole('button', { name: 'Next', exact: true }).click()
    await expect.poll(() => current(stage)).toMatchObject({ id: 'folder' })
    await presenter.waitForTimeout(800)
    // The canvas shows the slide, not an empty frame.
    const lit = await stage.evaluate(() => {
      const canvas = document.querySelector('canvas[layoutsubtree]') as HTMLCanvasElement
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
      let bright = 0
      for (let i = 0; i < pixels.length; i += 4 * 97) if (pixels[i]! + pixels[i + 1]! + pixels[i + 2]! > 60) bright++
      return bright
    })
    expect(lit).toBeGreaterThan(100)
    await presenter.getByRole('group', { name: 'Recording' }).getByRole('button', { name: 'Stop' }).click()

    await expect.poll(() => stat(file).then(s => s.size, () => 0), { timeout: 15000 }).toBeGreaterThan(20_000)
    const { boxes, handlers } = mp4Outline(await readFile(file))
    expect(boxes.slice(0, 3)).toEqual(['ftyp', 'moov', 'moof'])
    expect(handlers).toEqual(expect.arrayContaining(['vide', 'soun']))
    await expect.poll(() => asked(app)).toEqual(['save ' + title + ' - talk.mp4', 'Your talk is saved'])
    expect(await kept(dir)).toEqual([])
    await expect(presenter.getByRole('group', { name: 'Recording' })).toHaveCount(0)
    await expect(stage.locator('canvas[layoutsubtree]')).toHaveCount(1)
  })

  test('records a deck that flies: the picture follows the camera from slide to slide', async ({ editor }) => {
    const { page, app, dir } = editor
    const file = join(dir, '..', 'flight.mp4')
    await stubDialogs(app, file)
    await page.locator('[data-slide-id="welcome"]').click()
    await page.getByRole('combobox', { name: 'Move between slides' }).selectOption('fly')
    await expect.poll(() => readFile(join(dir, 'deck.json'), 'utf8')).toMatch(/"travel": ?"fly"/)
    await clickMenu(app, 'recordTalk')
    await page.getByRole('dialog', { name: 'Record Talk' }).getByRole('button', { name: 'Start Recording' }).click()
    const stage = await windowNamed(app, title + ' - Slides')
    const presenter = await windowNamed(app, title + ' - Presenter')
    await expect(presenter.getByRole('status').filter({ hasText: /^Recording \d:\d\d$/ })).toBeVisible({ timeout: 15000 })
    await expect(stage.locator('html')).toHaveAttribute('data-plane', '')
    await expect.poll(() => lowerRightInk(stage)).toBeGreaterThan(.5)

    await presenter.getByRole('button', { name: 'Next', exact: true }).click()
    await expect.poll(() => current(stage)).toMatchObject({ id: 'inlet' })
    // A press during the Morph into the second slide only finishes it, so let it play out.
    await expect.poll(() => stage.evaluate(() => document.querySelector('main.deck')!.getAnimations({ subtree: true }).length)).toBe(0)
    await presenter.getByRole('button', { name: 'Next', exact: true }).click()
    await expect.poll(() => current(stage)).toMatchObject({ id: 'folder' })

    // The third slide's lower right is empty paper once the camera has landed on it.
    await expect.poll(() => lowerRightInk(stage)).toBeLessThan(.05)
    await presenter.getByRole('group', { name: 'Recording' }).getByRole('button', { name: 'Stop' }).click()
    await expect.poll(() => stat(file).then(s => s.size, () => 0), { timeout: 15000 }).toBeGreaterThan(20_000)
  })

  test('with fly, the live camera shows only on the slide the view rests on, not on neighbours seen on the map', async ({ editor }) => {
    const { page, app, disk } = editor
    await page.locator('[data-slide-id="welcome"]').click()
    await page.getByRole('combobox', { name: 'Move between slides' }).selectOption('fly')
    await page.locator('[data-slide-id="folder"]').click()
    await clickMenu(app, 'insertCamera')
    await expect.poll(disk).toContain('<div data-camera data-k="camera"')
    await page.locator('[data-slide-id="inlet"]').click()
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    const stage = await windowNamed(app, title + ' - Slides')
    await expect(stage.locator('html')).toHaveAttribute('data-plane', '')
    const feed = stage.locator('[data-id="folder"] [data-camera] > video[data-camera-feed]')
    // The camera opens one slide ahead, so arriving shows it at once.
    await expect(feed).toHaveCount(1)

    await stage.keyboard.press('m')
    await expect(stage.locator('html')).toHaveAttribute('data-overview', '')

    await expect(feed).toBeHidden()
    await stage.keyboard.press('Escape')
    await stage.keyboard.press('ArrowRight')
    await expect.poll(() => current(stage)).toMatchObject({ id: 'folder' })
    await expect(feed).toBeVisible()
  })

  test('keeps what was recorded in the deck folder when the Slides window stops unexpectedly', async ({ editor }) => {
    const { app, dir } = editor
    await stubDialogs(app, join(dir, '..', 'unused.mp4'))
    await startRecording(editor)
    // Wait until a few one-second fragments have reached the file.
    await expect.poll(async () => {
      const [name] = await kept(dir)
      return name ? (await stat(join(dir, '.slidewright', 'recordings', name))).size : 0
    }, { timeout: 15000 }).toBeGreaterThan(50_000)

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.getTitle().endsWith(' - Slides'))!.webContents.forcefullyCrashRenderer()
    })

    await expect.poll(() => kept(dir)).toEqual([expect.stringMatching(/^talk-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.mp4$/)])
    const [name] = await kept(dir)
    const bytes = await readFile(join(dir, '.slidewright', 'recordings', name!))
    expect({ size: bytes.length, boxes: mp4Outline(bytes).boxes.slice(0, 3) }).toEqual({ size: expect.any(Number), boxes: ['ftyp', 'moov', 'moof'] })
    expect(await asked(app)).toEqual([])
  })
})
