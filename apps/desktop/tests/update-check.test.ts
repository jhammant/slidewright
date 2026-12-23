import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { preferences } from '../src/main/preferences'
import { checkForUpdate, checkUpdatesByDefault, updateNotice } from '../src/main/update-check'

const { mkdtemp, readFile, rm, writeFile } = files
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof files>()
  return { ...real, readFile: vi.fn(real.readFile) }
})
const mocks = vi.hoisted(() => ({ profile: '', version: '0.1.1' }))
vi.mock('electron', () => ({
  app: { getPath: () => mocks.profile, getVersion: () => mocks.version },
  nativeTheme: { themeSource: 'system' }, systemPreferences: { getAccentColor: () => '3478edff' }
}))

const day = 24 * 60 * 60 * 1000
const start = Date.UTC(2030, 0, 1)
const page = 'https://github.com/jhammant/slidewright/releases/tag/'
const release = (tag: unknown) => vi.fn<typeof fetch>(async () =>
  Response.json({ tag_name: tag, html_url: 'https://example.com/elsewhere' }))

function setup(request: typeof fetch, state: { checkUpdates?: boolean; lastChecked?: number; latestRelease?: string } = {}) {
  const stored = { checkUpdates: true, lastChecked: 0, latestRelease: '', ...state }
  return { stored, check: (options: { packaged?: boolean; now?: number } = {}) => checkForUpdate({
    packaged: options.packaged ?? true, current: '0.1.1', state: stored, fetch: request, now: () => options.now ?? start, timeout: 20,
    save: async change => { Object.assign(stored, change) }
  }) }
}

beforeEach(async () => { mocks.profile = await mkdtemp(join(tmpdir(), 'slidewright-update-')); mocks.version = '0.1.1' })
afterEach(() => rm(mocks.profile, { recursive: true, force: true }))

it('gives one notice for a newer release, linking to its page on GitHub and not to an address in the answer', async () => {
  const request = release('v0.10.0')
  const { stored, check } = setup(request)

  const notice = await check()

  expect(notice).toEqual({ version: '0.10.0', url: page + 'v0.10.0' })
  expect(stored).toEqual({ checkUpdates: true, lastChecked: start, latestRelease: 'v0.10.0' })
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0]![0]).toBe('https://api.github.com/repos/jhammant/slidewright/releases/latest')
  // Nothing but the request: no headers, body or method of our own.
  expect(Object.keys(request.mock.calls[0]![1]!)).toEqual(['signal'])
})

it.each(['v0.1.1', '0.1.1', 'v0.1.0', 'v0.0.9', 'nightly', 'v0.2', 'v0.2.0-beta.1', 'v0.2.0/../../../elsewhere', 'v0.2.0\n', '', null, 2, ['v0.2.0']])(
  'gives no notice for the tag %j', async tag => {
    const { stored, check } = setup(release(tag), { latestRelease: 'v0.3.0' })

    expect(await check()).toBeUndefined()
    // A release that was withdrawn stops being announced.
    expect(updateNotice(stored.latestRelease, '0.1.1')).toBeUndefined()
  })

it.each<[string, typeof fetch]>([
  ['an HTTP error', async () => Response.json({ tag_name: 'v0.2.0' }, { status: 403 })],
  ['a network failure', async () => { throw new TypeError('fetch failed') }],
  ['an answer that is not JSON', async () => new Response('<html>')],
  ['an empty answer', async () => Response.json(null)],
  ['a timeout', (_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
  })]
])('stays silent after %s and asks again only the next day', async (_name, answer) => {
  const request = vi.fn(answer)
  const { check } = setup(request)

  expect(await check()).toBeUndefined()
  expect(await check({ now: start + day - 1 })).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(1)
  await check({ now: start + day })
  expect(request).toHaveBeenCalledTimes(2)
})

it('makes no request when the setting is off, in a development run or within a day of the last check', async () => {
  const request = release('v0.2.0')

  expect(await setup(request, { checkUpdates: false }).check()).toBeUndefined()
  expect(await setup(request).check({ packaged: false })).toBeUndefined()
  expect(await setup(request, { lastChecked: start - day + 1 }).check()).toBeUndefined()

  expect(request).not.toHaveBeenCalled()
})

it('keeps announcing a known release until the next check, and checks again if the clock was ahead', async () => {
  const request = release('v0.2.0')

  expect(await setup(request, { lastChecked: start - 1, latestRelease: 'v0.2.0' }).check()).toMatchObject({ version: '0.2.0' })
  expect(request).not.toHaveBeenCalled()
  await setup(request, { lastChecked: start + day }).check()
  expect(request).toHaveBeenCalledTimes(1)
})

it('makes no request when the time of the check cannot be saved', async () => {
  const request = release('v0.2.0')

  const notice = await checkForUpdate({ packaged: true, current: '0.1.1', state: { checkUpdates: true, lastChecked: 0, latestRelease: '' },
    fetch: request, now: () => start, save: async () => { throw new Error('Disk full') } })

  expect(notice).toBeUndefined()
  expect(request).not.toHaveBeenCalled()
})

it('keeps the setting and the last check with the other preferences, and drops the notice once updated or turned off', async () => {
  const first = preferences()
  await first.load()
  expect(first.info()).toMatchObject({ checkUpdates: checkUpdatesByDefault })
  expect(first.info().update).toBeUndefined()

  await first.update({ checkUpdates: true, lastChecked: start, latestRelease: 'v0.2.0' })
  await first.update({ appearance: 'dark' })
  const second = preferences()
  await second.load()

  expect(second.checks()).toEqual({ checkUpdates: true, lastChecked: start, latestRelease: 'v0.2.0' })
  expect(second.info().update).toEqual({ version: '0.2.0', url: page + 'v0.2.0' })
  mocks.version = '0.2.0'
  expect(second.info().update).toBeUndefined()
  mocks.version = '0.1.1'
  expect((await second.update({ checkUpdates: false })).update).toBeUndefined()
  expect(JSON.parse(await readFile(join(mocks.profile, 'general.json'), 'utf8'))).toMatchObject({ checkUpdates: false, appearance: 'dark' })
})

it('ignores damaged update details in the preferences file', async () => {
  await writeFile(join(mocks.profile, 'general.json'), JSON.stringify({ reopenDecks: false, checkUpdates: 'no', lastChecked: 'soon', latestRelease: 7 }))
  const prefs = preferences()

  await prefs.load()

  expect(prefs.checks()).toEqual({ checkUpdates: checkUpdatesByDefault, lastChecked: 0, latestRelease: '' })
  expect(prefs.info().reopenDecks).toBe(false)
})

/** What the app does when it starts: load the preferences, then look for a new version. */
async function startApp(request: typeof fetch) {
  const prefs = preferences()
  await prefs.load()
  await checkForUpdate({ packaged: true, current: '0.1.1', state: prefs.checks(), save: prefs.update, fetch: request, now: () => start })
  return prefs
}

it('leaves preferences it could not read alone, and makes no request', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const file = join(mocks.profile, 'general.json')
  const saved = JSON.stringify({ appearance: 'dark', directory: mocks.profile, reopenDecks: false, checkUpdates: false, lastChecked: 0, latestRelease: '' })
  await writeFile(file, saved)
  const request = release('v0.2.0')
  vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('Input/output error'), { code: 'EIO' }))

  const prefs = await startApp(request)

  expect(request).not.toHaveBeenCalled()
  expect(await readFile(file, 'utf8')).toBe(saved)
  expect(prefs.info()).toMatchObject({ checkUpdates: false })
  // Changing something else must not switch the check on for the next start.
  await prefs.update({ appearance: 'light' })
  await startApp(request)
  expect(request).not.toHaveBeenCalled()
})

it('leaves a damaged preferences file alone until the user changes a setting', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const file = join(mocks.profile, 'general.json')
  await writeFile(file, '{"checkUpdates":fal')
  const request = release('v0.2.0')

  const prefs = await startApp(request)

  expect(request).not.toHaveBeenCalled()
  expect(await readFile(file, 'utf8')).toBe('{"checkUpdates":fal')
  await prefs.update({ checkUpdates: true })
  await startApp(request)
  expect(request).toHaveBeenCalledTimes(1)
})

it('checks on the first start, when there is no preferences file yet', async () => {
  const request = release('v0.2.0')

  const prefs = await startApp(request)

  expect(request).toHaveBeenCalledTimes(1)
  expect(prefs.info().update).toMatchObject({ version: '0.2.0' })
})
