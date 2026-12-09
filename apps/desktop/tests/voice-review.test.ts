import { describe, expect, it } from 'vitest'
import {
  addPin, areaLabel, buildNotes, deleteNote, editNote, elementLabel, mergeNote, newSession, notesMarkdown, removePin,
  removeSessionPin, type Pin, type Utterance, type VoiceSession
} from '../src/shared/voice-review'

const words = (start: number, text: string, gap = 0.4): Utterance => {
  const list = text.split(' ').map((t, i) => ({ text: t, start: start + i * gap, end: start + i * gap + 0.3 }))
  return { text, start, end: list.at(-1)!.end, words: list }
}
const typed = (start: number, end: number, text: string): Utterance => ({ text, start, end, words: [{ text, start, end }], typed: true })
const pin = (at: number, slide = 'intro', extra: Partial<Pin> = {}): Omit<Pin, 'n'> =>
  ({ at, slide, step: 0, label: 'Heading “Hello”', point: { x: 10, y: 20 }, ref: { slide, path: [0], k: 'title' }, ...extra })
function session(utterances: Utterance[], pins: Omit<Pin, 'n'>[] = [], visits = [{ at: 0, slide: 'intro', step: 0 }]): VoiceSession {
  return pins.reduce(addPin, { ...newSession(1_000_000), utterances, visits })
}
const texts = (s: VoiceSession) => buildNotes(s).map(n => [n.slide, n.text])

describe('buildNotes', () => {
  it('joins words spoken on one slide without a long pause into one note', () => {
    // Arrange
    const s = session([words(1, 'this heading'), words(2, 'is too long')])

    // Act
    const notes = buildNotes(s)

    // Assert
    expect(notes).toEqual([{ id: expect.stringMatching(/^note-/), slide: 'intro', text: 'this heading is too long', pins: [] }])
  })

  it('starts a new note after a silence of 2.5 s or more', () => {
    // Arrange: "a b" ends at 1.7; "c" starts 2.5 s later, "d" 2.4 s after "c" ends.
    const s = session([words(1, 'a b'), words(4.2, 'c'), words(6.9, 'd')])

    // Act / Assert
    expect(texts(s)).toEqual([['intro', 'a b'], ['intro', 'c d']])
  })

  it('assigns each word to the slide showing when it started, splitting mid-sentence', () => {
    // Arrange: the slide changes at 1.9 s, after "make" and "this" started.
    const s = session([words(1, 'make this bigger please')], [],
      [{ at: 0, slide: 'intro', step: 0 }, { at: 1.9, slide: 'chart', step: 0 }])

    // Act / Assert
    expect(texts(s)).toEqual([['intro', 'make this bigger'], ['chart', 'please']])
  })

  it('starts a new note when the speaker leaves a slide and comes back', () => {
    // Arrange
    const visits = [{ at: 0, slide: 'intro', step: 0 }, { at: 2, slide: 'chart', step: 0 }, { at: 2.5, slide: 'intro', step: 0 }]
    const s = session([words(1, 'one'), words(3, 'two')], [], visits)

    // Act / Assert
    expect(texts(s)).toEqual([['intro', 'one'], ['intro', 'two']])
  })

  it('keeps one note across a step change on the same slide', () => {
    // Arrange
    const s = session([words(1, 'one two three')], [], [{ at: 0, slide: 'intro', step: 0 }, { at: 1.5, slide: 'intro', step: 1 }])

    // Act / Assert
    expect(texts(s)).toEqual([['intro', 'one two three']])
  })

  it('places a marker after the last word that ended at or before the click', () => {
    // Arrange: words end at 1.3, 1.7, 2.1; clicks at 1.3 (exactly at an end), 1.5 (mid word) and 1.75 (between words).
    const s = session([words(1, 'move this here')], [pin(1.3), pin(1.5), pin(1.75)])

    // Act
    const [note] = buildNotes(s)

    // Assert
    expect(note!.text).toBe('move [1] [2] this [3] here')
  })

  it('places a marker before the first word when the click precedes every word', () => {
    // Arrange: within the note's span but before any word ended.
    const s = session([words(1, 'this one')], [pin(1.1)])

    // Act / Assert
    expect(buildNotes(s)[0]!.text).toBe('[1] this one')
  })

  it('puts markers in click order when several share one gap', () => {
    // Arrange
    const s = session([words(1, 'swap these two')], [pin(1.8), pin(1.9), pin(1.95)])

    // Act / Assert
    expect(buildNotes(s)[0]!.text).toBe('swap these [1] [2] [3] two')
  })

  it('attaches a pin made during silence to the note spoken on that slide in the next 4 s', () => {
    // Arrange: an earlier note ends at 1.3; the click at 5 comes 3.9 s before the next note.
    const s = session([words(1, 'first'), words(8.9, 'make this red')], [pin(5)])

    // Act
    const notes = buildNotes(s)

    // Assert
    expect(notes.map(n => n.text)).toEqual(['first', '[1] make this red'])
    expect(notes[1]!.pins.map(p => p.n)).toEqual([1])
  })

  it('falls back to the previous note on that slide when nothing is said within 4 s', () => {
    // Arrange
    const s = session([words(1, 'first'), words(9.5, 'later')], [pin(5)])

    // Act / Assert
    expect(buildNotes(s).map(n => n.text)).toEqual(['first [1]', 'later'])
  })

  it('ignores notes on other slides when attaching a silent pin', () => {
    // Arrange: the next speech is on another slide, and nothing was said on "chart" before.
    const visits = [{ at: 0, slide: 'intro', step: 0 }, { at: 3, slide: 'chart', step: 0 }, { at: 5, slide: 'intro', step: 0 }]
    const s = session([words(1, 'hello'), words(5.5, 'again')], [pin(4, 'chart', { ref: undefined, label: 'Empty area, centre' })], visits)

    // Act
    const notes = buildNotes(s)

    // Assert
    expect(notes.map(n => [n.slide, n.text, n.pins.map(p => p.n)])).toEqual([
      ['intro', 'hello', []], ['chart', '', [1]], ['intro', 'again', []]])
  })

  it('makes a pin with no speech its own note with empty text', () => {
    // Arrange
    const s = session([], [pin(2)])

    // Act / Assert
    expect(buildNotes(s)).toEqual([{ id: expect.any(String), slide: 'intro', text: '', pins: [expect.objectContaining({ n: 1 })] }])
  })

  it('makes every typed note its own note and lets it carry clicks made while typing', () => {
    // Arrange: speech, then typing from 3 s to 9 s with a click at 2.9 just before typing began.
    const s = session([words(1, 'too busy'), typed(3, 9, 'use the brand blue'), words(9.5, 'and smaller')], [pin(2.9)])

    // Act / Assert
    expect(texts(s)).toEqual([['intro', 'too busy'], ['intro', '[1] use the brand blue'], ['intro', 'and smaller']])
  })

  it('uses the final text when the helper gave no word timings', () => {
    // Arrange
    const s = session([{ text: 'trailing words', start: 1, end: 2, words: [] }], [pin(2.5)])

    // Act / Assert
    expect(buildNotes(s)[0]!.text).toBe('trailing words [1]')
  })

  it('puts saved notes first and gives new notes ids that do not collide with them', () => {
    // Arrange
    const first = session([words(1, 'one')])
    const saved = buildNotes(first)
    const next = { ...first, saved, utterances: [words(1, 'one again')] }

    // Act
    const notes = buildNotes(next)

    // Assert
    expect(notes.map(n => n.text)).toEqual(['one', 'one again'])
    expect(new Set(notes.map(n => n.id)).size).toBe(2)
  })

  it('numbers pins across the session and never reuses a number after a removal', () => {
    // Arrange
    let s = session([words(1, 'a b c')], [pin(1.3), pin(1.7)])

    // Act
    s = removeSessionPin(s, 2)
    s = addPin(s, pin(2.1))

    // Assert
    expect(s.pins.map(p => p.n)).toEqual([1, 3])
    expect(buildNotes(s)[0]!.text).toBe('a [1] b c [3]')
  })
})

describe('editing notes', () => {
  const notes = () => buildNotes(session([words(1, 'make this bigger'), words(5, 'and this'), words(9, 'other')],
    [pin(1.5), pin(5.5), pin(5.6)], [{ at: 0, slide: 'intro', step: 0 }, { at: 8, slide: 'chart', step: 0 }]))

  it('changes the text and drops pins whose marker was removed', () => {
    // Arrange
    const [first] = notes()

    // Act
    const [edited] = editNote(notes(), first!.id, 'make it bigger')

    // Assert
    expect(edited).toMatchObject({ text: 'make it bigger', pins: [] })
  })

  it('keeps pins whose marker remains after an edit', () => {
    // Arrange
    const second = notes()[1]!

    // Act
    const edited = editNote(notes(), second.id, 'and [3] this, not [2]')[1]!

    // Assert
    expect(edited.pins.map(p => p.n)).toEqual([2, 3])
  })

  it('removes a pin and its marker without leaving double spaces', () => {
    // Act
    const result = removePin(notes(), 2)

    // Assert
    expect(result[1]).toMatchObject({ text: 'and [3] this' })
    expect(result[1]!.pins.map(p => p.n)).toEqual([3])
    expect(removePin([{ id: 'a', slide: 'intro', text: 'this [4] .', pins: [{ ...pin(1), n: 4 } as Pin] }], 4)[0]!.text).toBe('this.')
  })

  it('deletes a note', () => {
    // Arrange
    const list = notes()

    // Act / Assert
    expect(deleteNote(list, list[0]!.id).map(n => n.text)).toEqual(['and [2] [3] this', 'other'])
  })

  it('merges a note into the previous note on the same slide', () => {
    // Arrange
    const list = notes()

    // Act
    const merged = mergeNote(list, list[1]!.id)

    // Assert
    expect(merged.map(n => n.text)).toEqual(['make [1] this bigger and [2] [3] this', 'other'])
    expect(merged[0]!.pins.map(p => p.n)).toEqual([1, 2, 3])
  })

  it('does not merge across slides or the first note', () => {
    // Arrange
    const list = notes()

    // Act / Assert
    expect(mergeNote(list, list[2]!.id)).toBe(list)
    expect(mergeNote(list, list[0]!.id)).toBe(list)
  })
})

describe('labels', () => {
  it('names elements with their first words', () => {
    expect(elementLabel({ tag: 'h1', text: '  Quarterly\n results ' })).toBe('Heading “Quarterly results”')
    expect(elementLabel({ tag: 'img', text: '' })).toBe('Image')
    expect(elementLabel({ tag: 'div', text: '', image: true })).toBe('Image')
    expect(elementLabel({ tag: 'div', text: '' })).toBe('Box')
    expect(elementLabel({ tag: 'p', text: 'x'.repeat(60) })).toBe('Text “' + 'x'.repeat(39) + '…”')
  })

  it('names an empty area by its third of the slide', () => {
    const size = { width: 1920, height: 1080 }
    expect(areaLabel({ x: 1800, y: 50 }, size)).toBe('Empty area, top right')
    expect(areaLabel({ x: 960, y: 540 }, size)).toBe('Empty area, centre')
    expect(areaLabel({ x: 10, y: 540 }, size)).toBe('Empty area, left')
    expect(areaLabel({ x: 960, y: 1080 }, size)).toBe('Empty area, bottom centre')
  })
})

describe('notesMarkdown', () => {
  it('lists notes per slide in deck order with every pin and where it is', () => {
    // Arrange
    const deck = { slides: [{ id: 'intro', index: 0, title: 'Welcome' }, { id: 'chart', index: 1, title: 'Results' }] }
    const notes = [
      { id: 'b', slide: 'chart', text: 'swap [2] and [3]', pins: [
        { ...pin(1, 'chart', { label: 'Image', tag: 'img', ref: { slide: 'chart', path: [2, 0] } }), n: 2, step: 1 },
        { ...pin(1, 'chart', { label: 'Empty area, top right', ref: undefined, point: { x: 1700.4, y: 80.6 } }), n: 3 }] },
      { id: 'a', slide: 'intro', text: 'shorter [1]', pins: [{ ...pin(1), n: 1 }] },
      { id: 'c', slide: 'gone', text: '', pins: [] }
    ]

    // Act
    const markdown = notesMarkdown(notes, deck)

    // Assert
    expect(markdown).toBe([
      '## Slide 1 · Welcome (intro)', '', '- shorter [1]', '  - [1] Heading “Hello” · data-k="title"', '',
      '## Slide 2 · Results (chart)', '', '- swap [2] and [3]', '  - [2] Image · img at position 3.1 in the slide · step 1',
      '  - [3] Empty area, top right · point 1700, 81', '',
      '## Removed slide (gone)', '', '- (no words)', ''].join('\n'))
  })
})

describe('editing a pin-only note', () => {
  it('keeps the pin when words are typed into it', () => {
    // Arrange
    const notes = buildNotes(session([], [pin(2)]))

    // Act
    const [edited] = editNote(notes, notes[0]!.id, 'make this blue')

    // Assert
    expect(edited).toMatchObject({ text: 'make this blue', pins: [expect.objectContaining({ n: 1 })] })
  })
})
