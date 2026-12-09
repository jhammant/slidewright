import { describe, expect, it } from 'vitest'
import { elapsed, initialState, nextClick, reducePresentation, timerColour } from '../src/shared/presentation-state'
import { presenterKey } from '../src/renderer/features/presenter/keyboard'
import { DeckDoc } from '@slidewright/core'

const source = '<section class="slide" data-id="one"><p data-s="2"></p></section>' +
  '<section class="slide" data-id="hidden" data-hidden></section><section class="slide" data-id="two"></section>'
const slides = DeckDoc.parse(source).slides().filter(s => !s.hidden)
const start = initialState(slides)

describe('the visible presentation order', () => {
  const sequence = [['one', 0], ['one', 1], ['one', 2], ['two', 0]] as const
  it.each(sequence)('previews and enters the next position after %s step %i', (id, step) => {
    const state = reducePresentation(slides, start, { type: 'goto', id, step }, 50)
    const next = sequence[sequence.findIndex(([s, n]) => s === id && n === step) + 1]

    const preview = nextClick(slides, state)
    const advanced = reducePresentation(slides, state, { type: 'next' }, 100)

    if (next) {
      expect(preview).toMatchObject({ slideId: next[0], step: next[1] })
      expect(advanced).toMatchObject(preview!)
      expect(reducePresentation(slides, advanced, { type: 'prev' }, 200)).toMatchObject({ slideId: id, step })
    } else {
      expect(preview).toBeNull()
      expect(advanced).toBe(state)
    }
  })

  it('uses the step count reported by a live runtime for the current slide', () => {
    const live = { ...start, step: 2, steps: 3 }
    expect(nextClick(slides, live)).toEqual({ slideId: 'one', index: 0, step: 3, steps: 3 })
  })

  it('starts at a visible selection, clamps jumps and preserves position under blank', () => {
    const last = reducePresentation(slides, start, { type: 'last' }, 100)
    const blank = reducePresentation(slides, last, { type: 'blank' }, 150)
    expect(blank).toMatchObject({ slideId: 'two', index: 1, blank: true })
    expect(reducePresentation(slides, blank, { type: 'blank' }, 200)).toEqual(last)
    expect(initialState(slides, 'two').slideId).toBe('two')
    expect(initialState(slides, 'hidden').slideId).toBe('one')
    expect(reducePresentation(slides, start, { type: 'goto', id: 'hidden' }, 100)).toBe(start)
    expect(reducePresentation(slides, start, { type: 'prev' }, 100)).toBe(start)
    expect(reducePresentation(slides, last, { type: 'first' }, 200).slideId).toBe('one')
    expect(reducePresentation(slides, last, { type: 'goto', id: 'one', step: 999 }, 200).step).toBe(2)
    expect(nextClick([], initialState([]))).toBeNull()
  })
})

it('starts on the first advance, discounts paused time, and rearms on reset', () => {
  const active = reducePresentation(slides, start, { type: 'next' }, 1000)
  const paused = reducePresentation(slides, active, { type: 'pause' }, 3500)
  const resumed = reducePresentation(slides, paused, { type: 'pause' }, 9000)
  const reset = reducePresentation(slides, resumed, { type: 'reset' }, 10000)

  expect(elapsed(start, 50000)).toBe(0)
  expect(elapsed(paused, 8000)).toBe(2500)
  expect(elapsed(resumed, 9500)).toBe(3000)
  expect(reset).toMatchObject({ slideId: 'one', step: 1, startedAt: null, pausedMs: 0, pausedAt: null })
  expect(elapsed(reducePresentation(slides, reset, { type: 'next' }, 11000), 11100)).toBe(100)
})

it('changes colour at 80 percent and after the target', () => {
  expect([959999, 960000, 1200000, 1200001].map(ms => timerColour(ms, 20))).toEqual(['normal', 'amber', 'amber', 'red'])
  expect(timerColour(9999999, 0)).toBe('normal')
})

it('reads a multi-digit folio, clears the buffer, and ignores out-of-range jumps', () => {
  const long = Array.from({ length: 15 }, (_, i) => ({ id: 'slide-' + (i + 1) }))
  const one = presenterKey('1', '', long)
  const twelve = presenterKey('2', one.digits, long)
  expect(presenterKey('Enter', twelve.digits, long)).toEqual({ digits: '', handled: true, command: { type: 'goto', id: 'slide-12' } })
  expect(presenterKey('Enter', '16', long).command).toBeUndefined()
  expect(presenterKey('Enter', '', long).command).toEqual({ type: 'next' })
  expect(presenterKey('ArrowLeft', '3', long)).toEqual({ digits: '', handled: true, command: { type: 'prev' } })
})
