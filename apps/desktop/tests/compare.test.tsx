// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Compare } from '../src/renderer/components/Compare'
import { compareModeKey, percentAt, setCompareMode, useCompareMode, wipeKey } from '../src/renderer/components/compare-state'
import { lastStep } from '../src/renderer/panels/claude/Review'
import { isUiKey } from '../src/shared/ui-storage'

const size = { width: 1600, height: 900 }
const before = { label: 'Before', name: 'Before welcome', image: 'deck://s/__thumb/welcome?v=1' }
const after = { label: 'After', name: 'After welcome', image: 'deck://s/__ai/w/__thumb/welcome.png?v=2' }

afterEach(() => {
  cleanup()
  localStorage.clear()
  useCompareMode.setState({ mode: 'wipe' })
})

it('moves the divider by keys and stops at both ends', () => {
  // Arrange
  const keys = ['ArrowRight', 'ArrowLeft', 'PageUp', 'Home', 'End', 'Enter']

  // Act
  const moved = keys.map(key => wipeKey(key, 98))

  // Assert
  expect(moved).toEqual([100, 93, 100, 0, 100, undefined])
})

it('places the divider under the pointer, clamped to the picture', () => {
  // Arrange
  const box = { left: 100, width: 200 }

  // Act
  const positions = [50, 150, 400].map(x => percentAt(x, box))

  // Assert
  expect(positions).toEqual([0, 25, 100])
})

it('finds the last click step in slide markup', () => {
  // Arrange
  const html = '<section class="slide" data-id="a"><p data-s="1" data-s-end="4">x</p><p data-s=\'2\'>y</p></section>'

  // Act
  const steps = [lastStep(html), lastStep('<section class="slide" data-id="b"></section>')]

  // Assert
  expect(steps).toEqual([4, 0])
})

it('shows a wipe by default with the divider in the middle and the labels on their own sides', () => {
  // Arrange
  render(<Compare title="Welcome" size={size} before={before} after={after} />)
  const slider = screen.getByRole('slider', { name: 'Before and after' })

  // Act
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  const right = slider.getAttribute('aria-valuenow')
  fireEvent.keyDown(slider, { key: 'Home' })

  // Assert
  expect(right).toBe('55')
  expect(slider.getAttribute('aria-valuenow')).toBe('0')
  expect(screen.getByRole('button', { name: 'Wipe' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('Before').className).toContain('start')
  expect(screen.getByText('After').className).toContain('end')
  expect(screen.getByRole('img', { name: 'Before welcome' })).toBeTruthy()
  expect(screen.getByRole('img', { name: 'After welcome' })).toBeTruthy()
})

it('remembers side by side for every comparison', () => {
  // Arrange
  render(<><Compare title="One" size={size} before={before} after={after} /><Compare title="Two" size={size} before={before} after={after} /></>)

  // Act
  fireEvent.click(screen.getAllByRole('button', { name: 'Side by side' })[0]!)

  // Assert
  expect(localStorage.getItem(compareModeKey)).toBe('sideBySide')
  expect(isUiKey(compareModeKey)).toBe(true)
  expect(screen.queryByRole('slider')).toBeNull()
  expect(screen.getAllByText('Before').map(label => label.tagName)).toEqual(['FIGCAPTION', 'FIGCAPTION'])
})

it('shows a new slide alone with its label and no divider', () => {
  // Arrange
  act(() => setCompareMode('wipe'))

  // Act
  render(<Compare title="Fresh" size={size} after={after} note="New slide" />)

  // Assert
  expect(screen.queryByRole('slider')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Wipe' })).toBeNull()
  expect(screen.getByText('After')).toBeTruthy()
  expect(screen.getByText('New slide')).toBeTruthy()
})

it('opens the same comparison large with the live pages and closes it', () => {
  // Arrange
  render(<Compare title="Welcome" size={size} before={before} after={after}
    large={{ before: 'deck://s/__page?mode=edit#welcome/0', after: 'deck://s/__ai/w/__page?mode=edit&v=2#welcome/0' }} />)
  const slider = screen.getByRole('slider', { name: 'Before and after' })
  fireEvent.keyDown(slider, { key: 'End' })

  // Act
  fireEvent.click(screen.getByRole('button', { name: 'Open large' }))
  const large = within(screen.getByRole('dialog', { name: 'Before and after: Welcome', hidden: true }))

  // Assert
  expect(large.getByTitle('Before welcome').getAttribute('src')).toBe('deck://s/__page?mode=edit#welcome/0')
  expect(large.getByTitle('After welcome').getAttribute('src')).toBe('deck://s/__ai/w/__page?mode=edit&v=2#welcome/0')
  expect(large.getByRole('slider', { hidden: true }).getAttribute('aria-valuenow')).toBe('100')
  fireEvent.click(large.getByRole('button', { name: 'Close', hidden: true }))
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull()
})

it('opens large on a double-click on the picture', () => {
  // Arrange
  render(<Compare title="Welcome" size={size} before={before} after={after} />)

  // Act
  fireEvent.doubleClick(screen.getByRole('img', { name: 'After welcome' }).closest('.compare-picture')!)

  // Assert
  expect(screen.getByRole('dialog', { name: 'Before and after: Welcome', hidden: true })).toBeTruthy()
})

it('closes only the large view when Escape cancels it inside another sheet', () => {
  // Arrange
  const sheetCancel = vi.fn()
  render(<dialog open onCancel={sheetCancel}><Compare title="Welcome" size={size} before={before} after={after} /></dialog>)
  fireEvent.click(screen.getByRole('button', { name: 'Open large' }))

  // Act
  fireEvent(screen.getByRole('dialog', { name: 'Before and after: Welcome', hidden: true }), new Event('cancel', { cancelable: true }))

  // Assert
  expect(sheetCancel).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'Before and after: Welcome', hidden: true })).toBeNull()
})
