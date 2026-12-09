// @vitest-environment happy-dom
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { historyFeature } from '../src/main/features/history/commands'
import { HistorySheet } from '../src/renderer/features/history/HistorySheet'
import { copySample } from '../../../examples/copy-sample'

vi.mock('../src/main/thumbs', () => ({ captureSlide: vi.fn(), thumbnailWindow: vi.fn() }))
let session: DeckSession | undefined
let dir: string
afterEach(async () => {
  cleanup()
  await session?.close()
  await rm(dir, { recursive: true, force: true })
})

it('saves through the sheet and restores from the comparison through the session to disk', async () => {
  dir = await mkdtemp(join(tmpdir(), 'sw-history-sheet-'))
  await copySample(dir)
  const s = session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
  const original = await readFile(join(dir, 'slides.html'))
  const api = historyFeature(() => s).requests
  Object.defineProperty(window, 'slidewright', { configurable: true, value: api })
  const save = render(<HistorySheet mode="save" deck={s.state} />)
  fireEvent.change(screen.getByLabelText('Version name (optional)'), { target: { value: 'Original' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(async () => expect((await api.historyList(s.id))[0]?.name).toBe('Original'))
  save.unmount()
  await s.apply({ type: 'setText', ref: { slide: 'welcome', k: 'title' }, text: 'Edited' }, 'Edit')
  await s.flush()
  const edited = await readFile(join(dir, 'slides.html'))
  await s.saveVersion()

  render(<HistorySheet mode="browse" deck={s.state} />)
  fireEvent.click(await screen.findByRole('button', { name: /Original.*1 slide changed/ }))
  const grid = within(screen.getByRole('region', { name: 'Slides in version' }))
  expect(await grid.findByRole('button', { name: /A field guide to Slidewright.*changed/i })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Restore This Version' }))

  await waitFor(async () => expect(await readFile(join(dir, 'slides.html'))).toEqual(original))
  await s.travel(false)
  await s.flush()
  expect(await readFile(join(dir, 'slides.html'))).toEqual(edited)
})
