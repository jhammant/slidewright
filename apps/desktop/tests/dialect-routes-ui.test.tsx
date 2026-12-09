// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { pageController } from '../src/agent/presentation'
import { describe as inspect } from '../src/agent/inspect'
import { resolveRef } from '../src/agent/dom'
import { loadDialects } from '../src/main/dialects/loader'
import { DeckSession } from '../src/main/session'
import { exportCommands } from '../src/main/features/export'
import { Navigator } from '../src/renderer/components/Navigator'
import { SlidePanel } from '../src/renderer/panels/slide/SlidePanel'
import { FormatPanel } from '../src/renderer/panels/format/FormatPanel'
import { ExportSheet } from '../src/renderer/features/export/ExportSheet'
import { suggestions } from '../src/renderer/features/ask/actions'
import { registry } from '../src/renderer/registry'
import { choose, initial, receive, useEditor } from '../src/renderer/store'
import { routesAvailable } from '../src/shared/routes'
import { defaultOptions } from '../src/shared/export'
import type { PageReport } from '../src/shared/presentation'
import { player, sample } from './fixtures/routes-plugin/index.mjs'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
  shell: { showItemInFolder: vi.fn() } }))

const runtimes = {
  'bundled runtime': () => readFileSync('../../packages/runtime/src/runtime.js', 'utf8'),
  'routes-plugin player': () => '(' + player + ')()'
}

it.each(Object.keys(runtimes) as (keyof typeof runtimes)[])('drives routes, links and Back on the Stage with the %s', name => {
  const html = Object.fromEntries(sections(sample['talk.html']))
  const routes = JSON.parse(sample['cuts.json'])
  history.replaceState(null, '', '/')
  document.body.innerHTML = '<main class="deck">' + Object.values(html).join('\n') + '</main>' +
    '<script id="deck-manifest" type="application/json">' + JSON.stringify({ routes }) + '</script>' +
    '<script id="cuts" type="application/json">' + JSON.stringify(routes) + '</script>'
  const main = document.querySelector('main')!
  const report = vi.fn<(message: PageReport) => void>()
  const routeEvents: unknown[] = []
  main.addEventListener('deck:route', event => routeEvents.push((event as CustomEvent).detail))
  const send = pageController(main, false, report)
  window.eval(runtimes[name]())
  send({ type: 'sync', route: 'brief', revision: 1, source: { order: Object.keys(html), html },
    position: { slideId: 'welcome', index: 0, step: 0, steps: 0 }, blank: false })

  expect(window.deck.count).toBe(4)
  expect(main.querySelector('[data-id=demo]')!.hasAttribute('data-off-route')).toBe(true)
  send({ type: 'next' })
  main.querySelector<HTMLAnchorElement>('[data-id=lamp] a')!.click()
  expect(report.mock.lastCall?.[0]).toMatchObject({ route: 'brief', backTarget: 'lamp', jumpHistory: [{ id: 'lamp', step: 0 }],
    current: { id: 'lens', index: -1, step: 1 } })
  send({ type: 'next' })
  expect(report.mock.lastCall?.[0]).toMatchObject({ route: 'brief', current: { id: 'weather', index: 2 } })
  expect(window.deck.backTarget).toBeUndefined()
  send({ type: 'jump', id: 'lens' })
  main.querySelector<HTMLAnchorElement>('[data-id=lens] a')!.click()
  expect(window.deck.current).toMatchObject({ id: 'weather', index: 2 })
  send({ type: 'route', id: '' })
  expect(report.mock.lastCall?.[0]).toMatchObject({ current: { id: 'weather', index: 3 } })
  expect(window.deck.count).toBe(5)
  expect(main.querySelector<HTMLElement>('[data-id=lens]')!.dataset.n).toBeUndefined()
  send({ type: 'goto', id: 'welcome', step: 0 })
  main.querySelector<HTMLAnchorElement>('[data-id=welcome] a')!.click()
  expect(window.deck.route).toBe('brief')
  expect(routeEvents).toEqual([{ route: 'brief' }, { route: '' }, { route: 'brief' }])
  expect((window.deck as typeof window.deck & { routes: unknown }).routes).toEqual(routes)
  expect(location.search).toBe('?route=brief')
})

function sections(source: string) {
  return source.trim().split('\n').map(section => [/data-id="([^"]+)"/.exec(section)![1]!, section] as const)
}

async function openDeck(plugin: 'routes-plugin' | 'reload-plugin') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sw-dialect-routes-ui-')))
  const dir = join(root, 'deck')
  await mkdir(dir)
  // The control plug-in edits inside each slide's .content wrapper.
  const plain = sample['talk.html'].replace(/(<section[^>]*>)/g, '$1<div class="content">').replace(/<\/section>/g, '</div></section>')
  const files = plugin === 'routes-plugin' ? sample : { 'content.html': plain, 'notes.txt': '' }
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text)
  const { dialects } = await loadDialects([], root, [resolve('tests/fixtures', plugin)], dir)
  const session = await DeckSession.open(dir, { templates: '', dialects,
    changed: deck => useEditor.setState(prev => receive(prev, { deck, recent: [] })) })
  const api = exportCommands(() => ({} as BrowserWindow), () => session, () => {})
  Object.defineProperty(window, 'slidewright', { configurable: true, value: { ...api, on: () => () => {},
    apply: session.apply.bind(session), editRoute: (_id: string, edit: Parameters<DeckSession['editRoute']>[0]) => session.editRoute(edit) } })
  const stage = document.createElement('main')
  stage.className = 'deck'
  stage.innerHTML = useEditor.getState().html.lamp!
  document.body.replaceChildren(stage)
  act(() => {
    choose('lamp')
    const path = plugin === 'routes-plugin' ? [0] : [0, 0]
    useEditor.setState({ element: inspect(resolveRef(stage, { slide: 'lamp', path }) ?? null, stage) })
  })
  return { session, close: async () => { await session.close(); await rm(root, { recursive: true, force: true }) } }
}
afterEach(() => { cleanup(); useEditor.setState(initial) })

it('shows route selects, membership, slide links, export routes and the shorter cut for an opted-in plug-in', async () => {
  const { session, close } = await openDeck('routes-plugin')
  try {
    render(<><Navigator /><SlidePanel /><FormatPanel /><ExportSheet id={session.id} initial={defaultOptions} /></>)
    const route = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Slide route' })
    expect([...route.options].map(o => o.textContent)).toEqual(['All slides', 'Brief tour'])
    expect(screen.getByLabelText('Link to slide…')).toBeTruthy()
    expect(await screen.findByLabelText('Route')).toBeTruthy()

    fireEvent.change(route, { target: { value: 'brief' } })
    await act(async () => {
      fireEvent.click(screen.getAllByRole('checkbox', { name: 'Leave out of this route' })[0]!)
      await session.flush()
    })

    expect(session.doc.slide('lamp')?.excludedRoutes).toEqual(['brief'])
    expect(suggestions({ kind: 'deck' }, false, routesAvailable(useEditor.getState().deck))).toContain('Make a shorter cut…')
    expect(registry().map(c => c.id)).toEqual(expect.arrayContaining(['play-route/', 'play-route/brief']))
  } finally { await close() }
})

it('shows none of the route interface for a plug-in without the routes member', async () => {
  const { session, close } = await openDeck('reload-plugin')
  try {
    render(<><Navigator /><SlidePanel /><FormatPanel /><ExportSheet id={session.id} initial={defaultOptions} /></>)
    await screen.findByText('Choose file…')
    expect(screen.getByText('Position and size')).toBeTruthy()

    expect(screen.queryByRole('combobox', { name: 'Slide route' })).toBeNull()
    expect(screen.queryByText('Manage routes…')).toBeNull()
    expect(screen.queryByLabelText('Link to slide…')).toBeNull()
    expect(screen.queryByLabelText('Route')).toBeNull()
    expect(suggestions({ kind: 'deck' }, false, routesAvailable(useEditor.getState().deck))).not.toContain('Make a shorter cut…')
    expect(registry().some(c => c.id.startsWith('play-route/'))).toBe(false)
  } finally { await close() }
})
