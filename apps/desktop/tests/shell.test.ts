// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { MenuItemConstructorOptions as Item } from 'electron'
import { pathsFromArgs, folderFromUrl } from '../src/main/launch'
import { readRecent, remember } from '../src/main/recents'
import { menuTemplate } from '../src/main/menu'
import { catalog } from '../src/shared/commands'
import { toolbarLayout } from '../src/renderer/components/toolbar-layout'
import { findSlides } from '../src/renderer/components/Find'
import { DeckDoc } from '@slidewright/core'
import type { DeckState } from '../src/shared/ipc'

it('reads Finder URLs and relative or absolute arguments as single paths', () => {
  const path = '/Deck folders/雪 + tide'
  const url = new URL('slidewright://open')
  url.searchParams.set('path', path)
  expect(folderFromUrl(url.href)).toBe(path)
  expect(pathsFromArgs(['--ignored', url.href], '/')).toEqual([path])
  expect(pathsFromArgs(['--', '雪 + tide'], '/Deck folders')).toEqual([path])
  expect(pathsFromArgs([path], '/elsewhere')).toEqual([path])
  expect(pathsFromArgs(['--inspect=0', '/dev/editor', path], '/', '/dev/editor')).toEqual([path])
  expect(pathsFromArgs(['--user-data-dir', '/profile', '--', '-deck'], '/tmp')).toEqual(['/tmp/-deck'])
  for (const invalid of ['https://open?path=/x','slidewright://other?path=/x','slidewright://open?path=relative','slidewright://open?path=%00']) expect(folderFromUrl(invalid)).toBeUndefined()
})
it('migrates path-only recents and keeps the twelve most recently opened decks', () => {
  const old = readRecent(['/decks/one', null, 'invalid', '/decks/one'])
  const decks = Array.from({ length: 14 }, (_, i) => '/decks/' + i).reduce((list, path) => remember(list, path, 'Title', 100), old)
  const next = remember(decks, '/decks/2', 'Renamed', 200)
  expect(old).toEqual([{ path: '/decks/one', title: 'one', opened: 0 }])
  expect(next).toHaveLength(12)
  expect(next[0]).toMatchObject({ path: '/decks/2', title: 'Renamed', opened: 200 })
  expect(next.filter(d => d.path === '/decks/2')).toHaveLength(1)
})
it('hides labels before commands and collapses zoom, insertion and export in order', () => {
  expect(toolbarLayout(1320)).toEqual({ labels: true, hidden: [], history: true })
  expect(toolbarLayout(1000)).toEqual({ labels: false, hidden: [], history: false })
  expect(toolbarLayout(900).hidden).toEqual(['zoom','package'])
  expect(toolbarLayout(800).hidden).toEqual(['zoom','package','text','image','addWithClaude','saveVersion'])
  expect(toolbarLayout(700).hidden).toEqual(['zoom','package','text','image','addWithClaude','saveVersion','export'])
})
it('builds conventional menus with actionable leaves and unique shortcuts', () => {
  const commands = catalog({ deck: null, active: null, selected: [] })
  const template = menuTemplate(commands, [], () => {}, 'darwin', true)
  const keys = new Set<string>()
  function visit(items: Item[]) {
    for (const item of items) {
      if (item.accelerator) { expect(keys.has(item.accelerator)).toBe(false); keys.add(item.accelerator) }
      if (Array.isArray(item.submenu)) visit(item.submenu)
      else if (item.type !== 'separator') expect(item.role || (item.id && item.click)).toBeTruthy()
      expect(item.role).not.toBe('toggleDevTools')
    }
  }
  visit(template)
  expect(template.map(m => m.label)).toEqual(['Slidewright','File','Edit','Insert','Slide','Format','Arrange','View','Present','Claude','Window','Help'])
  expect(commands.find(c => c.id === 'undo')?.enabled).toBe(false)
  expect(commands.find(c => c.id === 'open-deck')?.enabled).toBe(true)
})
it('offers a newer version in the Help menu only when there is one', () => {
  const help = (update?: string) => menuTemplate(catalog({ deck: null, active: null, selected: [] }), [], () => {}, 'darwin', true, update)
    .find(m => m.label === 'Help')!.submenu as Item[]
  expect(help().some(i => i.id === 'update')).toBe(false)
  expect(help('0.2.0').find(i => i.id === 'update')?.label).toBe('Slidewright 0.2.0 Is Available…')
})
it('enables operations for the selection and labels undo with the pending action', () => {
  const deck = { slides: [{ id: 'a', hidden: true, classes: [] }, { id: 'b', hidden: false, classes: [] }], patch: { order: ['a','b'] }, templates: [], undo: 'Move title' } as unknown as DeckState
  const commands = catalog({ deck, active: 'a', selected: ['a'], text: true, editing: false, inspector: true, sorter: true })
  const get = (id: string) => commands.find(c => c.id === id)
  expect(get('undo')).toMatchObject({ enabled: true, label: 'Undo Move title' })
  expect(get('moveUp')?.enabled).toBe(false)
  expect(get('moveDown')?.enabled).toBe(true)
  expect(get('hide')?.label).toBe('Show Slide')
  expect(get('inspector')?.label).toBe('Show Inspector')
  expect(get('presentStart')?.enabled).toBe(true)
  expect(get('presentCurrent')?.enabled).toBe(false)
  expect(get('bold')?.enabled).toBe(false)
  expect(get('bigger')?.enabled).toBe(true)
})
it('finds slide titles and visible text across inline markup, excluding notes and scripts', () => {
  const doc = DeckDoc.parse('<section class="slide" data-id="a"><h1>Salt <em>marsh</em></h1><aside class="notes">Secret</aside></section><section class="slide" data-id="b" data-title="MARSH"><script>Secret</script></section>')
  const slides = doc.slides()
  const html = Object.fromEntries(slides.map(s => [s.id, doc.slideHtml(s.id)]))
  expect(findSlides(slides, html, ' marsh ').map(m => m.slide.id)).toEqual(['a','b'])
  expect(findSlides(slides, html, 'salt marsh')[0]?.snippet).toBe('Salt marsh')
  expect(findSlides(slides, html, 'Secret')).toEqual([])
})

it('pastes the selected subtree with distinct keys and preserves its source formatting', async () => {
  const source = '<section class="slide" data-id="a"><p data-k="title">Notes <em data-k="term">here</em>.</p></section>'
  const deck = DeckDoc.parse(source)
  const { start, end } = deck.element({ slide: 'a', k: 'title' })!.range
  const html = deck.prepareElementPaste(source.slice(start, end), { slide: 'a', path: [] })
  const pasted = deck.apply({ type: 'insertElement', parent: { slide: 'a', path: [] }, index: 1, html }).doc
  expect(pasted.element({ slide: 'a', k: 'title-copy' })?.text).toBe('Notes here.')
  expect(pasted.element({ slide: 'a', k: 'term-copy' })?.tag).toBe('em')
  expect(deck.source).toBe(source)
})

it('keeps Claude menu commands stable and enables them for the active scope', () => {
  const deck = { slides: [{ id: 'a', classes: ['pdf-page'] }, { id: 'b', classes: [] }], templates: [], patch: { order: ['a', 'b'] } } as unknown as DeckState
  const state = { deck, selected: ['a'], active: 'a' }
  const menu = catalog(state).filter(c => c.menu === 'Claude')

  expect(menu.map(c => c.label)).toEqual(['Ask Claude…', 'Show Me Three Options', 'Rebuild this slide as editable', 'Review the Deck',
    'Write Speaker Notes', 'Likely Questions', 'Draw This…', 'Claude Settings…'])
  expect(menu.every(c => c.enabled)).toBe(true)
  expect(catalog({ ...state, active: 'b', selected: ['b'] }).find(c => c.id === 'ask/Rebuild this slide as editable')?.enabled).toBe(false)
  for (const extra of [{ claudeBusy: true }, { modal: true }, { deck: null }]) {
    expect(catalog({ ...state, ...extra }).filter(c => c.menu === 'Claude' && c.enabled).map(c => c.id)).toEqual(['claudeSettings'])
  }
  for (const extra of [{ selected: ['a','b'] }, { scope: 'deck' as const }, { translating: true }]) {
    expect(catalog({ ...state, ...extra }).find(c => c.id === 'ask/Show me three options')?.enabled).toBe(false)
  }
  const shortcuts = Object.fromEntries(catalog(state).map(c => [c.id, c.accelerator]))
  expect(shortcuts).toMatchObject({ presentCurrent: 'CmdOrCtrl+Enter', presentStart: 'CmdOrCtrl+Shift+Enter',
    claude: 'CmdOrCtrl+K', export: 'CmdOrCtrl+Shift+E', settings: 'CmdOrCtrl+,' })
  expect(catalog({ ...state, editing: true }).find(c => c.id === 'presentCurrent')?.accelerator).toBeUndefined()
})
