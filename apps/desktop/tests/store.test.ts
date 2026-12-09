import { expect, it } from 'vitest'
import { DeckDoc, parseManifest } from '@slidewright/core'
import type { AppState } from '../src/shared/ipc'
import { initial, receive, selection } from '../src/renderer/store'

function state(ids: string[], revision = 1, changed = ids, session = 'session'): AppState {
  const doc = DeckDoc.parse(ids.map(id => '<section class="slide" data-id="' + id + '"></section>').join('\n'))
  return { recent: [], deck: { id: session, revision, manifest: parseManifest('{"format":"slidewright/1","title":"Test"}'),
    reload: 0, slides: doc.slides(), issues: [], templates: [], undo: null, redo: null, thumbs: {},
    patch: { order: ids, html: Object.fromEntries(changed.map(id => [id, doc.slideHtml(id)])) } } }
}

it('merges partial HTML and chooses a neighbour after deletion', () => {
  const initialDeck = receive(initial, state(['a','b','c']))
  const editing = { ...initialDeck, ...selection(initialDeck, 'b') }

  const next = receive(editing, state(['a','c'], 2, []))

  expect(next.active).toBe('c')
  expect(next.selected).toEqual(['c'])
  expect(Object.keys(next.html)).toEqual(['a','c'])
})

it('keeps a range anchor and supports command-click selection', () => {
  const s = receive(initial, state(['a','b','c','d']))
  const range = { ...s, ...selection(s, 'c', true) }

  expect(range.selected).toEqual(['a','b','c'])
  expect(selection(range, 'b', false, true).selected).toEqual(['a','c'])
  expect(selection(range, 'b', true).selected).toEqual(['a','b'])
})

it('ignores stale updates and resets view state for a new session', () => {
  const s = { ...receive(initial, state(['a','b'], 2)), sorter: true, step: 3 }

  expect(receive(s, state(['a'], 1))).toBe(s)
  const next = receive(s, state(['x'], 1, ['x'], 'another'))
  expect(next.sorter).toBe(false)
  expect(next.step).toBe(0)
  expect(Object.keys(next.html)).toEqual(['x'])
})

it('lets the last selected slide be cleared while the current slide stays on stage', () => {
  const s = receive(initial, state(['a','b']))
  const cleared = { ...s, ...selection(s, 'a', false, true) }
  expect(cleared.active).toBe('a')
  expect(cleared.selected).toEqual([])
  expect(receive(cleared, { deck: s.deck, recent: [] }).selected).toEqual([])
})
