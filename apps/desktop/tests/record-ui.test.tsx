// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ElementInfo } from '@slidewright/core'
import { afterEach, expect, it, vi } from 'vitest'
import { RecordStatus } from '../src/renderer/features/presenter/RecordStatus'
import { cameraKey, cameraMarkup } from '../src/renderer/features/camera/insert'
import type { RecordingStatus } from '../src/shared/recording'

afterEach(cleanup)

const status = (phase: RecordingStatus['phase'], running = phase === 'recording'): RecordingStatus => ({ phase, recordedMs: 40_000, running, at: 1000 })

it('shows the recorded time running and sends Pause and Stop', () => {
  // Arrange
  const command = vi.fn()

  // Act
  render(<RecordStatus status={status('recording')} now={3500} command={command} />)
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))

  // Assert
  expect(screen.getByRole('status').textContent).toBe('Recording 0:42')
  expect(command.mock.calls.map(([c]) => c)).toEqual([{ type: 'record', action: 'pause' }, { type: 'record', action: 'stop' }])
})

it('holds the time while paused and offers Resume', () => {
  const command = vi.fn()

  render(<RecordStatus status={status('paused')} now={99_000} command={command} />)
  fireEvent.click(screen.getByRole('button', { name: 'Resume' }))

  expect(screen.getByRole('status').textContent).toBe('Recording paused 0:40')
  expect(command).toHaveBeenCalledWith({ type: 'record', action: 'resume' })
})

it('disables the buttons while finishing and disappears once the recording has ended', () => {
  const { rerender } = render(<RecordStatus status={status('stopping')} now={1000} command={vi.fn()} />)
  const disabled = screen.getAllByRole('button').map(b => (b as HTMLButtonElement).disabled)

  rerender(<RecordStatus status={status('stopped')} now={1000} command={vi.fn()} />)

  expect(disabled).toEqual([true, true])
  expect(screen.queryByRole('group', { name: 'Recording' })).toBeNull()
})

it('inserts a square camera in the lower-right corner with the first free key', () => {
  const el = (k?: string, children: ElementInfo[] = []) => ({ k, children }) as unknown as ElementInfo

  const first = cameraKey([el('title')])
  const third = cameraKey([el('camera'), el('box', [el('camera-2')])])

  expect(first).toBe('camera')
  expect(third).toBe('camera-3')
  expect(cameraMarkup({ width: 1920, height: 1080 }, 'camera')).toBe(
    '<div data-camera data-k="camera" style="position: absolute; right: 64px; bottom: 64px; width: 384px; height: 384px"></div>')
})
