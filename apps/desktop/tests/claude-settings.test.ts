import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiKey, configure, settings } from '../src/main/features/claude/settings'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn(), isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn((_text: string) => Buffer.from('test ciphertext')),
  decryptString: vi.fn((_bytes: Buffer) => '')
}))
vi.mock('electron', () => ({ app: { getPath: mocks.getPath }, safeStorage: { ...mocks, getSelectedStorageBackend: () => 'keyring' } }))
vi.mock('../src/main/features/claude/cli', () => ({ testCli: async () => ({ detected: '', version: '' }) }))

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sw-settings-'))
  mocks.getPath.mockReturnValue(dir)
})
afterEach(async () => { vi.clearAllMocks(); await rm(dir, { recursive: true, force: true }) })
it('stores only safeStorage ciphertext in user data and returns only the configured-key flag', async () => {
  const plain = randomUUID()
  const prefs = await settings()
  expect(prefs).toMatchObject({ hasKey: false, model: 'claude-opus-5-5', backend: 'auto' })
  const saved = await configure({ backend: 'api-key', model: prefs.model, cliPath: '' }, plain)
  expect(saved.hasKey).toBe(true)
  expect(JSON.stringify(saved)).not.toContain(plain)
  expect(await readFile(join(dir, 'claude-key'), 'utf8')).toBe('test ciphertext')
  expect(await readFile(join(dir, 'claude-settings.json'), 'utf8')).not.toContain(plain)
  expect(mocks.encryptString).toHaveBeenCalledWith(plain)
  mocks.decryptString.mockReturnValueOnce(plain)
  expect(await apiKey()).toBe(plain)
  expect((await configure(prefs, null)).hasKey).toBe(false)
  expect(await apiKey()).toBeUndefined()
})
it('requires OS encryption before saving a credential', async () => {
  mocks.isEncryptionAvailable.mockReturnValueOnce(false)
  await expect(configure(await settings(), randomUUID())).rejects.toThrow('keyring')
  expect(await apiKey()).toBeUndefined()
})
