// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Welcome } from '../src/renderer/features/decks/Welcome'
import type { DesktopAPI } from '../src/shared/ipc'

afterEach(cleanup)

it('shows one line for a newer version and opens its release page', () => {
  const api = { openUpdate: vi.fn(async () => {}) } satisfies Partial<DesktopAPI>
  Object.defineProperty(window, 'slidewright', { configurable: true, value: api })
  const { rerender } = render(<Welcome version="0.1.1" />)
  expect(screen.queryByText(/is available/)).toBeNull()

  rerender(<Welcome version="0.1.1" update="0.2.0" />)
  expect(screen.getByText(/Slidewright 0\.2\.0 is available/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Get it on GitHub' }))

  expect(api.openUpdate).toHaveBeenCalledWith()
})
