import { expect } from '@playwright/test'
import { clickMenu, test, windowNamed } from './fixture'

test('a phone drives the Stage, an audience phone follows, and ending the talk closes both links', async ({ editor }) => {
  const { app, page } = editor
  await clickMenu(app, 'presentStart')
  const stage = await windowNamed(app, 'A field guide to Slidewright - Slides')
  const presenter = await windowNamed(app, 'A field guide to Slidewright - Presenter')
  await presenter.getByRole('button', { name: 'Phone Remote…' }).click()
  const sheet = presenter.getByRole('dialog', { name: 'Phone Remote' })
  await expect(sheet.getByText(/Anyone on the same network/)).toBeVisible()
  await sheet.getByRole('button', { name: 'Turn On' }).click()
  const remote = await sheet.getByLabel('Remote address').innerText()
  expect((await (await fetch(remote)).text()).includes('Black Screen')).toBe(true)
  const signal = new AbortController()
  const stream = await fetch(remote + '/events', { signal: signal.signal })
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
  try {
    const post = () => fetch(remote + '/command', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'next' }) })
    expect((await post()).status).toBe(204)
    await expect.poll(() => stage.evaluate(() => window.deck.current.id)).toBe('inlet')
    await expect(presenter.getByText('2 of 10', { exact: true })).toBeVisible()
    let events = ''
    while (!events.includes('"slideId":"inlet"')) {
      const { value, done } = await reader.read()
      if (done) throw new Error('The remote stream ended before the slide changed.')
      events += value
    }
    // The switch follows the server, which answers a moment after the click.
    await sheet.getByLabel('Let the audience follow').click()
    await expect(sheet.getByLabel('Let the audience follow')).toBeChecked()
    const address = await sheet.getByLabel('Audience address').innerText()
    const id = await app.evaluate(async ({ BrowserWindow }, address) => {
      const phone = new BrowserWindow({ show: false, webPreferences: { sandbox: true, backgroundThrottling: false } })
      await phone.loadURL(address)
      return phone.id
    }, address)
    const audience = (expression: string) => app.evaluate(({ BrowserWindow }, { id, expression }) =>
      BrowserWindow.fromId(id)!.webContents.executeJavaScript(expression), { id, expression })
    try {
      await expect.poll(() => audience('window.deck.current.id')).toBe('inlet')
      expect(await audience('document.querySelectorAll("aside.notes, section[data-hidden]").length')).toBe(0)
      await expect(sheet.getByText('2 phones connected')).toBeVisible()
      await sheet.getByRole('button', { name: 'Close' }).click()
      await presenter.getByRole('button', { name: 'Slide 6, Trace the route' }).click()
      await expect.poll(() => audience('window.deck.current.id')).toBe('landmarks')
      await stage.keyboard.press('ArrowRight')
      await expect.poll(() => audience('window.deck.current.step')).toBe(1)
      await audience('Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Stop following").click()')
      await stage.keyboard.press('ArrowRight')
      await expect(presenter.getByText('Step 2 of 3', { exact: true })).toBeVisible()
      expect(await audience('window.deck.current.step')).toBe(1)
      await audience('Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Follow presenter").click()')
      await expect.poll(() => audience('window.deck.current.step')).toBe(2)
      await presenter.getByLabel('Presentation route').selectOption('short-walk')
      await expect.poll(() => audience('document.querySelector("[data-active]").dataset.n')).toBe('4')
      await expect(stage.locator('[data-active]')).toHaveAttribute('data-n', '4')

      await presenter.getByRole('button', { name: 'End', exact: true }).click()
      await expect.poll(() => stage.isClosed() && presenter.isClosed()).toBe(true)
      for (const url of [remote, address]) await expect(fetch(url)).rejects.toThrow()
      await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
    } finally { await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id) }
  } finally { signal.abort() }
})
