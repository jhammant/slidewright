import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claudeFeature } from '../src/main/features/claude'
import * as thumbs from '../src/main/thumbs'
import { DeckSession } from '../src/main/session'
import { renderSlides } from '../src/main/features/claude/preview'
import { withRenderRun } from '../src/main/features/claude/render-run'

vi.mock('electron', () => ({ app: { isPackaged: false } }))

let dir: string, deck: DeckSession
const slide = (id: string) => '<section class="slide" data-id="' + id + '"><h2>' + id + '</h2></section>'
const controller = () => new AbortController()
function windowFactory() {
  let destroyed = false
  const win = {
    loadURL: vi.fn(async (_url: string) => {}),
    setContentSize: vi.fn(), isDestroyed: () => destroyed, destroy: vi.fn(() => { destroyed = true }),
    webContents: {
      executeJavaScript: vi.fn(async (_code: string) => false),
      capturePage: vi.fn(async () => ({ isEmpty: () => false, getSize: () => ({ width: 320 }), toPNG: () => Buffer.from('capture') }))
    }
  }
  return { win, create: vi.fn(() => win as unknown as BrowserWindow) }
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sw-check-'))
  await writeFile(join(dir, 'deck.json'), '{"format":"slidewright/1","title":"Field notes"}')
  await writeFile(join(dir, 'slides.html'), slide('first'))
  deck = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
})
afterEach(async () => { await deck.close(); await rm(dir, { recursive: true, force: true }) })

function check(signal: AbortSignal, id = 'first') {
  return renderSlides(deck, { id: 'work', dir, root: dir, base: new Map() }, [id], signal)
}

it('uses one window, patches the added slide, and reloads changed resources before capturing', async () => {
  const { signal } = controller()
  const { win, create } = windowFactory()
  const loads: number[] = []

  await withRenderRun(signal, async () => {
    await check(signal)
    loads.push(win.loadURL.mock.calls.length)
    await writeFile(join(dir, 'slides.html'), slide('first') + slide('second'))
    await check(signal, 'second')
    loads.push(win.loadURL.mock.calls.length)
    await writeFile(join(dir, 'deck.css'), '.slide { color: orange }')
    await check(signal)
    loads.push(win.loadURL.mock.calls.length)
  }, create)

  expect(create).toHaveBeenCalledTimes(1)
  expect(loads).toEqual([1, 1, 2])
  const patch = win.webContents.executeJavaScript.mock.calls.find(([js]) => js.includes('window.deck.refresh()'))![0]
  expect(patch).toContain(JSON.stringify({ order: ['first','second'], html: { second: slide('second') } }))
  expect(win.webContents.capturePage).toHaveBeenCalledTimes(3)
  expect(win.destroy).toHaveBeenCalledTimes(1)
})

it('destroys the window when a check fails', async () => {
  const { signal } = controller()
  const { win, create } = windowFactory()
  win.loadURL.mockRejectedValueOnce(new Error('Load failed'))

  const run = withRenderRun(signal, () => check(signal), create)

  await expect(run).rejects.toThrow('Load failed')
  expect(win.destroy).toHaveBeenCalledTimes(1)
})

it('destroys a busy window immediately on cancellation and skips queued checks', async () => {
  const abort = controller()
  const { win, create } = windowFactory()
  win.loadURL.mockImplementationOnce(async () => {
    abort.abort()
    expect(win.isDestroyed()).toBe(true)
  })

  const run = withRenderRun(abort.signal, () => Promise.all([check(abort.signal), check(abort.signal)]), create)

  await expect(run).rejects.toThrow()
  expect(create).toHaveBeenCalledTimes(1)
  expect(win.loadURL).toHaveBeenCalledTimes(1)
  expect(win.webContents.capturePage).not.toHaveBeenCalled()
  expect(win.destroy).toHaveBeenCalledTimes(1)
})

it('uses one window and one page load through a nine-slide Describe it build', async () => {
  const { win, create } = windowFactory()
  const factory = vi.spyOn(thumbs, 'thumbnailWindow').mockImplementation(create)
  const outline = Array.from({ length: 9 }, (_, i) => ({ title: 'Stop ' + (i + 1), point: 'Observe stop ' + (i + 1), layout: 'body' }))
  const turns = [{ contains: 'Return only a JSON array of slides', summary: JSON.stringify(outline) },
    ...outline.map((s, i) => ({ contains: 'Edit only the placeholder slide slide-' + (i + 1) + '.',
      edits: [{ path: 'slides.html', from: s.point + '</p>', to: s.point + '</p><aside class="notes">Pause here.</aside>' }] }))]
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', JSON.stringify({ turns }))
  const feature = claudeFeature(() => deck, resolve('../../packages'), () => {})

  try {
    const plan = await feature.requests.claudeOutline({ topic: 'Field route', theme: 'default', minutes: 12, audience: '', source: '', files: [] })
    const result = await feature.requests.claudeBuild(plan)

    expect(result).toHaveLength(9)
    expect(result.flatMap(slide => slide.problems)).toEqual([])
    expect(create).toHaveBeenCalledTimes(1)
    expect(win.loadURL).toHaveBeenCalledTimes(1)
    expect(win.destroy).toHaveBeenCalledTimes(1)
    expect(win.webContents.capturePage.mock.calls.length).toBeGreaterThanOrEqual(18)
  } finally {
    await feature.close()
    factory.mockRestore()
    vi.unstubAllEnvs()
  }
})
