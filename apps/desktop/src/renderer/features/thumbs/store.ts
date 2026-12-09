import { create } from 'zustand'
import { useEditor } from '../../store'

/** How long the pointer rests on a thumbnail before it comes alive. */
export const restDelay = 300
/** One click step per second when previewing a slide's steps from the keyboard or a menu. */
export const playInterval = 1000

interface Glance {
  /** The one thumbnail showing a live page, if any. */
  id: string | null
  step: number
  /** Previewing steps on a timer rather than following the pointer. */
  playing: boolean
  /** Slides are being dragged; nothing comes alive. */
  dragging: boolean
}
export const useGlance = create<Glance>(() => ({ id: null, step: 0, playing: false, dragging: false }))

let rest: ReturnType<typeof setTimeout> | undefined
let play: ReturnType<typeof setInterval> | undefined
let resting: string | null = null

function stop() {
  clearTimeout(rest)
  clearInterval(play)
  rest = play = undefined
  resting = null
}

function blocked() {
  const editor = useEditor.getState()
  return useGlance.getState().dragging || editor.textFocus || editor.editing
}

/** The pointer reached a thumbnail: bring it alive once the pointer has rested there. */
export function pointerRests(id: string) {
  if (resting === id || useGlance.getState().id === id) return
  stop()
  resting = id
  rest = setTimeout(() => {
    rest = undefined
    resting = null
    if (!blocked()) useGlance.setState({ id, step: 0, playing: false })
  }, restDelay)
}

/** The pointer left a thumbnail: put its picture back. A preview playing from the menu runs to its end. */
export function pointerLeaves(id: string) {
  if (resting === id) stop()
  const glance = useGlance.getState()
  if (glance.id === id && !glance.playing) useGlance.setState({ id: null, step: 0 })
}

export function endGlance() {
  stop()
  useGlance.setState({ id: null, step: 0, playing: false })
}

export function setDragging(dragging: boolean) {
  if (dragging) endGlance()
  useGlance.setState({ dragging })
}

/** Follow the pointer across a live thumbnail. */
export function scrub(id: string, step: number) {
  const glance = useGlance.getState()
  if (glance.id === id && !glance.playing && glance.step !== step) useGlance.setState({ step })
}

/** Show a slide's click steps one per second on its thumbnail, then put the picture back. */
export function previewSteps(id: string) {
  stop()
  useGlance.setState({ id, step: 0, playing: true })
}

/** The live page is showing: a preview's clock starts now, so a slow load does not skip steps. */
export function glanceReady(id: string, steps: number) {
  const glance = useGlance.getState()
  if (glance.id !== id || !glance.playing || play) return
  play = setInterval(() => {
    const now = useGlance.getState()
    if (now.id !== id || !now.playing) { clearInterval(play); play = undefined; return }
    if (now.step < steps) useGlance.setState({ step: now.step + 1 })
    else endGlance()
  }, playInterval)
}

/** The click step under a pointer at a fraction (0 to 1) across a slide with this many steps. */
export function stepAt(fraction: number, steps: number) {
  return Math.max(0, Math.min(steps, Math.floor(fraction * (steps + 1))))
}
