import type { ExportOptions } from '../shared/export'
import { create } from 'zustand'
import type { SlideInfo } from '@slidewright/core'
import type { AppState, DeckState } from '../shared/ipc'
import type { FromAgent, Selection } from '../shared/agent-protocol'

export interface EditorState extends AppState {
  route: string
  active: string | null
  selected: string[]
  anchor: string | null
  layerTree?: Extract<FromAgent, { type: 'layers' }>
  slideSource?: boolean
  deckMap?: boolean
  deckStyles?: boolean
  elementFromLayers?: boolean
  element: Selection | null
  hover: Selection | null
  preview?: Record<string, string>
  html: Record<string, string>
  step: number
  tab: string
  allSteps: boolean
  /** Interactive blocks and web embeds run on the canvas. */
  tryBlocks: boolean
  sorter: boolean
  previewVersion: number
  creation: 'choose' | 'describe' | null
  manageRoutes: boolean
  historySheet: 'save' | 'browse' | null
  importReport: { pdf: boolean; issues: string[] } | null
  importProgress: string | null
  exportSheet: ExportOptions | null
  zoom: string
  fitScale: number
  inspector: boolean
  editing: boolean
  fieldDirty: boolean
  textFocus: boolean
  canPaste: boolean
  find: boolean
  renaming: boolean
  popup: 'issues' | 'loop' | null
  context: { x: number; y: number; stage: boolean } | null
  notice: string
}
export const initial: EditorState = {
  route: '', deck: null, recent: [], active: null, selected: [], anchor: null, element: null, hover: null, html: {},
  zoom: 'Fit', fitScale: 1, inspector: true, editing: false, fieldDirty: false, textFocus: false, canPaste: false, find: false, renaming: false,
  importReport: null, importProgress: null, deckStyles: false, slideSource: false, manageRoutes: false, historySheet: null, creation: null, step: 0, tab: 'slide', allSteps: false, tryBlocks: false, sorter: false, previewVersion: 0, exportSheet: null, popup: null, context: null, notice: ''
}

export function receive(prev: EditorState, next: AppState): EditorState {
  const deck = next.deck
  if (!deck) return { ...initial, notice: prev.notice, recent: next.recent, importProgress: prev.importProgress, canPaste: prev.canPaste, creation: prev.deck ? null : prev.creation }
  const fresh = deck.id !== prev.deck?.id
  if (!fresh && deck.revision < prev.deck!.revision) return prev
  const base = fresh ? initial : prev
  const ids = new Set(deck.patch.order)
  const html = Object.assign(Object.create(null), base.html, deck.patch.html)
  for (const id of Object.keys(html)) if (!ids.has(id)) delete html[id]
  const selected = base.selected.filter(id => ids.has(id))
  const oldIndex = prev.deck?.slides.findIndex(s => s.id === base.active) ?? 0
  const active = base.active && ids.has(base.active) ? base.active :
    selected[0] ?? deck.slides[Math.max(0, Math.min(oldIndex, deck.slides.length - 1))]?.id ?? null
  const preview = Object.fromEntries(deck.patch.order.map(id => [id, deck.preview?.[id] ?? deck.patch.html[id] ?? base.preview?.[id] ?? html[id]]))
  return { ...base, ...next, route: deck.manifest.routes?.some(r => r.id === base.route) ? base.route : '', preview, importProgress: prev.importProgress, canPaste: prev.canPaste, html, active, selected: selected.length || (!fresh && !base.selected.length) ? selected : active ? [active] : [],
    anchor: base.anchor && ids.has(base.anchor) ? base.anchor : active,
    step: base.active === active ? Math.min(base.step, deck.slides.find(s => s.id === active)?.stepCount ?? 0) : 0,
    layerTree: base.active === active ? base.layerTree : undefined,
    element: base.active === active && (deck.dialect?.preview === 'reload' || deck.reload === prev.deck?.reload) ? base.element : null }
}

export function selection(state: EditorState, id: string, shift = false, toggle = false): Partial<EditorState> {
  const order = state.deck?.patch.order ?? []
  if (!order.includes(id)) return {}
  let selected = [id]
  const anchor = shift ? state.anchor ?? id : id
  if (shift) {
    const ends = [order.indexOf(anchor), order.indexOf(id)].sort((a, b) => a - b)
    selected = order.slice(ends[0], ends[1]! + 1)
  } else if (toggle) {
    selected = state.selected.includes(id)
      ? state.selected.filter(s => s !== id) : [...new Set([...state.selected, id])]
  }
  const active = selected.includes(id) ? id : selected.at(-1) ?? id
  return { selected, active, anchor, layerTree: state.active === active ? state.layerTree : undefined, step: state.active === active ? state.step : 0, element: null, context: null }
}

export const useEditor = create<EditorState>(() => initial)
export function choose(id: string, shift = false, toggle = false) {
  useEditor.setState(s => selection(s, id, shift, toggle))
}
export function currentSlide(deck: DeckState, active: string | null): SlideInfo | undefined {
  return deck.slides.find(s => s.id === active)
}
