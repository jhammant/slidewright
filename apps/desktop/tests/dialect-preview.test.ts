import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, expect, it } from 'vitest'
import { nodeFiles } from '@slidewright/core/node'
import { revealjs } from '../src/main/dialects/revealjs'
import { memoryFiles } from '../src/main/dialects/files'

let win: Window | undefined
afterEach(async () => { await win?.happyDOM.close() })
async function player(fixture: string) {
  const path = resolve('tests/fixtures', fixture)
  const adapter = await revealjs.open(nodeFiles(path), { path })
  const source = await adapter.slides.read()
  let page = await adapter.page('edit', { source, baseUrl: '/', runtimeUrl: '/__runtime/' })
  const standIn = await readFile(resolve('tests/fixtures/reveal-flat/reveal-test-stand-in.js'), 'utf8')
  const script = '<script>' + standIn + '</script>'
  if (page.includes('<script src="reveal-test-stand-in.js"></script>')) page = page.replace('<script src="reveal-test-stand-in.js"></script>', () => script)
  else page = page.replace('<script data-mode=', () => script + '<script data-mode=')
  win = new Window({ url: 'https://example.test/', settings: { enableJavaScriptEvaluation: true,
    suppressInsecureJavaScriptEnvironmentWarning: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } })
  win.document.write(page)
  await win.happyDOM.waitUntilComplete()
  const runtime: typeof window.deck = win.eval('window.deck')
  return { runtime, win, adapter, source }
}

it('drives grouped fragments in the author runtime and reports navigation events', async () => {
  const { runtime, win } = await player('reveal-flat')
  const events: string[] = []
  win.document.addEventListener('deck:step', () => events.push(runtime.current.id))

  runtime.goto(1, 1)

  expect(runtime.count).toBe(2)
  expect(runtime.current).toMatchObject({ index: 1, step: 1, steps: 2 })
  expect(win.document.querySelectorAll('.fragment.visible')).toHaveLength(2)
  runtime.next()
  expect(win.document.querySelectorAll('.fragment.visible')).toHaveLength(3)
  runtime.prev()
  expect(events.length).toBeGreaterThan(0)
  expect(win.document.querySelector('[data-active]')?.getAttribute('data-step')).toBe('1')
})

it('maps vertical navigation and the first member’s notes to a single horizontal group', async () => {
  const { runtime, win, adapter, source } = await player('reveal-stack')
  runtime.goto('route', 1)

  expect(win.eval('Reveal.getIndices()')).toEqual({ h: 0, v: 1, f: -1 })
  expect(runtime.current).toEqual({ id: 'route', index: 0, step: 1, steps: 2 })
  runtime.next()
  expect(win.eval('Reveal.getIndices()')).toEqual({ h: 0, v: 1, f: 0 })
  runtime.next()
  expect(runtime.current.id).toBe('camp')
  expect(await adapter.notes?.read('route', source)).toBe('Bring a map.')
})

it('shares a standalone page that drives the author runtime with clicks and keys', async () => {
  const folder = resolve('tests/fixtures/reveal-flat')
  const raw = await readFile(resolve(folder, 'index.html'), 'utf8')
  const standIn = await readFile(resolve(folder, 'reveal-test-stand-in.js'), 'utf8')
  const html = raw.replace('<script src="reveal-test-stand-in.js"></script>', () => '<script>' + standIn + '</script>')
  const adapter = await revealjs.open(memoryFiles(new Map([['index.html', Buffer.from(html)]])), { path: folder })
  const page = await adapter.exportHtml!({ stripNotes: true })
  win = new Window({ url: 'https://example.test/', settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } })
  win.document.write(page)
  await win.happyDOM.waitUntilComplete()
  const runtime: typeof window.deck = win.eval('window.deck')

  win.document.querySelector('h1')!.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
  win.document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

  expect(win.document.querySelector('aside.notes')).toBeNull()
  expect(runtime.current).toMatchObject({ index: 1, step: 1 })
  runtime.setMode('edit')
  win.document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  expect(runtime.current.step).toBe(1)
})
