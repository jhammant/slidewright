// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ToAgent } from '../src/shared/agent-protocol'
import { forwardStageInput } from '../src/renderer/stage-input'

let frame: HTMLIFrameElement, chip: HTMLElement, sent: ToAgent[], input: ReturnType<typeof forwardStageInput>
beforeEach(() => {
  document.body.innerHTML = '<div class="frame-wrap"><iframe title="Slide preview"></iframe><button>Lens</button></div>'
  frame = document.querySelector('iframe')!
  chip = document.querySelector('button')!
  frame.getBoundingClientRect = () => ({ left: 100, top: 50, right: 740, bottom: 410, width: 640, height: 360, x: 100, y: 50 }) as DOMRect
  sent = []
  input = forwardStageInput(frame, command => sent.push(command))
})
afterEach(() => {
  input.dispose()
  document.body.replaceChildren()
})

function press(target: Element, type: string, x: number, y: number) {
  const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0 }
  target.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...init, pointerId: 1 }) : new MouseEvent(type, init))
}
const replayed = () => sent.map(command => command.type === 'pointer' && [command.event, command.x, command.y])

it('holds the last press on the frame until the agent is ready, then replays it in the frame’s coordinates', () => {
  const wrap = frame.parentElement!
  for (const type of ['pointermove', 'pointerdown', 'pointerup', 'click']) press(wrap, type, 110, 60)
  for (const type of ['pointerdown', 'pointerup', 'click']) press(wrap, type, 300, 200)
  press(wrap, 'pointerdown', 90, 60)
  const before = sent.length

  input.ready()

  expect(before).toBe(0)
  expect(replayed()).toEqual([['pointerdown', 200, 150], ['pointerup', 200, 150], ['click', 200, 150]])
})

it('passes on events the browser delivers to the frame element, and the rest of a press wherever it goes', () => {
  input.ready()

  press(frame, 'pointerdown', 120, 70)
  press(document.body, 'pointermove', 800, 70)
  press(document.body, 'pointerup', 800, 70)
  press(document.body, 'pointermove', 810, 70)
  press(chip, 'click', 120, 70)

  expect(replayed()).toEqual([['pointerdown', 20, 20], ['pointermove', 700, 20], ['pointerup', 700, 20]])
})

it('stops when its frame is gone or it is disposed', () => {
  input.ready()
  frame.remove()
  press(frame, 'click', 120, 70)
  document.body.append(frame)
  input.dispose()

  press(frame, 'click', 120, 70)

  expect(sent).toEqual([])
})
