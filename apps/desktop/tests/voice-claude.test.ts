import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeckDoc } from '@slidewright/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeBackend } from '../src/main/features/claude/fake'
import { template } from '../src/main/features/claude/prompt'
import { describeNotes, parseOutcomes, parseVoiceNotes } from '../src/main/features/claude/voice-review'
import { actionUnavailable } from '../src/shared/claude'
import type { DeckState } from '../src/shared/ipc'
import type { Pin, VoiceNote } from '../src/shared/voice-review'

const source = '<section class="slide" data-id="intro" data-title="Welcome">\n' +
  '  <h1 data-k="title">Quarterly results</h1>\n  <p class="lead">Revenue grew in every region this year, led by the north.</p>\n' +
  '  <img src="assets/chart.png" alt="Chart">\n</section>\n' +
  '<section class="slide" data-id="next"><h2 data-k="title">Next steps</h2></section>\n'
const doc = DeckDoc.parse(source)
const size = { width: 1920, height: 1080 }
const pin = (n: number, extra: Partial<Pin>): Pin => ({ n, at: 1, slide: 'intro', step: 0, label: 'Heading “Quarterly results”', point: { x: 100, y: 80 }, ...extra })
const notes: VoiceNote[] = [
  { id: 'a', slide: 'intro', text: 'this heading [1] is too long', pins: [pin(1, { ref: { slide: 'intro', k: 'title', path: [0] }, tag: 'h1' })] },
  { id: 'b', slide: 'intro', text: 'swap [2] and [3]', pins: [
    pin(2, { ref: { slide: 'intro', path: [1] }, tag: 'p', label: 'Text “Revenue grew…”', step: 2 }),
    pin(3, { ref: { slide: 'intro', path: [2] }, tag: 'img', label: 'Image' })] },
  { id: 'c', slide: 'next', text: '', pins: [pin(4, { slide: 'next', label: 'Empty area, top right', point: { x: 1700.4, y: 99.6 } })] },
  { id: 'd', slide: 'intro', text: 'and here [5]', pins: [pin(5, { ref: { slide: 'intro', path: [7] }, tag: 'p', label: 'Text' })] }
]

describe('voice review request', () => {
  it('describes each note with its slide, words and how to find every clicked element', () => {
    // Act
    const text = describeNotes(notes, doc, size)

    // Assert
    expect(text).toBe([
      'Note 1 · slide 1 “Welcome” (id intro)', 'Said: this heading [1] is too long', '[1] Heading “Quarterly results” · data-k="title" · step 0', '',
      'Note 2 · slide 1 “Welcome” (id intro)', 'Said: swap [2] and [3]',
      '[2] Text “Revenue grew…” · <p> at position 2 in the slide, opening tag <p class="lead">, starting “Revenue grew in every region this year, led” · step 2',
      '[3] Image · <img> at position 3 in the slide, opening tag <img src="assets/chart.png" alt="Chart"> · step 0', '',
      'Note 3 · slide 2 “Next steps” (id next)', 'Said: (nothing, only clicks)', '[4] Empty area, top right · no element there, point 1700, 100 of 1920 × 1080 · step 0', '',
      'Note 4 · slide 1 “Welcome” (id intro)', 'Said: and here [5]', '[5] Text · the element has changed since the click; use the label and the point 100, 80 of 1920 × 1080 · step 0'
    ].join('\n'))
  })

  it('fills the prompt template with the notes and the reading rules', () => {
    // Act
    const prompt = template('voice-review', { notes: describeNotes(notes.slice(0, 1), doc, size) })

    // Assert
    expect(prompt).toMatch(/^These are notes from a voice review\./)
    expect(prompt).toContain('the later instruction wins')
    expect(prompt).toContain('Never guess')
    expect(prompt.trimEnd().endsWith('[1] Heading “Quarterly results” · data-k="title" · step 0')).toBe(true)
  })

  it('accepts only well-formed notes from the renderer', () => {
    expect(parseVoiceNotes(JSON.stringify({ notes }))).toHaveLength(4)
    expect(() => parseVoiceNotes(JSON.stringify({ notes: [] }))).toThrow('Add a note before asking for changes.')
    expect(() => parseVoiceNotes('make it blue')).toThrow('Add a note')
  })

  it('reads one outcome line per note, and keeps notes Claude did not mention', () => {
    // Arrange
    const summary = 'I shortened the heading.\n**Note 1:** done\nNote 2: skipped - unclear which image\n- Note 3: Done'

    // Act
    const outcomes = parseOutcomes(summary, notes)

    // Assert
    expect(outcomes).toEqual([
      { note: 'a', done: true, reason: '' }, { note: 'b', done: false, reason: 'unclear which image' },
      { note: 'c', done: true, reason: '' }, { note: 'd', done: false, reason: 'Claude did not report on this note.' }])
  })

  it('is unavailable where Claude cannot make a working copy', () => {
    // Arrange
    const deck = { slides: [], dialect: { copy: false } } as unknown as DeckState

    // Act / Assert
    expect(actionUnavailable(deck, { kind: 'deck' }, 'voice-review')).toBe('This dialect cannot make a Claude working copy.')
  })
})

describe('fake backend voice review', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'sw-voice-fake-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('edits each keyed text element that was pinned and reports every note', async () => {
    // Arrange
    await writeFile(join(dir, 'slides.html'), source)
    const prompt = template('voice-review', { notes: describeNotes(notes.slice(0, 3), doc, size) })
    const backend = new FakeBackend([], [{ contains: 'unrelated request' }])

    // Act
    const result = await backend.run({ cwd: dir, prompt, model: '', system: '', scope: { kind: 'deck' }, images: [], conversation: { history: [] } },
      () => {}, new AbortController().signal)

    // Assert
    expect(await readFile(join(dir, 'slides.html'), 'utf8')).toBe(source.replace('<h1 data-k="title">', '<h1 data-k="title">Revised: '))
    expect(parseOutcomes(result.summary, notes.slice(0, 3)).map(o => o.done)).toEqual([true, false, false])
  })
})
