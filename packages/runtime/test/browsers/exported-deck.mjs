// Presents the single-file HTML export of the sample deck in Playwright's Chromium (the control),
// WebKit and Firefox, from file:// and from http://127.0.0.1, and checks that each presenting
// feature behaves as it does in the app. Run with `pnpm --filter @slidewright/runtime test:browsers`
// (it builds the command line first). Screenshots go to a folder outside the repo: the first
// argument, or slidewright-browsers in the system temp folder.
import { chromium, firefox, webkit } from '@playwright/test'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {Record<string, {left: number, top: number, width: number, height: number}>} Boxes */

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const shots = resolve(process.argv.slice(2).find(arg => arg !== '--') ?? join(tmpdir(), 'slidewright-browsers'))
const engines = { chromium, webkit, firefox }
const timeout = 10_000
// How far (in screen pixels) a box may sit from where Chromium puts it.
const tolerance = 3

// A slide that puts the three device frames, two tilts and a camera element on screen. The laptop and the
// phone have the shapes the Format panel gives them: a 16:10 laptop screen and a 9:19.5 phone screen.
const devicesSlide = `<section class="slide" data-id="devices" data-title="Frames, tilt and a camera">
  <h2 data-k="title">Frames, tilt and a camera</h2>
  <img data-k="laptop" data-frame="laptop" src="assets/inlet.svg" alt="The inlet on a laptop."
    style="position: absolute; left: 120px; top: 300px; width: 760px; height: 510.34px; object-fit: cover">
  <img data-k="phone" data-frame="phone" src="assets/survey.svg" alt="The survey on a phone."
    style="position: absolute; left: 980px; top: 260px; width: 290px; height: 605.33px; object-fit: cover; --tilt-x: -14deg; --tilt-y: 6deg">
  <img data-k="browser" data-frame="browser" src="assets/inlet.svg" alt="The inlet in a browser window."
    style="position: absolute; left: 1360px; top: 300px; width: 440px; height: 330px; object-fit: cover; --tilt-x: 12deg">
  <div data-camera data-k="camera" data-camera-shape="circle"
    style="position: absolute; left: 1480px; top: 700px; width: 240px; height: 240px"></div>
</section>

`

/** A copy of the sample deck that flies, with the devices slide before the last one, exported. */
async function exportDeck() {
  const folder = await mkdtemp(join(tmpdir(), 'slidewright-browser-deck-'))
  const deck = join(folder, 'deck')
  await cp(join(repo, 'examples/hello-deck'), deck, { recursive: true })
  const manifest = JSON.parse(await readFile(join(deck, 'deck.json'), 'utf8'))
  await writeFile(join(deck, 'deck.json'), JSON.stringify({ ...manifest, travel: 'fly' }, null, 2))
  const slides = await readFile(join(deck, 'slides.html'), 'utf8')
  const last = slides.indexOf('<section class="slide quote dark" data-id="field-note"')
  if (last < 0) throw new Error('The sample deck no longer ends with the field-note slide.')
  await writeFile(join(deck, 'slides.html'), slides.slice(0, last) + devicesSlide + slides.slice(last))
  const file = join(folder, 'deck.html')
  await promisify(execFile)(process.execPath, [join(repo, 'packages/cli/bin/slidewright.js'), 'export', deck, '--out', file])
  return { folder, file }
}

/** @param {Page} page @param {string | ((arg: any) => unknown)} condition @param {unknown} [arg] */
function until(page, condition, arg) {
  return page.waitForFunction(condition, arg, { timeout })
}

/** No camera flight, morph, reveal or transition is still moving, and the frame after that has drawn. @param {Page} page */
async function settled(page) {
  await until(page, () => !document.getAnimations().some(animation => animation.playState === 'running' &&
    Number.isFinite(animation.effect?.getComputedTiming().endTime)))
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
}

/** @param {Page} page */
function current(page) {
  return page.evaluate(() => /** @type {any} */ (window).deck.current)
}

/** @param {Page} page @param {string} id */
async function arrive(page, id) {
  await until(page, id => /** @type {any} */ (window).deck.current.id === id, id)
  await settled(page)
}

/** @param {boolean} condition @param {string} message */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** The current slide rests in the middle of the window at the fitted size. @param {Page} page */
async function assertCentred(page) {
  const off = await page.evaluate(() => {
    const box = /** @type {Element} */ (document.querySelector('main.deck > [data-active]')).getBoundingClientRect()
    const scale = Math.min(innerWidth / 1920, innerHeight / 1080)
    return [box.left + box.width / 2 - innerWidth / 2, box.top + box.height / 2 - innerHeight / 2, box.width - 1920 * scale]
  })
  assert(off.every(n => Math.abs(n) < 2), 'the current slide is off centre or mis-sized by ' + off.map(n => n.toFixed(1)).join(', ') + ' px')
}

/** Where the first stroke sits, as fractions of the current slide's map. @param {Page} page */
function inkOnMap(page) {
  return page.evaluate(() => {
    const ink = document.querySelector('svg.deck-ink path')?.getBoundingClientRect()
    const map = document.querySelector('main.deck > [data-active] [data-k="map"]')?.getBoundingClientRect()
    return ink && map ? [(ink.x - map.x) / map.width, (ink.y - map.y) / map.height, ink.width / map.width, ink.height / map.height] : null
  })
}

/** Boxes of the framed elements and the camera, relative to the slide, in screen pixels. @param {Page} page @returns {Promise<Boxes>} */
function deviceBoxes(page) {
  return page.evaluate(() => {
    const slide = /** @type {Element} */ (document.querySelector('main.deck > [data-active]')).getBoundingClientRect()
    /** @type {Boxes} */
    const boxes = {}
    for (const el of document.querySelectorAll('main.deck > [data-active] :is([data-frame], [data-camera])')) {
      const box = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      const name = el.getAttribute('data-k') ?? ''
      boxes[name] = { left: box.left - slide.left, top: box.top - slide.top, width: box.width, height: box.height }
      // The screen inside the frame: the padding box, before the tilt.
      if (el instanceof HTMLElement && el.dataset.frame) {
        boxes[name + ' screen'] = { left: parseFloat(style.borderLeftWidth), top: parseFloat(style.borderTopWidth),
          width: el.clientWidth, height: el.clientHeight }
      }
    }
    return boxes
  })
}

/** How light the screen is at a point, from 0 to 255, read from a screenshot. @param {Page} page @param {number} x @param {number} y */
async function lightness(page, x, y) {
  const shot = await page.screenshot({ clip: { x: x - 1, y: y - 1, width: 2, height: 2 } })
  return page.evaluate(async source => {
    const image = new Image()
    image.src = source
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'))
    context.drawImage(image, 0, 0)
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }, 'data:image/png;base64,' + shot.toString('base64'))
}

/**
 * Every feature, in order, on one page. Each returns a note for the table, or throws.
 * @param {Page} page @param {(name: string, clip?: {x: number, y: number, width: number, height: number}) => Promise<void>} shoot
 * @param {{boxes?: Boxes}} control what Chromium measured, once it has run
 * @returns {[string, () => Promise<string | void>][]}
 */
function features(page, shoot, control) {
  const press = /** @param {string} key */ key => page.keyboard.press(key)
  return [
    ['fly', async () => {
      assert(await page.evaluate(() => /** @type {any} */ (window).deck.travel === 'fly' && document.documentElement.hasAttribute('data-plane')),
        'the deck is not flying')
      await settled(page)
      await assertCentred(page)
      await press('ArrowRight')
      await arrive(page, 'inlet')
      await assertCentred(page)
      await press('ArrowRight')
      await arrive(page, 'folder')
      await assertCentred(page)
      await shoot('fly')
      // Hold the long flight to the end half way, to see the camera pulled back between slides.
      await press('End')
      await until(page, () => document.querySelector('main.deck')?.getAnimations().length)
      await page.evaluate(() => {
        const flight = /** @type {Animation} */ (document.querySelector('main.deck')?.getAnimations()[0])
        flight.pause()
        flight.currentTime = 450
      })
      await shoot('fly-midway')
      await page.evaluate(() => document.querySelector('main.deck')?.getAnimations()[0]?.finish())
      await arrive(page, 'field-note')
      await assertCentred(page)
      await press('Home')
      await arrive(page, 'welcome')
      await assertCentred(page)
    }],
    ['map', async () => {
      // A key pressed during a morph only finishes it, so wait for each slide.
      await press('ArrowRight')
      await arrive(page, 'inlet')
      await press('ArrowRight')
      await arrive(page, 'folder')
      await press('m')
      await until(page, () => /** @type {any} */ (window).deck.mapOpen && document.querySelector('.deck-map-label')?.isConnected)
      await settled(page)
      const map = await page.evaluate(() => {
        const tops = Array.from(document.querySelectorAll('main.deck > .slide[data-on-map]:not([data-map-under])'), el => el.getBoundingClientRect())
        const here = /** @type {Element} */ (document.querySelector('main.deck > [data-active]')).getBoundingClientRect()
        const pick = /** @type {Element} */ (document.querySelector('.deck-map-pick')).getBoundingClientRect()
        return { tops: tops.length, onMap: document.querySelectorAll('main.deck > .slide[data-on-map]').length,
          inView: tops.every(r => r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1),
          pickOff: Math.max(...[here.left - pick.left, here.top - pick.top, here.width - pick.width, here.height - pick.height].map(Math.abs)),
          count: /** @type {any} */ (window).deck.count }
      })
      assert(map.onMap >= map.count, map.onMap + ' of ' + map.count + ' slides are on the map')
      assert(map.inView, 'a slide on the map is outside the window')
      assert(map.pickOff < 2, 'the outline is ' + map.pickOff.toFixed(1) + ' px off the current slide')
      await shoot('map')
      const target = await page.locator('main.deck > [data-id="crossing"]').evaluate(el => {
        const box = el.getBoundingClientRect()
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      })
      await page.mouse.click(target.x, target.y)
      await arrive(page, 'crossing')
      assert(!(await page.evaluate(() => /** @type {any} */ (window).deck.mapOpen)), 'the map stayed open after a click')
      await assertCentred(page)
      return map.tops + ' places for ' + map.count + ' slides'
    }],
    ['lens', async () => {
      await page.evaluate(() => /** @type {any} */ (window).deck.goto('tide-table'))
      await arrive(page, 'tide-table')
      const map = await page.locator('main.deck > [data-active] > img[data-k="map"]').evaluate(el => {
        const { left, top, width, height } = el.getBoundingClientRect()
        return { left, top, width, height }
      })
      const point = { x: Math.round(map.left + map.width * .45), y: Math.round(map.top + map.height * .4) }
      await page.mouse.move(point.x, point.y, { steps: 3 })
      await until(page, () => document.querySelector('main.deck > [data-active] > [data-lens]')?.classList.contains('lens-on'))
      const lens = await page.locator('main.deck > [data-active] > [data-lens]').evaluate((el, point) => {
        const box = el.getBoundingClientRect()
        const zoom = box.width / /** @type {HTMLElement} */ (el).offsetWidth
        const style = getComputedStyle(el)
        return { box: { left: box.left, top: box.top, width: box.width, height: box.height }, clip: style.clipPath,
          off: [parseFloat(style.getPropertyValue('--lens-x')) - (point.x - box.left) / zoom, parseFloat(style.getPropertyValue('--lens-y')) - (point.y - box.top) / zoom] }
      }, point)
      assert(lens.clip.startsWith('circle('), 'the lens is not clipped to a circle: ' + lens.clip)
      assert(lens.off.every(n => Math.abs(n) <= 1.5), 'the lens is ' + lens.off.join(', ') + ' px from the pointer')
      assert(/** @type {(keyof typeof map)[]} */ (['left', 'top', 'width', 'height']).every(side => Math.abs(lens.box[side] - map[side]) < 2),
        'the lens layer does not cover the map')
      const around = { x: point.x - 40, y: point.y - 40, width: 80, height: 80 }
      await shoot('lens')
      const on = await page.screenshot({ clip: around })
      await press('l')
      await until(page, () => !document.querySelector('.lens-on'))
      const off = await page.screenshot({ clip: around })
      assert(!on.equals(off), 'the lens shows the same picture as the slide under it')
      await press('l')
      await until(page, () => document.querySelector('.lens-on'))
      await page.mouse.move(point.x, point.y + 2)
      await settled(page)
    }],
    ['focus', async () => {
      await page.evaluate(() => /** @type {any} */ (window).deck.goto('tide-table'))
      await press('l')
      await press('ArrowRight')
      await press('ArrowRight')
      await until(page, () => /** @type {any} */ (window).deck.current.step === 2)
      await settled(page)
      const looks = await page.evaluate(() => ['low', 'slack'].map(key => {
        const el = /** @type {Element} */ (document.querySelector('main.deck > [data-active] [data-k="' + key + '"]'))
        const style = getComputedStyle(el)
        return { earlier: el.classList.contains('is-earlier'), opacity: style.opacity, filter: style.filter }
      }))
      assert(!!looks[0]?.earlier && looks[0].opacity === '0.5' && looks[0].filter.includes('blur'), 'the earlier step is not softened: ' + JSON.stringify(looks[0]))
      assert(!looks[1]?.earlier && looks[1]?.opacity === '1' && looks[1]?.filter === 'none', 'the current step is softened: ' + JSON.stringify(looks[1]))
      await shoot('focus')
      await press('l')
    }],
    ['frames', async () => {
      await page.evaluate(() => /** @type {any} */ (window).deck.goto('devices'))
      await arrive(page, 'devices')
      await until(page, () => Array.from(document.images).every(img => img.complete))
      const boxes = await deviceBoxes(page)
      const units = await page.evaluate(() => Array.from(document.querySelectorAll('main.deck > [data-active] [data-frame]'),
        el => /** @type {HTMLElement} */ (el).style.getPropertyValue('--frame-unit')))
      assert(units.every(unit => /^\d+(\.\d+)?px$/.test(unit)), 'a frame has no unit: ' + units.join(', '))
      // The device screens keep their shapes, and every tilt is seen from a depth the runtime set.
      const screens = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('main.deck > [data-active] [data-frame]'),
        el => [el.getAttribute('data-frame'), { screen: el.clientWidth / el.clientHeight, depth: /** @type {HTMLElement} */ (el).style.getPropertyValue('--frame-depth') }])))
      assert(Math.abs((screens.laptop?.screen ?? 0) - 16 / 10) < .01 && Math.abs((screens.phone?.screen ?? 0) - 9 / 19.5) < .01,
        'a device screen is off shape: ' + JSON.stringify(screens))
      assert(Object.values(screens).every(({ depth }) => /^\d+(\.\d+)?px$/.test(depth)), 'a frame has no tilt depth: ' + JSON.stringify(screens))
      // The laptop's base has a darker thumb notch in the middle of its front edge.
      const laptop = await page.locator('main.deck > [data-active] [data-frame="laptop"]').evaluate(el => {
        const box = el.getBoundingClientRect()
        const unit = box.width / 100
        return { x: box.left + box.width / 2, notch: box.bottom - unit * 1.85, base: box.bottom - unit * 1.1 }
      })
      const notch = await lightness(page, laptop.x, laptop.notch), base = await lightness(page, laptop.x - 100, laptop.base)
      assert(notch < base - 30, 'the laptop has no notch in its base (lightness ' + notch.toFixed(0) + ' against ' + base.toFixed(0) + ')')
      await shoot('frames')
      for (const name of ['laptop', 'phone', 'browser']) {
        const box = /** @type {Boxes[string]} */ (boxes[name])
        const slide = await page.locator('main.deck > [data-active]').boundingBox()
        if (slide) await shoot('frame-' + name, { x: slide.x + box.left - 24, y: slide.y + box.top - 24, width: box.width + 48, height: box.height + 48 })
      }
      if (!control.boxes) { control.boxes = boxes; return 'control' }
      const far = Object.entries(boxes).flatMap(([name, box]) => Object.entries(box)
        .filter(([side, n]) => Math.abs(n - (control.boxes?.[name]?.[/** @type {keyof typeof box} */ (side)] ?? NaN)) > tolerance || Number.isNaN(n))
        .map(([side, n]) => name + ' ' + side + ' ' + n.toFixed(1) + ' (Chromium ' + control.boxes?.[name]?.[/** @type {keyof typeof box} */ (side)]?.toFixed(1) + ')'))
      assert(!far.length, 'boxes differ from Chromium: ' + far.join('; '))
    }],
    ['camera', async () => {
      await page.evaluate(() => /** @type {any} */ (window).deck.goto('devices'))
      await arrive(page, 'devices')
      const camera = await page.locator('main.deck > [data-active] [data-camera]').evaluate(el => {
        const style = getComputedStyle(el)
        const box = el.getBoundingClientRect()
        return { state: el.getAttribute('data-camera-state'), video: !!el.querySelector('video'), radius: style.borderTopLeftRadius,
          background: style.backgroundColor, size: box.width > 0 && box.height > 0 }
      })
      assert(camera.size && camera.radius === '50%' && camera.background !== 'rgba(0, 0, 0, 0)', 'the camera shape is not drawn: ' + JSON.stringify(camera))
      assert(camera.state === 'live' ? camera.video : !camera.video, 'the camera element is half open: ' + JSON.stringify(camera))
      await shoot('camera')
      return camera.state === 'live' ? 'live picture' : 'empty shape'
    }],
    ['ink', async () => {
      await press('Home')
      await arrive(page, 'welcome')
      await press('d')
      await until(page, () => document.documentElement.hasAttribute('data-ink-drawing'))
      const map = /** @type {{x: number, y: number, width: number, height: number}} */ (await page.locator('main.deck > [data-active] [data-k="map"]').boundingBox())
      const at = /** @param {number} x @param {number} y @returns {[number, number]} */ (x, y) => [map.x + map.width * x, map.y + map.height * y]
      await page.mouse.move(...at(.3, .3))
      await page.mouse.down()
      for (const [x, y] of [[.5, .25], [.7, .35], [.7, .55], [.5, .65], [.3, .55]]) await page.mouse.move(...at(/** @type {number} */ (x), /** @type {number} */ (y)), { steps: 4 })
      await page.mouse.up()
      await until(page, () => document.querySelectorAll('svg.deck-ink path').length === 1)
      // The last points draw on the next frame.
      await settled(page)
      assert((await current(page)).id === 'welcome', 'drawing moved the slide on')
      const drawn = await inkOnMap(page)
      assert(!!drawn && /** @type {number} */ (drawn[2]) > .3, 'the stroke is not on the map: ' + JSON.stringify(drawn))
      await shoot('ink')
      await press('ArrowRight')
      await arrive(page, 'inlet')
      await until(page, () => document.querySelectorAll('svg.deck-ink path').length === 1)
      const moved = await inkOnMap(page)
      assert(!!moved && moved.every((n, i) => Math.abs(n - /** @type {number} */ (drawn?.[i])) < .03),
        'the stroke did not follow the map: ' + JSON.stringify({ drawn, moved }))
      await shoot('ink-followed')
      await press('z')
      await until(page, () => !document.querySelector('svg.deck-ink path'))
      await press('d')
      await until(page, () => !document.documentElement.hasAttribute('data-ink-drawing'))
    }],
    ['keys', async () => {
      // The pen takes clicks, so make sure an earlier failure did not leave it on.
      await page.evaluate(() => /** @type {any} */ (window).deck.ink.set({ drawing: false }))
      await press('Home')
      await arrive(page, 'welcome')
      await page.locator('main.deck > [data-active] a[href="#field-note"]').click()
      await arrive(page, 'field-note')
      await press('Backspace')
      await arrive(page, 'welcome')
      await press('ArrowRight')
      await arrive(page, 'inlet')
      await press('ArrowLeft')
      await arrive(page, 'welcome')
      await press('End')
      await arrive(page, 'field-note')
      const end = await current(page)
      assert(end.index === (await page.evaluate(() => /** @type {any} */ (window).deck.count)) - 1 && end.step === end.steps, 'End did not reach the last step')
      const colour = await page.evaluate(() => /** @type {any} */ (window).deck.ink.colour)
      await press('x')
      await until(page, colour => /** @type {any} */ (window).deck.ink.colour !== colour, colour)
      await press('x')
      await press('Home')
      await arrive(page, 'welcome')
    }],
    ['print', async () => {
      const count = await page.evaluate(() => /** @type {any} */ (window).deck.count)
      await page.emulateMedia({ media: 'print' })
      await until(page, () => !document.documentElement.hasAttribute('data-plane'))
      const sheets = await page.evaluate(() => Array.from(document.querySelectorAll('main.deck > section.slide'))
        .filter(el => getComputedStyle(el).display !== 'none')
        .map((el, i) => ({ height: el.getBoundingClientRect().height, breaks: i === 0 || getComputedStyle(el).breakBefore === 'page' })))
      await shoot('print')
      // Back to the browser's own media: emulating screen would also make the PDF use screen styles.
      await page.emulateMedia({ media: null })
      await until(page, () => document.documentElement.hasAttribute('data-plane'))
      assert(sheets.length === count, sheets.length + ' slides print for ' + count + ' slides')
      assert(sheets.every(sheet => Math.abs(sheet.height - 1080) < 1 && sheet.breaks), 'a printed slide is mis-sized or shares a page: ' + JSON.stringify(sheets))
      // Only Chromium makes a PDF through Playwright. Elsewhere the print layout is the check.
      if (page.context().browser()?.browserType().name() !== 'chromium') return 'print layout'
      const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1')
      const pages = pdf.match(/\/Type\s*\/Page\b/g)?.length
      assert(pages === count, 'the PDF has ' + pages + ' pages for ' + count + ' slides')
      return pages + ' PDF pages'
    }]
  ]
}

async function main() {
  const missing = Object.entries(engines).filter(([, engine]) => !existsSync(engine.executablePath())).map(([name]) => name)
  if (missing.length === Object.keys(engines).length) {
    console.log('Skipped: no Playwright browsers are installed. Run `pnpm --filter @slidewright/runtime exec playwright install chromium webkit firefox` first.')
    return 0
  }
  for (const name of missing) console.log(`Skipped ${name}: Playwright's ${name} is not installed (pnpm --filter @slidewright/runtime exec playwright install ${name}).`)
  if (missing.includes('chromium')) console.log('Frames are not compared without Chromium, the control.')
  await rm(shots, { recursive: true, force: true })
  await mkdir(shots, { recursive: true })
  const { folder, file } = await exportDeck()
  const html = await readFile(file)
  const server = createServer((request, response) => {
    if (request.url?.split('?')[0] !== '/deck.html') { response.writeHead(404).end(); return }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', () => done(undefined)))
  const address = server.address()
  const origins = { file: 'file://' + file, http: 'http://127.0.0.1:' + (typeof address === 'object' && address ? address.port : 0) + '/deck.html' }
  /** @type {{boxes?: Boxes}} */
  const control = {}
  /** @type {{run: string, feature: string, result: string}[]} */
  const table = []
  let failed = 0
  try {
    for (const [name, engine] of Object.entries(engines)) {
      if (missing.includes(name)) continue
      const browser = await engine.launch()
      try {
        for (const [origin, url] of Object.entries(origins)) {
          const run = name + ' ' + origin
          const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 })
          const page = await context.newPage()
          /** @type {string[]} */
          const errors = []
          page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
          page.on('pageerror', error => errors.push(error.message))
          await page.goto(url)
          await until(page, () => /** @type {any} */ (window).deck && document.readyState === 'complete')
          /** @param {string} feature @param {{x: number, y: number, width: number, height: number}} [clip] */
          const shoot = (feature, clip) => page.screenshot({ path: join(shots, `${name}-${origin}-${feature}.png`), ...(clip && { clip }) }).then(() => {})
          for (const [feature, check] of features(page, shoot, origin === 'file' ? control : { boxes: control.boxes })) {
            const before = errors.length
            let result
            try {
              result = 'ok' + ((note => note ? ' (' + note + ')' : '')(await check()))
            } catch (error) {
              result = 'FAIL: ' + (error instanceof Error ? error.message.split('\n')[0] : String(error))
              await shoot(feature + '-failed').catch(() => {})
            }
            if (errors.length > before) result = 'FAIL: console error: ' + errors.slice(before).join(' | ')
            if (result.startsWith('FAIL')) failed++
            table.push({ run, feature, result })
            console.log(run.padEnd(16) + feature.padEnd(8) + result)
          }
          await context.close()
        }
      } finally {
        await browser.close()
      }
    }
  } finally {
    server.close()
    await rm(folder, { recursive: true, force: true })
  }
  console.log(`\n${table.length - failed} passed, ${failed} failed. Screenshots: ${shots}`)
  return failed ? 1 : 0
}

process.exitCode = await main()
