import { applyInk, type InkChange, type InkCommand, type InkMode, type InkStroke } from '../../../shared/ink'

/**
 * The talk's ink as the Presenter knows it. Changes from the Stage pass on to the current preview,
 * and a preview that loads again gets every stroke back.
 */
export class InkRelay {
  private strokes = new Map<string, InkStroke>()
  private listener?: (change: InkChange) => void
  /** A change made on the Stage, or Clear All Ink. */
  receive(change: InkChange) {
    applyInk(this.strokes, change)
    this.listener?.(change)
  }
  /** A change the preview made itself: it already shows it. */
  record(change: InkChange) { applyInk(this.strokes, change) }
  replay(): InkChange[] { return Array.from(this.strokes.values(), stroke => ({ type: 'stroke', stroke })) }
  listen(fn: (change: InkChange) => void) {
    this.listener = fn
    return () => { if (this.listener === fn) this.listener = undefined }
  }
}

/** What the current preview needs to show and draw ink. `edit` changes each time Z or Shift+Z is pressed. */
export interface PreviewInk {
  relay: InkRelay
  mode: InkMode
  edit?: { action: 'undo' | 'clearSlide'; n: number }
  send(command: InkCommand): void
}
