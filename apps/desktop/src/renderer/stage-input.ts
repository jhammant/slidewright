import { forwardedPointers, type ForwardedPointer, type ToAgent } from '../shared/agent-protocol'

/**
 * A click on the slide straight after opening a deck or reloading the preview must still land.
 *
 * Until the agent in `frame` is ready the Stage gives the frame `pointer-events: none`, so a press lands on the frame's
 * wrapper in the editor page. It waits here and is replayed when `ready()` is called; a later press replaces it. For a
 * moment after that the browser can still deliver events to the <iframe> element itself instead of to the slide inside
 * it, because the frame draws before it takes input; those are passed on at once. The agent replays each one where it
 * would have landed. Events the frame receives itself never reach the editor page.
 */
export function forwardStageInput(frame: HTMLIFrameElement, post: (command: ToAgent) => void) {
  let ready = false
  let gesture: number | undefined
  const early: ToAgent[] = []
  function forward(e: MouseEvent) {
    if (!frame.isConnected) return
    const pointer = e instanceof PointerEvent ? e.pointerId : 1
    const rect = frame.getBoundingClientRect()
    const onFrame = e.target === frame || (e.target === frame.parentElement &&
      e.clientX >= rect.left && e.clientX < rect.right && e.clientY >= rect.top && e.clientY < rect.bottom)
    // Once a press starts on the frame, the rest of it goes there too, wherever the pointer moves.
    const continuing = gesture === pointer && /^pointer(?:move|up|cancel)$/.test(e.type)
    if (!onFrame && !continuing) return
    if (e.type === 'pointerdown') gesture = pointer
    else if (e.type === 'pointerup' || e.type === 'pointercancel') gesture = undefined
    const command: ToAgent = { type: 'pointer', event: e.type as ForwardedPointer,
      x: e.clientX - rect.left - frame.clientLeft, y: e.clientY - rect.top - frame.clientTop,
      pointer, button: e.button, buttons: e.buttons, detail: e.detail,
      shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey }
    if (ready) post(command)
    else if (e.type === 'pointerdown') early.splice(0, early.length, command)
    else if (early.length && e.type !== 'pointermove') early.push(command)
  }
  for (const type of forwardedPointers) window.addEventListener(type, forward, true)
  return {
    ready() {
      ready = true
      early.splice(0).forEach(post)
    },
    dispose() {
      for (const type of forwardedPointers) window.removeEventListener(type, forward, true)
    }
  }
}
