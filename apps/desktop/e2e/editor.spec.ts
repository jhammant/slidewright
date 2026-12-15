import { documentPage } from './document'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import { DeckDoc } from '@slidewright/core'
import { clickMenu, menuEnabled, mod, test, windowNamed } from './fixture'
import { copySample } from '../../../examples/copy-sample'

test('open deck, capture thumbnails and drag to reorder in the navigator', async ({ editor }) => {
  const { page, before, disk } = editor
  const first = page.locator('[data-slide-id="welcome"]')
  const next = page.locator('[data-slide-id="inlet"]')
  await expect(first.locator('img')).toBeVisible({ timeout: 25_000 })
  const start = (await first.boundingBox())!
  const end = (await next.boundingBox())!
  await page.mouse.move(start.x + 30, start.y + 30)
  await page.mouse.down()
  await page.mouse.move(start.x + 30, start.y + 44, { steps: 4 })
  await page.mouse.move(end.x + 30, end.y + end.height * .65, { steps: 10 })
  await page.mouse.up()
  const expected = DeckDoc.parse(before).apply({ type: 'moveSlide', id: 'welcome', toIndex: 1 }).doc.source
  await expect.poll(disk).toBe(expected)
})

test('duplicate, hide, and delete from the sorter', async ({ editor }) => {
  const { page, disk, before } = editor
  await clickMenu(editor.app, 'sorter')
  await page.locator('[data-slide-id="welcome"]').click()
  await page.keyboard.press(mod + '+d')
  const copy = page.locator('[data-slide-id="welcome-copy"]')
  await expect(copy).toHaveAttribute('aria-pressed', 'true')
  await editor.app.evaluate(({ Menu, dialog }) => {
    const original = Menu.prototype.popup
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = original
      // Playwright cannot drive AppKit menu tracking. Select the actual native MenuItem.
      this.getMenuItemById('hide')!.click()
      options?.callback?.()
    }
    Object.assign(dialog, { showMessageBox: async () => ({ response: 1 }) })
  })
  await copy.click({ button: 'right' })
  await expect.poll(async () => DeckDoc.parse(await disk()).slide('welcome-copy')?.hidden).toBe(true)
  await copy.click()
  await page.keyboard.press('Backspace')
  await expect(copy).toHaveCount(0)
  await expect.poll(async () => DeckDoc.parse(await disk()).slides().map(s => s.id)).toEqual(DeckDoc.parse(before).slides().map(s => s.id))
})

test('edit heading in the stage, undo and redo restore exact file bytes', async ({ editor }) => {
  const { page, before, disk } = editor
  const heading = page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] h1')
  await heading.click()
  const outline = page.frameLocator('iframe').locator('[data-editor-selection]')
  await expect(outline).toBeVisible()
  await expect(outline).toContainText('title')
  await expect.poll(async () => {
    const a = await heading.boundingBox()
    const b = await outline.boundingBox()
    return a && b && Math.max(...(['x','y','width','height'] as const).map(key => Math.abs(a[key] - b[key])))
  }).toBeLessThan(1)
  await heading.dblclick()
  await expect(heading).toHaveAttribute('contenteditable', 'plaintext-only')
  await heading.fill('Walking the inlet')
  await heading.press(mod + '+Enter')
  const expected = before.replace('>A field guide to Slidewright</h1>', '>Walking the inlet</h1>')
  await expect.poll(disk).toBe(expected)
  await heading.click()
  await page.keyboard.press(mod + '+z')
  await expect.poll(disk).toBe(before)
  await clickMenu(editor.app, 'redo')
  await expect.poll(disk).toBe(expected)
})

test('save notes after a pause and undo the paragraphs and bullets as one edit', async ({ editor }) => {
  const { page, disk, before } = editor
  const notes = page.getByRole('textbox', { name: 'Speaker notes' })
  await notes.fill('Introduce the route.\n- Pause at the gate')
  const expected = DeckDoc.parse(before).apply({ type: 'setNotes', id: 'welcome',
    html: '<p>Introduce the route.</p><ul><li>Pause at the gate</li></ul>' }).doc.source
  await expect.poll(disk).toBe(expected)
  await notes.press(mod + '+z')
  await expect.poll(disk).toBe(before)
  await expect(notes).toHaveValue(/Invite the audience/)
})

test('an external edit patches the preview and is undoable', async ({ editor }) => {
  const { page, dir, before, disk } = editor
  const heading = page.frameLocator('iframe').locator('[data-id="welcome"] h1')
  const after = before.replace('>A field guide to Slidewright</h1>', '>From another editor</h1>')
  await writeFile(join(dir, 'slides.html'), after)
  await expect(heading).toHaveText('From another editor')
  await clickMenu(editor.app, 'undo')
  await expect.poll(disk).toBe(before)
  await expect(heading).toHaveText('A field guide to Slidewright')
})

test('copy selected slides into another deck without changing the original', async ({ editor }) => {
  const { page, app, dir, before, disk } = editor
  const target = join(dir, '..', 'second')
  await copySample(target)
  await page.locator('[data-slide-id="welcome"]').click()
  await page.locator('[data-slide-id="inlet"]').click({ modifiers: ['Shift'] })
  await page.keyboard.press(mod + '+c')
  await app.evaluate(({ dialog }, folder) => {
    Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [folder] }) })
  }, target)
  const frame = page.locator('iframe[title="Slide preview"]')
  const originalURL = await frame.getAttribute('src')
  await app.evaluate(({ Menu, BrowserWindow }) => {
    const open = Menu.getApplicationMenu()!.getMenuItemById('open-deck')!
    open.click(undefined, BrowserWindow.getFocusedWindow(), undefined)
  })
  const second = await documentPage(app, target)
  await expect(frame).toHaveAttribute('src', originalURL!)
  await expect(second.locator('iframe[title="Slide preview"]')).not.toHaveAttribute('src', originalURL!)
  await second.locator('[data-slide-id="welcome"]').click()
  await second.keyboard.press(mod + '+v')

  await expect(second.locator('[data-slide-id="welcome-2"]')).toBeVisible()
  await expect.poll(async () => DeckDoc.parse(await readFile(join(target, 'slides.html'), 'utf8')).slides().slice(0, 4).map(s => s.id))
    .toEqual(['welcome', 'welcome-2', 'inlet-2', 'inlet'])
  expect(await disk()).toBe(before)
})

test('copy a slide whose stylesheet brings a font and a background into another deck, and undo removes them', async ({ editor }) => {
  const { page, app, dir } = editor
  const fonts = resolve('node_modules/pdfjs-dist/standard_fonts')
  const css = '@font-face { font-family: "Field Walk"; src: url("../fonts/walk.ttf") format("truetype") }\n' +
    '.walk-title { font-family: "Field Walk", serif; background: url(../art/hills.svg) no-repeat }\n'
  await mkdir(join(dir, 'assets/css'))
  await mkdir(join(dir, 'assets/fonts'))
  await mkdir(join(dir, 'assets/art'))
  await writeFile(join(dir, 'assets/css/walk.css'), css)
  await copyFile(join(fonts, 'LiberationSans-Regular.ttf'), join(dir, 'assets/fonts/walk.ttf'))
  await writeFile(join(dir, 'assets/art/hills.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><path d="M0 20 20 4 40 20z" fill="#6a9"/></svg>')
  const styled = (await readFile(join(dir, 'slides.html'), 'utf8')).replace('<h1 data-k="title">',
    '<style>@import "assets/css/walk.css";</style>\n  <h1 class="walk-title" data-k="title">')
  await writeFile(join(dir, 'slides.html'), styled)
  await expect(page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] h1.walk-title')).toBeVisible()
  const target = join(dir, '..', 'second')
  await copySample(target)
  // The receiving deck already has a different file with the font's name.
  const theirs = await readFile(join(fonts, 'LiberationSans-Bold.ttf'))
  await writeFile(join(target, 'assets/walk.ttf'), theirs)
  const original = await readFile(join(target, 'slides.html'), 'utf8')
  await page.locator('[data-slide-id="welcome"]').click()
  await page.keyboard.press(mod + '+c')
  await app.evaluate(({ dialog, Menu, BrowserWindow }, folder) => {
    Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [folder] }) })
    Menu.getApplicationMenu()!.getMenuItemById('open-deck')!.click(undefined, BrowserWindow.getFocusedWindow(), undefined)
  }, target)
  const second = await documentPage(app, target)
  await second.locator('[data-slide-id="welcome"]').click()

  await second.keyboard.press(mod + '+v')

  await expect(second.locator('[data-slide-id="welcome-2"]')).toBeVisible()
  const read = (path: string) => readFile(join(target, path))
  expect(await read('assets/walk.css').then(String)).toBe(css.replace('../fonts/walk.ttf', 'walk-2.ttf').replace('../art/hills.svg', 'hills.svg'))
  expect(await read('assets/walk-2.ttf')).toEqual(await readFile(join(fonts, 'LiberationSans-Regular.ttf')))
  expect(await read('assets/walk.ttf')).toEqual(theirs)
  await second.locator('[data-slide-id="welcome-2"]').click()
  const pasted = second.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome-2"] h1')
  await expect(pasted).toBeVisible()
  // The font face and the background load from the files the paste brought.
  expect(await pasted.evaluate(async heading => {
    const style = getComputedStyle(heading)
    const faces = await document.fonts.load('16px "Field Walk"')
    const background = style.backgroundImage.match(/^url\("(.+)"\)$/)![1]!
    const image = new Image()
    image.src = background
    await image.decode()
    return { family: style.fontFamily, faces: faces.map(face => face.status), background: background.split('/').slice(-2).join('/'), width: image.naturalWidth }
  })).toEqual({ family: '"Field Walk", serif', faces: ['loaded'], background: 'assets/hills.svg', width: 40 })

  await clickMenu(app, 'undo')

  await expect.poll(() => readFile(join(target, 'slides.html'), 'utf8')).toBe(original)
  for (const path of ['assets/walk.css', 'assets/walk-2.ttf', 'assets/hills.svg']) {
    await expect.poll(() => read(path).then(() => 'there', () => 'gone')).toBe('gone')
  }
  expect(await read('assets/walk.ttf')).toEqual(theirs)
})

test('Play opens the selected slide on Stage with its notes in the private Presenter', async ({ editor: { page, app } }) => {
  await page.locator('[data-slide-id="landmarks"]').click()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = await windowNamed(app, 'A field guide to Slidewright - Slides')
  const presenter = await windowNamed(app, 'A field guide to Slidewright - Presenter')
  await expect(stage.locator('[data-active]')).toHaveAttribute('data-id', 'landmarks')
  await expect(presenter.locator('.pr-note-text')).toContainText('point out where the walk begins')
  await presenter.getByRole('button', { name: 'End', exact: true }).click()
  await expect.poll(() => stage.isClosed() && presenter.isClosed()).toBe(true)
  await expect(page.getByTitle('Slide preview')).toBeVisible()
})

test('drag a heading at fit zoom, cancel a second drag, and undo the move once', async ({ editor }) => {
  const { page, disk, before } = editor
  const frame = page.frameLocator('iframe')
  const title = frame.locator('[data-id="welcome"] h1')
  await title.click()
  const grip = frame.locator('[data-move-grip]')
  const start = (await grip.boundingBox())!
  const scale = await title.evaluate(el => {
    const deck = el.closest<HTMLElement>('main.deck')!
    return deck.getBoundingClientRect().width / deck.offsetWidth
  })
  const x = start.x + start.width / 2, y = start.y + start.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.keyboard.down('Control')
  await page.mouse.move(x + 73 * scale, y + 37 * scale, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect.poll(async () => {
    const value = DeckDoc.parse(await disk()).element({ slide: 'welcome', k: 'title' })!.style.translate
    if (!value) return Infinity
    const [dx, dy] = value.split(' ').map(v => parseFloat(v))
    return Math.max(Math.abs(dx! - 73), Math.abs(dy! - 37))
  }).toBeLessThanOrEqual(8)
  const moved = await disk()
  const box = (await grip.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 32, box.y + 15, { steps: 5 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(title).toHaveAttribute('style', DeckDoc.parse(moved).element({ slide: 'welcome', k: 'title' })!.attrs.style!)
  await clickMenu(editor.app, 'undo')
  await expect.poll(disk).toBe(before)
  await expect.poll(() => menuEnabled(editor.app, 'undo')).toBe(false)
})

test('resize an image in design pixels with eight handles and keep its ratio', async ({ editor }) => {
  const { page, disk, before } = editor
  const frame = page.frameLocator('iframe')
  const img = frame.locator('[data-id="welcome"] img')
  await img.click()
  const bounds = (await img.boundingBox())!
  const width = await img.evaluate(el => parseFloat(getComputedStyle(el).width))
  await expect(frame.locator('[data-handle]')).toHaveCount(8)
  // The image meets the right and bottom stage edges, so use the west handle.
  const handle = (await frame.locator('[data-handle="w"]').boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.keyboard.down('Control')
  await page.mouse.move(handle.x + handle.width / 2 + bounds.width / 4, handle.y + handle.height / 2, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  const ref = { slide: 'welcome', k: 'map' }
  await expect.poll(async () => DeckDoc.parse(await disk()).element(ref)?.style.width).toMatch(/px$/)
  const css = DeckDoc.parse(await disk()).element(ref)!.style
  expect(Math.abs(parseFloat(css.width!) - width * .75)).toBeLessThan(5)
  expect(parseFloat(css.width!) / parseFloat(css.height!)).toBeCloseTo(bounds.width / bounds.height, 2)
  await clickMenu(editor.app, 'undo')
  await expect.poll(disk).toBe(before)
})

test('format font size and theme colour, reset both to original bytes, and undo each action', async ({ editor }) => {
  const { page, disk, before } = editor
  await page.frameLocator('iframe').locator('[data-id="welcome"] h1').click()
  const size = page.getByRole('spinbutton', { name: 'Font size', exact: true })
  const ref = { slide: 'welcome', k: 'title' }
  const font = DeckDoc.parse(before).apply({ type: 'setStyle', ref, props: { 'font-size': '80px' } }).doc
  const both = font.apply({ type: 'setStyle', ref, props: { color: 'var(--accent)' } }).doc
  const colour = both.apply({ type: 'setStyle', ref, props: { 'font-size': null } }).doc
  await size.fill('80')
  await size.press('Enter')
  await expect.poll(disk).toBe(font.source)
  await page.getByRole('button', { name: 'Colour --accent', exact: true }).click()
  await expect.poll(disk).toBe(both.source)
  await page.getByRole('button', { name: 'Reset font size' }).click()
  await expect.poll(disk).toBe(colour.source)
  await page.getByRole('button', { name: 'Reset colour', exact: true }).click()
  await expect.poll(disk).toBe(before)
  for (const expected of [colour.source, both.source, font.source, before]) {
    await clickMenu(editor.app, 'undo')
    await expect.poll(disk).toBe(expected)
  }
})

test('a click the browser hands to the editor before the preview takes input still selects and drags', async ({ editor }) => {
  const { page, disk, before } = editor
  const heading = page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="welcome"] h1')
  const box = (await heading.boundingBox())!
  // A new preview frame can draw before it takes input; until then the browser delivers pointer events to the
  // <iframe> element in the editor page. Send them the way the browser does in that moment.
  const send = (steps: { type: string; x: number; y: number; buttons: number; outside?: boolean }[]) =>
    page.locator('iframe[title="Slide preview"]').evaluate((frame, steps) => {
      for (const { type, x, y, buttons, outside } of steps) {
        const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons, detail: 1 }
        const target = outside ? document.body : frame
        target.dispatchEvent(type.startsWith('pointer')
          ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(type, init))
      }
    }, steps)
  const x = box.x + box.width / 2, y = box.y + box.height / 2

  await send([{ type: 'pointerdown', x, y, buttons: 1 }, { type: 'pointerup', x, y, buttons: 0 }, { type: 'click', x, y, buttons: 0 }])
  await expect(page.getByRole('spinbutton', { name: 'Font size', exact: true })).toBeVisible()
  await send([{ type: 'pointerdown', x, y, buttons: 1 }, { type: 'pointermove', x: x + 20, y, buttons: 1 },
    { type: 'pointermove', x: x + 40, y: y + 20, buttons: 1, outside: true }, { type: 'pointerup', x: x + 40, y: y + 20, buttons: 0, outside: true }])

  // The move is saved when the press ends, here outside the frame.
  await expect.poll(async () => DeckDoc.parse(await disk()).element({ slide: 'welcome', k: 'title' })?.style.translate).toMatch(/^\d+(\.\d+)?px \d+(\.\d+)?px$/)
  await clickMenu(editor.app, 'undo')
  await expect.poll(disk).toBe(before)
})

test('replace an image through the picker and undo the copied file and source together', async ({ editor }) => {
  const { page, app, dir, disk, before } = editor
  const ref = { slide: 'welcome', k: 'map' }
  const image = page.frameLocator('iframe').locator('[data-id="welcome"] img')
  await image.click()
  await app.evaluate(({ dialog }, path) => {
    Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [path] }) })
  }, join(dir, 'assets/inlet.svg'))
  await page.getByRole('button', { name: 'Replace…' }).click()
  const src = 'assets/inlet-2.svg'
  await expect.poll(async () => DeckDoc.parse(await disk()).element(ref)?.attrs.src).toBe(src)
  expect(await readFile(join(dir, src))).toEqual(await readFile(join(dir, 'assets/inlet.svg')))
  await expect(image).toHaveAttribute('src', src)
  await clickMenu(editor.app, 'undo')
  await expect.poll(disk).toBe(before)
  await expect.poll(() => readFile(join(dir, src)).then(() => true, () => false)).toBe(false)
})

test('drag elements between click steps and reorder entire steps on disk with one undo per action', async ({ editor }) => {
  const { page, disk, before } = editor
  const frame = page.frameLocator('iframe')
  await frame.locator('[data-id="welcome"] h1').click()
  await page.getByRole('tab', { name: 'Steps' }).click()
  const newStep = page.getByRole('button', { name: 'Appear on a new step' })
  const row = (n: number) => page.locator('[data-step-row="' + n + '"]')
  const steps = async () => {
    const doc = DeckDoc.parse(await disk())
    return ['title', 'lede', 'map'].map(k => doc.element({ slide: 'welcome', k })?.step ?? 0)
  }
  await newStep.click()
  await expect.poll(steps).toEqual([1, 0, 0])
  const first = await disk()
  await row(0).getByRole('button', { name: 'p lede', exact: true }).click()
  await newStep.click()
  await expect.poll(steps).toEqual([1, 2, 0])
  const second = await disk()
  await row(0).getByRole('button', { name: 'img map' }).dragTo(row(2))
  await expect.poll(steps).toEqual([1, 2, 2])
  const joined = await disk()
  await row(2).getByRole('button', { name: 'Step 2', exact: true }).dragTo(row(1))
  await expect.poll(steps).toEqual([2, 1, 1])
  // The slide stays whole while its steps change; stepping back previews the build before the last click.
  await expect(page.locator('footer')).toContainText('All 2 steps')
  await page.getByRole('button', { name: 'Step back', exact: true }).click()
  await expect(page.locator('footer')).toContainText('Step 1 of 2')
  await expect(frame.locator('[data-id="welcome"] h1')).toBeVisible()
  await expect(frame.locator('[data-id="welcome"] h1')).toHaveCSS('opacity', '0.28')
  for (const source of [joined, second, first, before]) {
    await clickMenu(editor.app, 'undo')
    await expect.poll(disk).toBe(source)
  }
})

test('every slide opens whole like PowerPoint, the arrows preview its builds, and the next slide opens whole again', async ({ editor }) => {
  const { page, app } = editor
  const footer = page.locator('footer')
  const landmarks = page.frameLocator('iframe[title="Slide preview"]').locator('[data-id="landmarks"]')
  const cue = (k: string) => landmarks.locator('[data-k="' + k + '"]')
  await page.locator('[data-slide-id="landmarks"]').click()
  // Every build is on the slide, including cues that hide again at a later click.
  for (const k of ['gate', 'channel', 'landing', 'turn', 'pause', 'arrive']) await expect(cue(k)).toBeVisible()
  await expect(footer).toContainText('All 3 steps')
  await expect(page.getByRole('button', { name: 'Next step', exact: true })).toBeDisabled()

  await page.getByRole('button', { name: 'Previous step', exact: true }).click()
  await expect(footer).toContainText('Step 2 of 3')
  await expect(cue('channel')).toBeVisible()
  await expect(cue('landing')).toBeHidden()
  await expect(cue('turn')).toBeHidden()
  // The last click is previewed on its own: the cues that hide on it are hidden, then the whole slide shows them.
  await page.getByRole('button', { name: 'Next step', exact: true }).click()
  await expect(footer).toContainText('Step 3 of 3')
  await expect(cue('landing')).toBeVisible()
  await expect(cue('pause')).toBeHidden()
  await page.getByRole('button', { name: 'Next step', exact: true }).click()
  await expect(footer).toContainText('All 3 steps')
  await expect(cue('pause')).toBeVisible()

  // A preview lasts until another slide is chosen.
  await page.getByRole('button', { name: 'Previous step', exact: true }).click()
  await page.getByRole('button', { name: 'Previous step', exact: true }).click()
  await expect(footer).toContainText('Step 1 of 3')
  await expect(cue('channel')).toBeHidden()
  await page.locator('[data-slide-id="welcome"]').click()
  await page.locator('[data-slide-id="landmarks"]').click()
  await expect(footer).toContainText('All 3 steps')
  await expect(cue('channel')).toBeVisible()

  // View > Show All Steps still turns the whole slide off, and Show all brings it back.
  await clickMenu(app, 'allSteps')
  await expect(footer).toContainText('Step 0 of 3')
  await expect(cue('gate')).toBeHidden()
  await page.locator('footer').getByRole('button', { name: 'Show all', exact: true }).click()
  await expect(footer).toContainText('All 3 steps')
  await expect(cue('gate')).toBeVisible()
})

test('drop an image on empty slide space to insert it before the speaker notes', async ({ editor }) => {
  const { page, disk, before } = editor
  const frame = page.frameLocator('iframe')
  await frame.locator('.slide[data-active]').evaluate(el => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['image'], 'dropped.svg', { type: 'image/svg+xml' }))
    el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await page.getByLabel('Drop image on slide').evaluate(el => {
    const r = el.getBoundingClientRect()
    const transfer = new DataTransfer()
    transfer.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'],
      'dropped.svg', { type: 'image/svg+xml' }))
    el.dispatchEvent(new DragEvent('drop', { clientX: r.left + 2, clientY: r.top + 2, bubbles: true,
      cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => DeckDoc.parse(await disk()).elements('welcome').at(-1)?.attrs.src).toBe('assets/dropped.svg')
  await expect(frame.locator('[data-active] img + aside.notes')).toHaveCount(1)
  await clickMenu(editor.app, 'undo')
  await expect.poll(disk).toBe(before)
})

test('closing with a focused stage edit saves the draft and releases the window', async ({ editor }) => {
  const { page, app, disk } = editor
  const heading = page.frameLocator('iframe').locator('[data-id="welcome"] h1')
  await heading.dblclick()
  await heading.fill('Final edit before close')
  const closed = page.waitForEvent('close', { timeout: 5000 })
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().startsWith('app://editor/'))!.close()
  })
  await closed
  expect(DeckDoc.parse(await disk()).element({ slide: 'welcome', k: 'title' })?.text).toBe('Final edit before close')
})
