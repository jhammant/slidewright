import { app, nativeTheme, systemPreferences } from 'electron'
import { readFile } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import type { ShellInfo } from '../shared/shell'
import { atomicWrite, missing } from './files'
import { checkUpdatesByDefault, updateNotice, type UpdateState } from './update-check'

export function preferences() {
  let folder = app.getPath('documents')
  let reopenDecks = true
  let updates: UpdateState = { checkUpdates: checkUpdatesByDefault, lastChecked: 0, latestRelease: '' }
  let queue = Promise.resolve()
  function info(): ShellInfo {
    let accent = '#3478ed'
    try {
      const value = systemPreferences.getAccentColor()
      if (/^[a-f0-9]{8}$/i.test(value)) accent = '#' + value.slice(0, 6)
    } catch { /* Some desktops do not expose an accent. */ }
    return { accent, platform: process.platform, appearance: nativeTheme.themeSource,
      version: app.getVersion(), newDeckFolder: folder, reopenDecks, checkUpdates: updates.checkUpdates,
      update: updates.checkUpdates ? updateNotice(updates.latestRelease, app.getVersion()) : undefined }
  }
  function update(change: { appearance?: ShellInfo['appearance']; directory?: string; reopenDecks?: boolean } & Partial<UpdateState>) {
    const work = queue.then(async () => {
      const appearance = change.appearance ?? nativeTheme.themeSource
      const directory = change.directory ?? folder
      const reopen = change.reopenDecks ?? reopenDecks
      const checks = { checkUpdates: change.checkUpdates ?? updates.checkUpdates, lastChecked: change.lastChecked ?? updates.lastChecked,
        latestRelease: change.latestRelease ?? updates.latestRelease }
      if (typeof reopen !== 'boolean' || typeof checks.checkUpdates !== 'boolean' || !['system','light','dark'].includes(appearance) || !isAbsolute(directory)) throw new Error('Invalid app preferences')
      await atomicWrite(app.getPath('userData'), 'general.json', JSON.stringify({ appearance, directory, reopenDecks: reopen, ...checks }))
      updates = checks
      reopenDecks = reopen
      folder = directory
      nativeTheme.themeSource = appearance
    })
    queue = work.catch(() => {})
    return work.then(info)
  }
  async function load() {
    try {
      const data = JSON.parse(await readFile(join(app.getPath('userData'), 'general.json'), 'utf8'))
      reopenDecks = data.reopenDecks !== false
      updates = { checkUpdates: typeof data.checkUpdates === 'boolean' ? data.checkUpdates : checkUpdatesByDefault,
        lastChecked: typeof data.lastChecked === 'number' ? data.lastChecked : 0,
        latestRelease: typeof data.latestRelease === 'string' ? data.latestRelease : '' }
      if (['system','light','dark'].includes(data.appearance)) nativeTheme.themeSource = data.appearance
      if (typeof data.directory === 'string' && isAbsolute(data.directory)) folder = data.directory
    } catch (error) {
      if (missing(error)) return
      // The user may have turned the check off, and saving its time would replace the file with defaults.
      updates = { ...updates, checkUpdates: false }
      console.warn('Could not load app preferences')
    }
  }
  return { info, update, load, checks: () => updates }
}
