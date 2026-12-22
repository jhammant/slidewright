import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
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

/** The width and height the MP4's video track is encoded at. */
function videoSize(bytes: Buffer) {
  const at = bytes.indexOf('avc1', bytes.indexOf('stsd'), 'latin1')
  return { width: bytes.readUInt16BE(at + 28), height: bytes.readUInt16BE(at + 30) }
}

/** Present > Record Talk… at the size named by its radio label, without a camera. Returns the size the sheet names. */
async function recordTalk({ page, app }: Fixture, size: RegExp = /^1080p/) {
  await clickMenu(app, 'recordTalk')
  const sheet = page.getByRole('dialog', { name: 'Record Talk' })
  await expect(sheet.getByText(/^Not recorded:/)).toHaveText('Not recorded: pages and images from other sites, sound played by the deck and the pointer.')
  const radio = sheet.getByRole('radio', { name: size })
  await radio.check()
  const [, width, height] = /\((\d+) × (\d+)\)/.exec((await radio.evaluate(el => el.closest('label')!.textContent))!)!
  await sheet.getByRole('button', { name: 'Start Recording' }).click()
  await expect(sheet).toBeHidden({ timeout: 15000 })
  const stage = await windowNamed(app, title + ' - Slides')
  const presenter = await windowNamed(app, title + ' - Presenter')
  await expect(presenter.getByRole('status').filter({ hasText: /^Recording \d:\d\d$/ })).toBeVisible({ timeout: 15000 })
  return { stage, presenter, named: { width: Number(width), height: Number(height) } }
}

async function useFly({ page, dir }: Fixture) {
  await page.locator('[data-slide-id="welcome"]').click()
  await page.getByRole('combobox', { name: 'Move between slides' }).selectOption('fly')
  await expect.poll(() => readFile(join(dir, 'deck.json'), 'utf8')).toMatch(/"travel": ?"fly"/)
}

/** Wait for the recording to reach the file, then Stop and return the saved MP4. */
async function stopAndRead({ dir }: Fixture, presenter: Page, file: string) {
  await expect.poll(async () => {
    const [name] = await kept(dir)
    return name ? (await stat(join(dir, '.slidewright', 'recordings', name))).size : 0
  }, { timeout: 15000 }).toBeGreaterThan(20_000)
  await presenter.getByRole('group', { name: 'Recording' }).getByRole('button', { name: 'Stop' }).click()
  await expect.poll(() => stat(file).then(s => s.size, () => 0), { timeout: 15000 }).toBeGreaterThan(20_000)
  return readFile(file)
}

/**
 * How many of the points (Slides window pixels) show the slide's accent, the colour ink starts in, within
 * 3 pixels in the recording's canvas. With no points given, it checks points spread along the ink on screen.
 */
const inkedInRecording = (stage: Page, points?: number[][]) => stage.evaluate(given => {
  const canvas = document.querySelector('canvas[layoutsubtree]') as HTMLCanvasElement
  const rect = canvas.getBoundingClientRect()
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  probe.fillStyle = getComputedStyle(document.querySelector('main.deck > section[data-active]')!).getPropertyValue('--accent').trim()
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
  const points = given ?? Array.from(document.querySelectorAll<SVGPathElement>('svg.deck-ink path')).flatMap(path =>
    Array.from({ length: 12 }, (_, i) => path.getPointAtLength(path.getTotalLength() * (i + .5) / 12)).map(p => [p.x, p.y]))
  const context = canvas.getContext('2d')!
  const inked = points.filter(([x, y]) => {
    const px = Math.round((x! - rect.left) * canvas.width / rect.width), py = Math.round((y! - rect.top) * canvas.height / rect.height)
    const data = context.getImageData(px - 3, py - 3, 7, 7).data
    for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i]! - r!) + Math.abs(data[i + 1]! - g!) + Math.abs(data[i + 2]! - b!) < 40) return true
    return false
  })
  return { inked: inked.length, of: points.length }
}, points)

const settled = (page: Page) => expect.poll(() => page.evaluate(() => document.querySelector('main.deck')!.getAnimations({ subtree: true }).length)).toBe(0)

/** Points a third, a half and two thirds along each straight run between the given fractions of the active slide, in window pixels. */
async function along(stage: Page, fractions: number[][]) {
  const slide = (await stage.locator('main.deck > section[data-active]').boundingBox())!
  const corners = fractions.map(([x, y]) => [slide.x + slide.width * x!, slide.y + slide.height * y!] as const)
  const points = corners.slice(1).flatMap(([x, y], i) => {
    const [x0, y0] = corners[i]!
    return [.3, .5, .7].map(t => [x0 + (x - x0) * t, y0 + (y - y0) * t])
  })
  return { corners, points }
}

/** Lengths of the green runs from each corner of the recording's canvas, across and down, one pixel in from the edges. */
const cornerRuns = (stage: Page) => stage.evaluate(() => {
  const canvas = document.querySelector('canvas[layoutsubtree]') as HTMLCanvasElement
  const { width, height } = canvas
  const data = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
  const green = (x: number, y: number) => {
    const i = 4 * (y * width + x)
    return data[i]! < 80 && data[i + 1]! > 180 && data[i + 2]! < 80
  }
  const run = (x: number, y: number, dx: number, dy: number) => {
    let n = 0
    while (n < 400 && green(x + dx * n, y + dy * n)) n++
    return n
  }
  return [[1, 1, 1, 1], [width - 2, 1, -1, 1], [1, height - 2, 1, -1], [width - 2, height - 2, -1, -1]]
    .map(([x, y, dx, dy]) => [run(x!, y!, dx!, 0), run(x!, y!, 0, dy!)])
})

/** Drag the mouse through window points with the pen on. */
async function drawStroke(stage: Page, corners: readonly (readonly [number, number])[]) {
  await stage.mouse.move(...corners[0]!)
  await stage.mouse.down()
  for (const point of corners.slice(1)) await stage.mouse.move(...point, { steps: 8 })
  await stage.mouse.up()
}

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

  for (const travel of ['cut', 'fly'] as const) {
    test(`records ink where the Slides window shows it (${travel}), on the slide and on the map`, async ({ editor }) => {
      const { app, dir } = editor
      const file = join(dir, '..', 'ink.mp4')
      await stubDialogs(app, file)
      if (travel === 'fly') await useFly(editor)
      const { stage, presenter } = await recordTalk(editor)
      if (travel === 'fly') await expect(stage.locator('html')).toHaveAttribute('data-plane', '')
      await settled(stage)
      const { corners, points } = await along(stage, [[.08, .55], [.3, .55], [.3, .75]])
      await expect.poll(async () => (await inkedInRecording(stage, points)).inked).toBe(0)

      await stage.keyboard.press('d')
      await expect(presenter.getByText('Drawing', { exact: true })).toBeVisible()
      await drawStroke(stage, corners)

      await expect.poll(() => inkedInRecording(stage, points)).toEqual({ inked: points.length, of: points.length })
      await expect(stage.locator('canvas[layoutsubtree] svg.deck-ink path')).toHaveCount(1)
      if (travel === 'fly') {
        await presenter.getByRole('button', { name: 'Next', exact: true }).click()
        await expect.poll(() => current(stage)).toMatchObject({ id: 'inlet' })
        await settled(stage)
        await expect(stage.locator('svg.deck-ink path')).toHaveCount(0)
        await presenter.getByRole('button', { name: 'Previous', exact: true }).click()
        await expect.poll(() => current(stage)).toMatchObject({ id: 'welcome' })
        await settled(stage)
        await expect.poll(() => inkedInRecording(stage, points)).toEqual({ inked: points.length, of: points.length })
      } else {
        // The pointer lands on the canvas that records, yet a stroke still belongs to the element under it.
        await stage.evaluate(() => {
          const keys: string[] = []
          Object.assign(window, { keys })
          document.addEventListener('deck:ink', event => keys.push((event as CustomEvent).detail.stroke?.key))
        })
        const heading = (await stage.locator('main.deck > section[data-active] [data-k="title"]').boundingBox())!
        await drawStroke(stage, [[heading.x + heading.width * .2, heading.y + heading.height / 2], [heading.x + heading.width * .6, heading.y + heading.height / 2]])
        await expect.poll(() => stage.evaluate(() => (window as unknown as { keys: string[] }).keys.at(-1))).toBe('title')
        await stage.keyboard.press('z')
        await expect(stage.locator('svg.deck-ink path')).toHaveCount(1)
      }

      await stage.keyboard.press('m')
      await expect(stage.locator('html')).toHaveAttribute('data-overview', '')
      await settled(stage)
      await expect(stage.locator('canvas[layoutsubtree] .deck-map')).toHaveCount(1)
      await expect.poll(() => inkedInRecording(stage)).toEqual({ inked: 12, of: 12 })
      await stopAndRead(editor, presenter, file)
    })
  }

  // Each shape at both sizes, and each size both cutting and flying.
  for (const { shape, size, label, travel } of [
    { shape: '4:3', size: { width: 1024, height: 768 }, label: '1080p (1440 × 1080)', travel: 'cut' },
    { shape: '4:3', size: { width: 1024, height: 768 }, label: '720p (960 × 720)', travel: 'fly' },
    { shape: '2:1', size: { width: 2000, height: 1000 }, label: '1080p (2160 × 1080)', travel: 'fly' },
    { shape: '2:1', size: { width: 2000, height: 1000 }, label: '720p (1440 × 720)', travel: 'cut' }
  ]) {
    test(`records a ${shape} deck at ${label}, ${travel}: the whole slide, unstretched, at the size the sheet names`, async ({ editor }) => {
      const { page, app, dir } = editor
      const file = join(dir, '..', 'shape.mp4')
      await stubDialogs(app, file)
      // A green square of 40 design pixels in each corner of the first slide.
      const square = (sides: string) => `<div class="corner" style="position:absolute;${sides};width:40px;height:40px;background:#00ff00;z-index:9"></div>`
      const corners = ['left:0;top:0', 'right:0;top:0', 'left:0;bottom:0', 'right:0;bottom:0'].map(square).join('')
      const html = await readFile(join(dir, 'slides.html'), 'utf8')
      await writeFile(join(dir, 'slides.html'), html.replace(/(<section [^>]*data-id="welcome"[^>]*>)/, '$1' + corners))
      const manifest = JSON.parse(await readFile(join(dir, 'deck.json'), 'utf8'))
      await writeFile(join(dir, 'deck.json'), JSON.stringify({ ...manifest, size, travel }, null, 2))
      await expect(page.frameLocator('iframe[title="Slide preview"]').locator('.corner')).toHaveCount(4)

      const { stage, presenter, named } = await recordTalk(editor, new RegExp('^' + label.replace(/[()]/g, '\\$&') + '$'))
      expect(named.width % 2 + named.height % 2).toBe(0)
      expect(named.width / named.height).toBeCloseTo(size.width / size.height, 2)
      expect(await stage.locator('canvas[layoutsubtree]').evaluate(c => [(c as HTMLCanvasElement).width, (c as HTMLCanvasElement).height]))
        .toEqual([named.width, named.height])
      if (travel === 'fly') await expect(stage.locator('html')).toHaveAttribute('data-plane', '')
      else await expect(stage.locator('html')).not.toHaveAttribute('data-plane')
      // Every corner square is in the picture, square, and as large as the slide's scale makes it.
      const side = 40 * named.width / size.width
      const whole = async () => (await cornerRuns(stage)).flat().every(run => Math.abs(run + 1 - side) <= 3)
      await expect.poll(whole, { timeout: 10000 }).toBe(true)

      // Full screen on a display of another shape: the slide sits in bars, and the recording is still the whole slide.
      const across = await stage.evaluate(() => innerWidth)
      await app.evaluate(({ BrowserWindow }, [width, height]) => {
        BrowserWindow.getAllWindows().find(win => win.getTitle().endsWith(' - Slides'))!.setContentSize(width!, height!)
      }, size.width > 1.5 * size.height ? [760, 600] : [1000, 480])
      await expect.poll(() => stage.evaluate(() => innerWidth)).not.toBe(across)
      await settled(stage)
      expect(await stage.locator('canvas[layoutsubtree]').evaluate(c => {
        const { width, height } = c.getBoundingClientRect()
        return Math.max(innerWidth - width, innerHeight - height)
      })).toBeGreaterThan(100)
      await expect.poll(whole, { timeout: 10000 }).toBe(true)
      // Ink drawn there is in the recording where it is on the window.
      const { corners: stroke, points } = await along(stage, [[.3, .3], [.6, .3], [.6, .45]])
      await expect.poll(async () => (await inkedInRecording(stage, points)).inked).toBe(0)
      await stage.keyboard.press('d')
      await drawStroke(stage, stroke)
      await expect.poll(() => inkedInRecording(stage, points)).toEqual({ inked: points.length, of: points.length })

      expect(videoSize(await stopAndRead(editor, presenter, file))).toEqual(named)
    })
  }
})
