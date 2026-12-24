// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsWindow } from '../src/renderer/settings'
import type { DesktopAPI } from '../src/shared/ipc'
import type { ShellInfo } from '../src/shared/shell'

const info: ShellInfo = { version: '1', platform: 'darwin', accent: '#4488aa', appearance: 'system', reopenDecks: true, checkUpdates: true, newDeckFolder: '/Decks' }

afterEach(() => {
  cleanup()
  localStorage.clear()
})

it('changes general preferences and embeds the connection form alongside the other tabs', async () => {
  const api = {
    shellInfo: async () => info, appearance: vi.fn(async (appearance: ShellInfo['appearance']) => ({ ...info, appearance })),
    finderService: vi.fn(async (enabled = true) => enabled),
    reopenDecks: vi.fn(async (reopenDecks: boolean) => ({ ...info, reopenDecks })),
    checkUpdates: vi.fn(async (checkUpdates: boolean) => ({ ...info, checkUpdates })),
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
  const updates = screen.getByLabelText('Check for new versions once a day') as HTMLInputElement
  expect(updates.checked).toBe(true)
  fireEvent.click(updates)
  await waitFor(() => expect(updates.checked).toBe(false))
  expect(api.checkUpdates).toHaveBeenCalledWith(false)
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

it('saves the voice review microphone where speech is available and hides it where it is not', async () => {
  // Arrange
  const microphones = { devices: [{ id: 'built-in', name: 'Built-in microphone' }, { id: 'desk', name: 'Desk microphone' }], default: 'built-in' }
  let available = true
  const api = {
    shellInfo: async () => info, finderService: async () => false,
    voiceAvailability: async () => available ? { available: true as const } : { available: false as const, reason: 'needs-macos-26' as const },
    voiceLocales: async () => ({ supported: ['en-GB'], installed: ['en-GB'], default: 'en-GB' }),
    voiceMicrophones: async () => microphones, on: () => () => {}
  } satisfies Partial<DesktopAPI>
  Object.defineProperty(window, 'slidewright', { configurable: true, value: api })
  render(<SettingsWindow />)
  const select = await screen.findByLabelText('Voice review microphone') as HTMLSelectElement

  // Act
  fireEvent.change(select, { target: { value: 'desk' } })
  cleanup()
  available = false
  render(<SettingsWindow />)
  await screen.findByLabelText('Appearance')

  // Assert
  expect(JSON.parse(localStorage.getItem('slidewright.voice.microphone')!)).toEqual({ id: 'desk', name: 'Desk microphone' })
  expect([...select.options].map(o => o.text)).toEqual(['System default (Built-in microphone)', 'Built-in microphone', 'Desk microphone'])
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(screen.queryByLabelText('Voice review microphone')).toBeNull()
})
