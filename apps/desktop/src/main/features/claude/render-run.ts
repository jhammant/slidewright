import type { BrowserWindow } from 'electron'
import type { DeckDoc } from '@slidewright/core'
import { thumbnailWindow } from '../../thumbs'

interface Page { url: string; resources: string; doc: DeckDoc }
interface Slot { win: BrowserWindow; page?: Page }
type Check<T> = (slot: Slot) => Promise<T>
const runs = new WeakMap<AbortSignal, <T>(check: Check<T>) => Promise<T>>()

/** A request's cancellation signal also identifies its render queue. Parallel options
 * can use different working copies, but only one capture may drive the window at a time. */
export async function withRenderRun<T>(signal: AbortSignal, operation: () => Promise<T>, create = thumbnailWindow) {
  signal.throwIfAborted()
  let slot: Slot | undefined
  let pending: Promise<unknown> = Promise.resolve()
  const destroy = () => { if (slot && !slot.win.isDestroyed()) slot.win.destroy() }
  runs.set(signal, <R>(check: Check<R>) => {
    const result = pending.then(async () => {
      signal.throwIfAborted()
      slot ??= { win: create() }
      try { return await check(slot) }
      catch (error) { slot.page = undefined; throw error }
    })
    pending = result.catch(() => {})
    return result
  })
  signal.addEventListener('abort', destroy, { once: true })
  try { return await operation() }
  finally {
    runs.delete(signal)
    await pending
    signal.removeEventListener('abort', destroy)
    destroy()
  }
}

export function useRenderWindow<T>(signal: AbortSignal, check: Check<T>): Promise<T> {
  const run = runs.get(signal)
  if (run) return run(check)
  // A detached terminal may request a fresh shot after the hand-off request finishes.
  return withRenderRun(signal, () => useRenderWindow(signal, check))
}
