/**
 * Ink drawn while presenting. The runtime owns drawing; the Stage and the Presenter's current preview
 * exchange these changes through main, which keeps the talk's strokes so a reloaded window gets them back.
 * Points are x, y pairs given as fractions of the anchor's box: the element keyed `key` on `slide`, or
 * the slide itself when `key` is empty.
 */
export interface InkStroke { id: string; slide: string; key: string; colour: 0 | 1; points: number[] }
export type InkChange = { type: 'stroke'; stroke: InkStroke } | { type: 'remove'; ids: string[] }
export interface InkMode { drawing: boolean; colour: 0 | 1 }
/** The runtime's ink controls, `window.deck.ink`. */
export interface DeckInk extends Readonly<InkMode> {
  set(mode: Partial<InkMode>): void
  pointer(phase: 'down' | 'move' | 'up', x: number, y: number): void
  undo(): void
  clearSlide(): void
  apply(change: InkChange): void
}

const strokeId = /^[a-z0-9-]{1,40}$/
const maxPoints = 4000
const maxStrokes = 2000

function validStroke(value: unknown): value is InkStroke {
  if (!value || typeof value !== 'object') return false
  const { id, slide, key, colour, points } = value as Record<string, unknown>
  return typeof id === 'string' && strokeId.test(id) && typeof slide === 'string' && /^[a-z][a-z0-9-]{0,99}$/.test(slide) &&
    typeof key === 'string' && key.length <= 200 && (colour === 0 || colour === 1) && Array.isArray(points) &&
    points.length > 0 && points.length <= maxPoints && points.length % 2 === 0 &&
    points.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1000)
}

/** Changes cross from one window to another through main, so main checks each one. */
export function validInkChange(value: unknown): value is InkChange {
  if (!value || typeof value !== 'object') return false
  const change = value as Record<string, unknown>
  if (change.type === 'stroke') return validStroke(change.stroke)
  return change.type === 'remove' && Array.isArray(change.ids) && change.ids.length <= maxStrokes &&
    change.ids.every(id => typeof id === 'string' && strokeId.test(id))
}

/** Apply a change to a talk's strokes. A new stroke beyond the limit is refused. Returns whether anything changed. */
export function applyInk(strokes: Map<string, InkStroke>, change: InkChange) {
  if (change.type === 'stroke') {
    if (!strokes.has(change.stroke.id) && strokes.size >= maxStrokes) return false
    strokes.set(change.stroke.id, change.stroke)
    return true
  }
  let changed = false
  for (const id of change.ids) changed = strokes.delete(id) || changed
  return changed
}

/** Presenter to main. */
export type InkCommand = { type: 'ink'; change: InkChange } | ({ type: 'inkMode' } & Partial<InkMode>)
/** Main or the Presenter to a controlled deck page. */
export type InkPageCommand = { type: 'ink'; change: InkChange } | ({ type: 'inkMode' } & InkMode) |
  { type: 'inkPointer'; phase: 'down' | 'move' | 'up'; x: number; y: number } | { type: 'inkEdit'; action: 'undo' | 'clearSlide' }
/** A controlled deck page to its host. */
export type InkReport = { type: 'ink'; change: InkChange } | ({ type: 'inkMode' } & InkMode)

export type InkKey = 'toggle' | 'colour' | 'undo' | 'clearSlide'
/** The drawing keys, the same in the Presenter as on the Stage. */
export function inkKey(key: string, shift: boolean): InkKey | undefined {
  switch (key.toLowerCase()) {
    case 'd': return 'toggle'
    case 'x': return 'colour'
    case 'z': return shift ? 'clearSlide' : 'undo'
  }
}
