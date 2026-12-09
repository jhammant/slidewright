import type { Action, JumpOrigin, Position, PresentationDeck, PresentationState } from './presentation'

type Slides = ReadonlyArray<Pick<PresentationDeck['slides'][number], 'id' | 'stepCount'>>

export function position(slides: Slides, index: number, step = 0): Position {
  const slide = slides[index]
  return slide ? { slideId: slide.id, index, steps: slide.stepCount, step: Math.max(0, Math.min(slide.stepCount, step)) }
    : { slideId: '', index: -1, step: 0, steps: 0 }
}

export function cataloguePosition(deck: PresentationDeck, id: string, step = 0): Position | null {
  const index = deck.slides.findIndex(slide => slide.id === id)
  if (index >= 0) return position(deck.slides, index, step)
  const slide = deck.catalogue?.find(slide => slide.id === id)
  return slide ? { slideId: id, index, step: Math.max(0, Math.min(step, slide.stepCount)), steps: slide.stepCount } : null
}

export function withHistory(state: PresentationState, history: JumpOrigin[]): PresentationState {
  return { ...state, jumpHistory: history, backTarget: history.at(-1)?.id }
}

export function nextClick(slides: Slides, current: Position): Position | null {
  if (current.index < 0) return null
  if (current.step < current.steps) {
    return { slideId: current.slideId, index: current.index, step: current.step + 1, steps: current.steps }
  }
  return slides[current.index + 1] ? position(slides, current.index + 1) : null
}

// An appendix has no linear index. Resume from its caller, or from the
// current slide's source position when switching cuts in place.
export function routeNeighbour(deck: PresentationDeck, state: PresentationState, direction: 1 | -1) {
  if (state.index >= 0) {
    const next = state.index + direction
    return deck.slides[next] ? position(deck.slides, next, direction === 1 ? 0 : Infinity) : null
  }
  const order = deck.catalogue ?? deck.slides
  const caller = direction === 1 ? state.jumpHistory?.at(-1) : undefined
  const index = order.findIndex(s => s.id === (caller?.id ?? state.slideId))
  const sequence = direction === 1 ? order.slice(index + 1) : order.slice(0, index).reverse()
  const next = sequence.find(s => deck.slides.some(item => item.id === s.id))
  if (next) return position(deck.slides, deck.slides.findIndex(s => s.id === next.id), direction === 1 ? 0 : Infinity)
  return caller ? cataloguePosition(deck, caller.id, caller.step) : null
}

export function nextOnRoute(deck: PresentationDeck, state: PresentationState) {
  if (state.index >= 0) return nextClick(deck.slides, state)
  return routeNeighbour(deck, state, 1)
}

export function initialState(slides: Slides, id?: string): PresentationState {
  return { ...position(slides, Math.max(0, slides.findIndex(s => s.id === id))),
    blank: false, startedAt: null, pausedAt: null, pausedMs: 0 }
}

export function move(state: PresentationState, to: Position, now: number): PresentationState {
  if (to.index === state.index && to.step === state.step && to.steps === state.steps && to.slideId === state.slideId) return state
  const forward = to.index > state.index || (to.index === state.index && to.step > state.step)
  return { ...state, ...to, startedAt: state.startedAt ?? (forward ? now : null) }
}

export function reducePresentation(slides: Slides, state: PresentationState, action: Action, now: number): PresentationState {
  switch (action.type) {
    case 'blank': return { ...state, blank: !state.blank }
    case 'reset': return { ...state, startedAt: null, pausedMs: 0, pausedAt: null }
    case 'pause':
      if (state.startedAt === null) return state
      return state.pausedAt === null ? { ...state, pausedAt: now } :
        { ...state, pausedMs: state.pausedMs + now - state.pausedAt, pausedAt: null }
    case 'first': return move(state, position(slides, 0), now)
    case 'last': return move(state, position(slides, slides.length - 1, Infinity), now)
    case 'goto': {
      const index = slides.findIndex(s => s.id === action.id)
      return index < 0 ? state : move(state, position(slides, index, action.step), now)
    }
    case 'next': return move(state, nextClick(slides, state) ?? state, now)
    case 'prev':
      if (state.step > 0) return move(state, position(slides, state.index, state.step - 1), now)
      return state.index > 0 ? move(state, position(slides, state.index - 1, Infinity), now) : state
  }
}

export function elapsed(state: PresentationState, now: number) {
  return state.startedAt === null ? 0 : Math.max(0, (state.pausedAt ?? now) - state.startedAt - state.pausedMs)
}

export function timerColour(ms: number, targetMinutes: number) {
  const target = targetMinutes * 60000
  if (!(target > 0)) return 'normal'
  if (ms > target) return 'red'
  return ms >= .8 * target ? 'amber' : 'normal'
}
