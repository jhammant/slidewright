import { expect, it } from 'vitest'
import { DeckDoc, parseManifest } from '@slidewright/core'
import type { AppState } from '../src/shared/ipc'
import { atStep, initial, nextStep, previewStep, previousStep, receive, selection, shownStep } from '../src/renderer/store'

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
  const s = { ...receive(initial, state(['a','b'], 2)), sorter: true, step: 3, allSteps: false }

  expect(receive(s, state(['a'], 1))).toBe(s)
  const next = receive(s, state(['x'], 1, ['x'], 'another'))
  expect(next.sorter).toBe(false)
  expect(next.step).toBe(0)
  expect(next.allSteps).toBe(true)
  expect(Object.keys(next.html)).toEqual(['x'])
})

it('lets the last selected slide be cleared while the current slide stays on stage', () => {
  const s = receive(initial, state(['a','b']))
  const cleared = { ...s, ...selection(s, 'a', false, true) }
  expect(cleared.active).toBe('a')
  expect(cleared.selected).toEqual([])
  expect(receive(cleared, { deck: s.deck, recent: [] }).selected).toEqual([])
})

function stepped(ids: string[], steps: number, revision = 1): AppState {
  const doc = DeckDoc.parse(ids.map(id => '<section class="slide" data-id="' + id + '">' +
    Array.from({ length: steps }, (_, n) => '<p data-s="' + (n + 1) + '">' + n + '</p>').join('') + '</section>').join('\n'))
  const base = state(ids, revision)
  return { ...base, deck: { ...base.deck!, slides: doc.slides(), patch: { order: ids, html: Object.fromEntries(ids.map(id => [id, doc.slideHtml(id)])) } } }
}

it('shows every slide whole by default, as PowerPoint does, and again after moving to another slide', () => {
  const s = receive(initial, stepped(['a','b'], 3))
  expect(s.allSteps).toBe(true)
  expect(shownStep(s)).toBe(3)

  const previewing = { ...s, ...atStep(s, 1) }
  expect(previewing).toMatchObject({ allSteps: false, step: 1 })
  // An edit on the same slide keeps the preview where it is.
  expect(receive(previewing, stepped(['a','b'], 3, 2))).toMatchObject({ allSteps: false, step: 1 })

  const moved = { ...previewing, ...selection(previewing, 'b') }
  expect(moved).toMatchObject({ active: 'b', allSteps: true, step: 0 })
  const back = { ...moved, ...selection(moved, 'a') }
  expect(back.allSteps).toBe(true)
})

it('steps back from the whole slide through its builds and returns to it after the last click', () => {
  let s = receive(initial, stepped(['a'], 3))
  const walk: (number | 'all')[] = []
  for (let i = 0; i < 4; i++) { s = { ...s, ...previousStep(s) }; walk.push(s.allSteps ? 'all' : s.step) }
  expect(walk).toEqual([2, 1, 0, 0])
  expect(previousStep(s)).toEqual({})
  walk.length = 0
  // Forward reaches the last click on its own, so cues that hide on it are seen hidden, then the whole slide.
  for (let i = 0; i < 5; i++) { s = { ...s, ...nextStep(s) }; walk.push(s.allSteps ? 'all' : s.step) }
  expect(walk).toEqual([1, 2, 3, 'all', 'all'])
  expect(nextStep(s)).toEqual({})
  expect(previewStep(s, 3)).toEqual({ allSteps: false, step: 3 })
  // A voice pin on the last step opens whole, so the element it points at is on the slide.
  expect(atStep(s, 3)).toMatchObject({ allSteps: true })
  expect(atStep(s, 1)).toEqual({ allSteps: false, step: 1 })
})

it('keeps a slide without click steps whole, so steps added to it later show at once', () => {
  const s = receive(initial, stepped(['a'], 0))
  expect(previousStep(s)).toEqual({})
  expect(previewStep(s, 0)).toMatchObject({ allSteps: true })
  expect(shownStep(s)).toBe(0)
  // Removing the last build during a preview ends the preview.
  const previewing = { ...receive(initial, stepped(['a'], 2)), allSteps: false, step: 1 }
  expect(receive(previewing, stepped(['a'], 0, 2))).toMatchObject({ allSteps: true })
})
