// @vitest-environment happy-dom
// Its own file: a preview controller's capture listeners stay on the window for the rest of a file.
import { expect, it, vi } from 'vitest'
import { pageController } from '../src/agent/presentation'

it('lets a live preview operate blocks and relays block state both ways', () => {
  // Arrange
  history.replaceState(null, '', '?blocks=live')
  document.body.innerHTML = '<main><section class="slide" data-id="one" data-active><div data-block="tally" data-k="t1"><button>+1</button></div></section></main>'
  const main = document.querySelector('main')!
  const report = vi.fn()
  const setBlockState = vi.fn()
  Object.assign(window, { deck: { current: { id: 'one', index: 0, steps: 0, step: 0 }, next: vi.fn(), prev: vi.fn(), goto: vi.fn(), refresh: vi.fn(), setBlockState } })
  const send = pageController(main, true, report)
  const inside = new MouseEvent('click', { bubbles: true, cancelable: true })
  const outside = new MouseEvent('click', { bubbles: true, cancelable: true })

  // Act
  main.querySelector('button')!.dispatchEvent(inside)
  main.dispatchEvent(outside)
  main.querySelector('[data-block]')!.dispatchEvent(new CustomEvent('deck:block-state', { bubbles: true, detail: { id: 'one/t1', state: { n: 2 } } }))
  send({ type: 'blockState', id: 'one/t1', state: { n: 3 } })

  // Assert
  expect([inside.defaultPrevented, outside.defaultPrevented]).toEqual([false, true])
  expect(report).toHaveBeenCalledWith({ type: 'blockState', id: 'one/t1', state: { n: 2 } })
  expect(setBlockState).toHaveBeenCalledWith('one/t1', { n: 3 })
  history.replaceState(null, '', '/')
})
