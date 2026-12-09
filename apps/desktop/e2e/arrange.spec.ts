import { DeckDoc } from '@slidewright/core'
import { expect } from '@playwright/test'
import { clickMenu, mod, test, type Fixture } from './fixture'

async function arrangeSlide({ page, disk }: Fixture) {
  const slide = '<section class="slide" data-id="welcome">' +
    '<p data-k="one" style="position:absolute;left:120px;top:140px;width:210px;height:80px">First</p>' +
    '<p data-k="two" style="position:absolute;left:480px;top:340px;width:180px;height:80px">Second</p></section>'
  await page.evaluate(html => window.slidewright.apply({ type: 'replaceSlide', id: 'welcome', html }, 'Set up slide'), slide)
  const frame = page.frameLocator('iframe[title="Slide preview"]')
  const one = frame.locator('[data-active] [data-k="one"]'), two = frame.locator('[data-active] [data-k="two"]')
  await expect(one).toBeVisible()
  await expect.poll(async () => DeckDoc.parse(await disk()).slideHtml('welcome')).toBe(slide)
  return { frame, one, two, before: await disk() }
}

test('drag snaps the centre of a box to the slide centre at fit zoom', async ({ editor }) => {
  const { page } = editor
  const { frame, one } = await arrangeSlide(editor)
  await one.click()
  const stage = (await frame.locator('[data-active]').boundingBox())!
  const box = (await one.boundingBox())!
  const centre = stage.x + stage.width / 2
  const y = box.y + box.height / 2

  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(centre - 3, y, { steps: 5 })
  await expect(frame.locator('[data-snap-guide="x"]')).toBeVisible()
  await page.mouse.up()

  await expect.poll(async () => DeckDoc.parse(await editor.disk()).element({ slide: 'welcome', k: 'one' })?.style.translate).toBeTruthy()
  await expect.poll(async () => {
    const box = (await one.boundingBox())!
    return Math.abs(box.x + box.width / 2 - centre)
  }).toBeLessThan(1)
  await expect(frame.locator('[data-snap-guide="x"]')).toBeHidden()
})

test('Shift-click and align left writes both positions as one undo', async ({ editor }) => {
  const { one, two, before } = await arrangeSlide(editor)
  await one.click()
  await two.click({ modifiers: ['Shift'] })

  await editor.page.getByRole('button', { name: 'Align left', exact: true }).click()

  await expect.poll(async () => {
    const doc = DeckDoc.parse(await editor.disk())
    return ['one', 'two'].map(k => !!doc.element({ slide: 'welcome', k })?.style.translate)
  }).toEqual([true, true])
  await expect.poll(async () => Math.abs((await one.boundingBox())!.x - (await two.boundingBox())!.x)).toBeLessThan(1)
  await clickMenu(editor.app, 'undo')
  await expect.poll(editor.disk).toBe(before)
})

test('group selects both members and lock excludes a member from stage selection', async ({ editor }) => {
  const { one, two, frame } = await arrangeSlide(editor)
  await one.click()
  await two.click({ modifiers: ['Shift'] })
  await clickMenu(editor.app, 'arrange/group')
  await expect(one).toHaveAttribute('data-group', /.+/)
  await expect(two).toHaveAttribute('data-group', (await one.getAttribute('data-group'))!)

  await editor.page.keyboard.press('Escape')
  await one.click()
  await expect(frame.locator('[data-move-grip]')).toHaveText('2 elements')
  await two.dblclick()
  await expect(frame.locator('[data-move-grip]')).toHaveText('two')
  await clickMenu(editor.app, 'arrange/lock')
  await expect(two).toHaveAttribute('data-locked', '')

  await two.click()
  await expect(frame.locator('[data-editor-selection]')).toBeHidden()
  await one.click()
  await expect(frame.locator('[data-move-grip]')).toHaveText('one')
})

test('rename and hide a layer in the show', async ({ editor }) => {
  const { one } = await arrangeSlide(editor)
  await clickMenu(editor.app, 'tab/slide')
  const layers = editor.page.getByRole('region', { name: 'Layers' })
  await layers.getByRole('button', { name: 'one', exact: true }).dblclick()
  const name = layers.getByRole('textbox', { name: 'Layer name' })

  await name.fill('first-box')
  await name.press('Enter')
  await expect.poll(async () => DeckDoc.parse(await editor.disk()).element({ slide: 'welcome', k: 'first-box' })?.text).toBe('First')
  await expect(one).toHaveCount(0)
  await layers.getByRole('button', { name: 'Hide first-box' }).click()

  await expect.poll(async () => DeckDoc.parse(await editor.disk()).element({ slide: 'welcome', k: 'first-box' })?.attrs.hidden).toBe('')
  await expect(editor.page.frameLocator('iframe[title="Slide preview"]').locator('[data-k="first-box"]')).toBeHidden()
})

test('source rejects a changed id, keeps the draft across navigation and applies one edit', async ({ editor }) => {
  const { page, app, disk, before } = editor
  await clickMenu(app, 'slideSource')
  const source = page.getByRole('textbox', { name: 'Slide HTML' })
  const original = DeckDoc.parse(before).slideHtml('welcome')
  const invalid = original.replace('data-id="welcome"', 'data-id="another"')

  await source.fill(invalid)
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('keep its data-id')
  expect(await disk()).toBe(before)
  await page.locator('[data-slide-id="inlet"]').click()
  await expect(source).toHaveValue(DeckDoc.parse(before).slideHtml('inlet'))
  await page.locator('[data-slide-id="welcome"]').click()
  await expect(source).toHaveValue(invalid)

  const edited = original.replace('>A field guide to Slidewright</h1>', '>A new heading</h1>')
  await source.fill(edited)
  await source.press(mod + '+Enter')
  await expect.poll(disk).toBe(before.replace(original, edited))
  await clickMenu(app, 'undo')
  await expect.poll(disk).toBe(before)
})
