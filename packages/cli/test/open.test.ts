import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openDeck } from '../src/open'

const folder = resolve('../../examples/tour')
it('opens the current deck as a document and forwards argv without shell quoting', async () => {
  const launch = vi.fn().mockResolvedValue(undefined)
  await openDeck([], folder, launch, 'darwin', [])
  expect(launch).toHaveBeenCalledWith('/usr/bin/open', ['-a','Slidewright',folder,'--args',folder])
})
it('prefers an installed app by path over the app name', async () => {
  const launch = vi.fn().mockResolvedValue(undefined)
  const temp = await mkdtemp(join(tmpdir(), 'sw-app-'))
  try {
    // Arrange: only the second candidate exists.
    const app = join(temp, 'Slidewright.app')
    await cp(folder, app, { recursive: true })
    // Act
    await openDeck([], folder, launch, 'darwin', [join(temp, 'missing.app'), app])
    // Assert
    expect(launch).toHaveBeenCalledWith('/usr/bin/open', ['-a', app, folder, '--args', folder])
  } finally { await rm(temp, { recursive: true, force: true }) }
})
it('falls back to a URL that round trips the full folder', async () => {
  const launch = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(undefined)
  const temp = await mkdtemp(join(tmpdir(), 'sw-open-'))
  const name = 'Tour + 海'
  try {
    await cp(folder, join(temp, name), { recursive: true })
    await openDeck([name], temp, launch, 'darwin', [])
    expect(new URL(launch.mock.calls[1]![1][0]).searchParams.get('path')).toBe(join(temp, name))
  } finally { await rm(temp, { recursive: true, force: true }) }
})
it('validates the deck, argument count and missing launcher', async () => {
  const launch = vi.fn().mockRejectedValue(new Error())
  await expect(openDeck([], resolve('../..'), launch)).rejects.toThrow('deck.json and slides.html')
  await expect(openDeck(['one','two'], folder, launch)).rejects.toThrow('Usage')
  expect(launch).not.toHaveBeenCalled()
  await expect(openDeck([folder], folder, launch, 'darwin', [])).rejects.toThrow('install:local')
})
