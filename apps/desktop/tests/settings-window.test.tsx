// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsWindow } from '../src/renderer/settings'
import type { DesktopAPI } from '../src/shared/ipc'
import type { ShellInfo } from '../src/shared/shell'

const info: ShellInfo = { version: '1', platform: 'darwin', accent: '#4488aa', appearance: 'system', reopenDecks: true, newDeckFolder: '/Decks' }

afterEach(cleanup)

it('changes general preferences and embeds the connection form alongside the other tabs', async () => {
  const api = {
    shellInfo: async () => info, appearance: vi.fn(async (appearance: ShellInfo['appearance']) => ({ ...info, appearance })),
    finderService: vi.fn(async (enabled = true) => enabled),
    reopenDecks: vi.fn(async (reopenDecks: boolean) => ({ ...info, reopenDecks })),
    chooseDeckFolder: async () => ({ ...info, newDeckFolder: '/New folder' }),
    claudeSettings: async () => ({ backend: 'auto' as const, model: 'test', cliPath: '', detected: 'Test executable', version: '1', hasKey: false }),
    presentingPreferences: vi.fn(async (enabled = true) => ({ protected: enabled, supported: true })),
    on: () => () => {}
  } satisfies Partial<DesktopAPI>
  Object.defineProperty(window, 'slidewright', { configurable: true, value: api })
  render(<SettingsWindow />)
  fireEvent.change(await screen.findByLabelText('Appearance'), { target: { value: 'dark' } })
  expect(api.appearance).toHaveBeenCalledWith('dark')
  fireEvent.click(screen.getByLabelText('Reopen decks from last time'))
  expect(api.reopenDecks).toHaveBeenCalledWith(false)
  const finder = await screen.findByLabelText(/Finder’s right-click menu/) as HTMLInputElement
  expect(finder.checked).toBe(true)
  fireEvent.click(finder)
  await waitFor(() => expect(finder.checked).toBe(false))
  expect(api.finderService).toHaveBeenCalledWith(false)
  fireEvent.click(screen.getByRole('button', { name: 'Choose folder…' }))
  await screen.findByText('/New folder')
  fireEvent.click(screen.getByRole('tab', { name: 'Claude' }))
  await screen.findByLabelText('Connect using')
  await waitFor(() => expect(screen.getByLabelText('Anthropic API key').getAttribute('type')).toBe('password'))
  expect(screen.getByText(/Slidewright sends slide HTML/)).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'Presenting' }))
  const protection = await screen.findByLabelText('Hidden from screen sharing')
  await waitFor(() => expect((protection as HTMLInputElement).checked).toBe(true))
  fireEvent.click(protection)
  expect(api.presentingPreferences).toHaveBeenCalledWith(false)
  fireEvent.change(screen.getByLabelText('Speaker notes size'), { target: { value: '30' } })
  expect(localStorage.getItem('presenter.notesSize')).toBe('30')
  fireEvent.click(screen.getByRole('tab', { name: 'Plug-ins' }))
  expect(screen.getByText('No plug-ins installed.')).toBeTruthy()
})

it('shows the workflow conflict in General and keeps the Finder switch off', async () => {
  const message = "A different 'Edit in Slidewright' Quick Action already exists in Services."
  const api = {
    shellInfo: async () => info,
    finderService: async (enabled?: boolean) => {
      if (enabled) throw new Error("Error invoking remote method 'sw:finderService': Error: " + message)
      return false
    },
    on: () => () => {}
  } satisfies Partial<DesktopAPI>
  Object.defineProperty(window, 'slidewright', { configurable: true, value: api })
  render(<SettingsWindow />)
  const finder = await screen.findByLabelText(/Finder’s right-click menu/) as HTMLInputElement
  await waitFor(() => expect(finder.disabled).toBe(false))

  fireEvent.click(finder)

  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(finder.checked).toBe(false)
})
