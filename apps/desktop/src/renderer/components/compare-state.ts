import { create } from 'zustand'
import { saveUiValue } from '../../shared/ui-storage'

export type CompareMode = 'wipe' | 'sideBySide'
export const compareModeKey = 'slidewright.compare.mode'

function stored(): CompareMode {
  try { return localStorage.getItem(compareModeKey) === 'sideBySide' ? 'sideBySide' : 'wipe' } catch { return 'wipe' }
}

/** Every comparison shows the same view; the last choice is remembered across windows and launches. */
export const useCompareMode = create<{ mode: CompareMode }>(() => ({ mode: stored() }))

export function setCompareMode(mode: CompareMode) {
  useCompareMode.setState({ mode })
  saveUiValue(compareModeKey, mode)
}

/** The divider's new position, in percent, after a key press, or undefined when the key is not the slider's. */
export function wipeKey(key: string, value: number) {
  const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -25, PageUp: 25 }[key]
  if (step !== undefined) return clampPercent(value + step)
  if (key === 'Home') return 0
  if (key === 'End') return 100
  return undefined
}

export function clampPercent(value: number) {
  return Math.round(Math.min(100, Math.max(0, value)))
}

/** The divider position under a pointer at clientX over a box. */
export function percentAt(clientX: number, box: { left: number; width: number }) {
  return box.width > 0 ? clampPercent((clientX - box.left) / box.width * 100) : 50
}
