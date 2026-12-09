import { app, safeStorage } from 'electron'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { models, type Preferences } from '../../../shared/claude'
import { atomicWrite, missing } from '../../files'
import { testCli } from './cli'

const preferences = z.object({ backend: z.enum(['auto', 'claude-code', 'api-key']), model: z.string().trim().min(1), cliPath: z.string() })
const defaults: Preferences = { backend: 'auto', cliPath: '', model: models[0] }
const root = () => app.getPath('userData')
async function optional(name: string) {
  return readFile(join(root(), name)).catch(error => { if (!missing(error)) throw error; return undefined })
}
export async function loadPreferences() {
  const bytes = await optional('claude-settings.json')
  return bytes ? preferences.parse(JSON.parse(bytes.toString())) : defaults
}
export async function apiKey() {
  const bytes = await optional('claude-key')
  return bytes ? safeStorage.decryptString(bytes) : undefined
}
export async function settings() {
  const prefs = await loadPreferences()
  return { ...prefs, ...await testCli(prefs.cliPath), hasKey: Boolean(await optional('claude-key')) }
}
export async function configure(prefs: Preferences, key?: string | null) {
  const value = preferences.parse(prefs)
  if (key === null) await rm(join(root(), 'claude-key'), { force: true })
  else if (key !== undefined) {
    if (!key.trim()) throw new Error('Enter an API key.')
    if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('Unlock an operating-system keyring to save your API key.')
    }
    await atomicWrite(root(), 'claude-key', safeStorage.encryptString(key.trim()))
  }
  await atomicWrite(root(), 'claude-settings.json', JSON.stringify(value))
  return settings()
}
