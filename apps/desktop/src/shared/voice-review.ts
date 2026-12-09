import type { ElementRef, SlideInfo } from '@slidewright/core'

/** Times are seconds from audio time zero of the review. */
export interface Word { text: string; start: number; end: number }
export interface Utterance extends Word { words: Word[]; typed?: boolean }
export interface Visit { at: number; slide: string; step: number }
export interface Point { x: number; y: number }
export interface Pin extends Visit {
  n: number
  /** The element clicked. Absent for a click on empty slide area. */
  ref?: ElementRef
  /** The clicked element's tag, used to describe where it is when it has no data-k. */
  tag?: string
  label: string
  /** The click in slide design coordinates. */
  point: Point
}
export interface VoiceNote { id: string; slide: string; text: string; pins: Pin[] }
export interface VoiceSession {
  /** Unix epoch milliseconds at audio time zero. */
  origin: number
  nextPin: number
  /** Notes from earlier recording segments, edited or not. Talking again appends after them. */
  saved: VoiceNote[]
  visits: Visit[]
  utterances: Utterance[]
  pins: Pin[]
}

const silenceSplit = 2.5
const pinLookahead = 4

export function newSession(origin: number): VoiceSession {
  return { origin, nextPin: 1, saved: [], visits: [], utterances: [], pins: [] }
}

export function addPin(session: VoiceSession, pin: Omit<Pin, 'n'>): VoiceSession {
  return { ...session, nextPin: session.nextPin + 1, pins: [...session.pins, { ...pin, n: session.nextPin }] }
}

interface Group { slide: string; start: number; end: number; words: Word[]; pins: Pin[]; typed: boolean }

function slideAt(visits: Visit[], at: number) {
  let index = 0
  while (index + 1 < visits.length && visits[index + 1]!.at <= at) index++
  return index
}

function groupWords(session: VoiceSession) {
  const visits = [...session.visits].sort((a, b) => a.at - b.at)
  // A visit to another slide ends the note, even when the speaker comes back to the same slide.
  const stretch: number[] = []
  visits.forEach((visit, i) => stretch.push(i && visit.slide !== visits[i - 1]!.slide ? stretch[i - 1]! + 1 : stretch[i - 1] ?? 0))
  const words = session.utterances.flatMap(u => (u.words.length && !u.typed ? u.words : [u])
    .map(w => ({ word: { text: w.text.trim(), start: w.start, end: w.end }, typed: !!u.typed })))
    .filter(w => w.word.text).sort((a, b) => a.word.start - b.word.start)
  const groups: Group[] = []
  let last: { stretch: number; end: number; typed: boolean } | undefined
  for (const { word, typed } of words) {
    const index = slideAt(visits, word.start)
    const visit = visits[index]
    if (!visit) continue
    // Enter ends a typed note, so typing always makes a note of its own.
    if (!last || typed || last.typed || stretch[index] !== last.stretch || word.start - last.end >= silenceSplit) {
      groups.push({ slide: visit.slide, start: word.start, end: word.end, words: [], pins: [], typed })
    }
    const group = groups.at(-1)!
    group.words.push(word)
    group.end = Math.max(group.end, word.end)
    last = { stretch: stretch[index]!, end: group.end, typed }
  }
  return groups
}

function attach(groups: Group[], pin: Pin) {
  const here = groups.filter(g => g.slide === pin.slide && g.words.length)
  const during = here.find(g => g.start <= pin.at && pin.at <= g.end)
  const next = here.find(g => g.start > pin.at && g.start - pin.at <= pinLookahead)
  const previous = here.filter(g => g.end < pin.at).at(-1)
  const group = during ?? next ?? previous
  if (group) group.pins.push(pin)
  else groups.push({ slide: pin.slide, start: pin.at, end: pin.at, words: [], pins: [pin], typed: false })
}

function noteText({ words, pins }: Group) {
  if (!words.length) return ''
  const gaps = new Map<number, string[]>()
  for (const pin of [...pins].sort((a, b) => a.n - b.n)) {
    // The marker follows the last word already spoken when the click happened.
    const after = words.reduce((count, word, i) => word.end <= pin.at ? i + 1 : count, 0)
    gaps.set(after, [...gaps.get(after) ?? [], '[' + pin.n + ']'])
  }
  return [...gaps.get(0) ?? [], ...words.flatMap((word, i) => [word.text, ...gaps.get(i + 1) ?? []])].join(' ')
}

/** Ordered notes: the saved ones first, then the ones formed since talking last started. */
export function buildNotes(session: VoiceSession): VoiceNote[] {
  const groups = groupWords(session)
  for (const pin of [...session.pins].sort((a, b) => a.n - b.n)) attach(groups, pin)
  const used = new Set(session.saved.map(n => n.id))
  const fresh = groups.sort((a, b) => a.start - b.start).map(group => {
    let id = 'note-' + Math.round(session.origin + group.start * 1000).toString(36)
    for (let i = 2; used.has(id); i++) id = id.replace(/~\d+$/, '') + '~' + i
    used.add(id)
    return { id, slide: group.slide, text: noteText(group), pins: [...group.pins].sort((a, b) => a.n - b.n) }
  })
  return [...session.saved, ...fresh]
}

const marker = (n: number) => '[' + n + ']'
const tidy = (text: string) => text.replace(/[ \t]{2,}/g, ' ').replace(/ ([,.;:!?])/g, '$1').trim()

/** A pin whose marker the edit removed is dropped. A pin-only note has no marker to remove. */
export function editNote(notes: VoiceNote[], id: string, text: string) {
  const kept = (before: string, p: Pin) => text.includes(marker(p.n)) || !before.includes(marker(p.n))
  return notes.map(n => n.id === id ? { ...n, text, pins: n.pins.filter(p => kept(n.text, p)) } : n)
}

export function removePin(notes: VoiceNote[], n: number) {
  return notes.map(note => note.pins.some(p => p.n === n)
    ? { ...note, pins: note.pins.filter(p => p.n !== n), text: tidy(note.text.replaceAll(marker(n), '')) } : note)
}

export function removeSessionPin(session: VoiceSession, n: number): VoiceSession {
  return { ...session, saved: removePin(session.saved, n), pins: session.pins.filter(p => p.n !== n) }
}

export function deleteNote(notes: VoiceNote[], id: string) { return notes.filter(n => n.id !== id) }

export function mergeNote(notes: VoiceNote[], id: string) {
  const index = notes.findIndex(n => n.id === id)
  const note = notes[index]
  const previous = note && notes.slice(0, index).filter(n => n.slide === note.slide).at(-1)
  if (!note || !previous) return notes
  return deleteNote(notes, id).map(n => n === previous
    ? { ...n, text: [n.text, note.text].filter(Boolean).join(' '), pins: [...n.pins, ...note.pins] } : n)
}

/** Every pin in the notes, whether they were checkpointed or are still forming. */
export function sessionPins(session: VoiceSession) {
  return [...session.saved.flatMap(n => n.pins), ...session.pins]
}

const kinds: Record<string, string> = { h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading',
  p: 'Text', img: 'Image', picture: 'Image', video: 'Video', svg: 'Drawing', ul: 'List', ol: 'List', li: 'List item',
  table: 'Table', a: 'Link', figure: 'Figure', figcaption: 'Caption', blockquote: 'Quote', button: 'Button', code: 'Code', pre: 'Code' }

/** A short human description of a clicked element, such as Heading “Quarterly results”. */
export function elementLabel({ tag, text, image }: { tag: string; text: string; image?: boolean }) {
  const kind = kinds[tag] ?? (image ? 'Image' : 'Box')
  const words = text.replace(/\s+/g, ' ').trim()
  if (!words || kind === 'Image' || kind === 'Video') return kind
  return kind + ' “' + (words.length > 40 ? words.slice(0, 39).trimEnd() + '…' : words) + '”'
}

export function areaLabel(point: Point, size: { width: number; height: number }) {
  const third = (value: number, extent: number) => Math.min(2, Math.max(0, Math.floor(3 * value / extent)))
  const row = ['top', 'middle', 'bottom'][third(point.y, size.height)]!
  const column = ['left', 'centre', 'right'][third(point.x, size.width)]!
  return 'Empty area, ' + (row === 'middle' && column === 'centre' ? 'centre' : row === 'middle' ? column : row + ' ' + column)
}

export type DeckSlides = { slides: Pick<SlideInfo, 'id' | 'index' | 'title'>[] }

export function slideHeading(slide: string, deck: DeckSlides) {
  const info = deck.slides.find(s => s.id === slide)
  return info ? 'Slide ' + (info.index + 1) + ' · ' + info.title + ' (' + slide + ')' : 'Removed slide (' + slide + ')'
}

function pinLocation(pin: Pin) {
  if (pin.ref?.k !== undefined) return 'data-k="' + pin.ref.k + '"'
  if (pin.ref) return (pin.tag ?? 'element') + ' at position ' + (pin.ref.path ?? []).map(i => i + 1).join('.') + ' in the slide'
  return 'point ' + Math.round(pin.point.x) + ', ' + Math.round(pin.point.y)
}

/** Slides in deck order. Notes on a slide that was deleted come last. */
export function notesBySlide(notes: VoiceNote[], deck: DeckSlides) {
  const index = (id: string) => deck.slides.find(s => s.id === id)?.index ?? Infinity
  const slides = [...new Set(notes.map(n => n.slide))].sort((a, b) => index(a) - index(b))
  return slides.map(slide => ({ slide, notes: notes.filter(n => n.slide === slide) }))
}

export function notesMarkdown(notes: VoiceNote[], deck: DeckSlides) {
  return notesBySlide(notes, deck).map(({ slide, notes }) => ['## ' + slideHeading(slide, deck), '',
    ...notes.map(note => ['- ' + (note.text || '(no words)'),
      ...note.pins.map(p => '  - [' + p.n + '] ' + p.label + ' · ' + pinLocation(p) + (p.step ? ' · step ' + p.step : ''))].join('\n'))
  ].join('\n')).join('\n\n') + '\n'
}
