import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import type { LanAddress } from '../src/main/features/present/network'
import { PhoneRemote } from '../src/main/features/present/phone'
import type { LinkStatus } from '../src/shared/presentation'
import type { LinkPage } from '../src/main/features/present/link-pages'
import { copySample } from '../../../examples/copy-sample'

// Keep the real session, scoped file reads and export. The socket tests exercise the listener.
const watch = vi.hoisted(() => vi.fn(() => Object.assign(new EventEmitter(), { kill: vi.fn() })))
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: watch }))
const starts = vi.hoisted(() => vi.fn())
const stops = vi.hoisted(() => vi.fn())
const signature = vi.hoisted(() => vi.fn(async (_name: string): Promise<string | undefined> => 'home'))
const available = vi.hoisted(() => ({ current: [] as LanAddress[] }))
let audience: LinkPage | undefined
vi.mock('../src/main/features/present/network', () => ({
  lanAddresses: () => available.current,
  networkSignature: signature,
  selectAddress: (addresses: typeof available.current, requested?: string) => {
    const selected = requested === undefined ? addresses[0] : addresses.find(entry => entry.address === requested)
    if (!selected) throw new Error('That network address is no longer available.')
    return selected
  }
}))
vi.mock('../src/main/features/present/link', () => ({
  PresentationLink: class {
    remoteUrl = 'test-remote'
    get audienceUrl() { return audience && 'test-audience' }
    count = 0
    start = starts
    setAudience(page?: LinkPage) { audience = page }
    suspendAudience() { audience = undefined }
    stop = () => { stops(); audience = undefined }
  }
}))
let folder: string
let session: DeckSession
let phone: PhoneRemote
async function open(files?: Record<string, string>) {
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', '[]')
  available.current = [{ name: 'Loopback', address: '127.0.0.1', netmask: '255.0.0.0' }]
  folder = await mkdtemp(join(tmpdir(), 'sw-talking-'))
  if (files) {
    for (const [name, value] of Object.entries(files)) await writeFile(join(folder, name), value)
  } else await copySample(folder)
  session = await DeckSession.open(folder, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
  const status = vi.fn<(value: LinkStatus) => void>()
  phone = new PhoneRemote(session, () => { throw new Error('No phone connected') }, vi.fn(), status)
  return status
}
afterEach(async () => {
  vi.useRealTimers()
  phone?.stop()
  await session?.close()
  if (folder) await rm(folder, { force: true, recursive: true })
  watch.mockClear()
  signature.mockReset().mockResolvedValue('home')
  starts.mockClear()
  stops.mockClear()
  vi.unstubAllEnvs()
})

it('opens the sheet offline, builds the real audience copy only on request and discards a pending export on stop', async () => {
  const status = await open()
  phone.status()
  expect(starts).not.toHaveBeenCalled()
  expect(status.mock.lastCall?.[0].remoteUrl).toBeUndefined()

  await phone.start()
  expect(audience).toBeUndefined()
  await phone.audience(true)

  expect(audience?.html).toContain('Salt Reed Inlet')
  expect(audience?.html).not.toContain('Let people look for a moment.')
  expect(audience?.html).not.toContain('The high-water route')
  const rebuilding = phone.audience(true)
  phone.stop()
  await rebuilding
  phone.status()
  expect(audience).toBeUndefined()
  expect(status.mock.lastCall?.[0].remoteUrl).toBeUndefined()
})

it.each([{ netmask: '255.255.0.0' }, { mac: '22:11:22:33:44:55' }])('revokes URLs on an interface change %o', async change => {
  const status = await open()
  vi.useFakeTimers()
  await phone.start()

  available.current = [{ ...available.current[0]!, ...change }]
  vi.advanceTimersByTime(1000)

  expect(stops).toHaveBeenCalledOnce()
  expect(status.mock.lastCall?.[0]).toMatchObject({ remoteUrl: undefined, audienceUrl: undefined, audienceEnabled: false })
})

it.runIf(process.platform === 'darwin').each([undefined, 'cafe'])('revokes both links on a move to network %s with identical addresses', async moved => {
  const status = await open()
  available.current = [{ name: 'en0', address: '192.168.1.5', netmask: '255.255.255.0' }]
  await phone.start()
  await phone.audience(true)
  expect(status.mock.lastCall?.[0].audienceUrl).toBeDefined()
  const watcher = watch.mock.results[0]!.value
  signature.mockResolvedValue(moved)

  watcher.emit('exit', 0)
  await vi.waitFor(() => expect(stops).toHaveBeenCalled())

  expect(watch).toHaveBeenCalledWith('/usr/bin/notifyutil', ['-q', '-1', 'com.apple.system.config.network_change'], { stdio: 'ignore' })
  expect(stops).toHaveBeenCalledOnce()
  expect(status.mock.lastCall?.[0]).toMatchObject({ remoteUrl: undefined, audienceUrl: undefined, audienceEnabled: false })
  expect(audience).toBeUndefined()
})

it.runIf(process.platform === 'darwin')('keeps the codes and keeps listening when a notification is about something else', async () => {
  const status = await open()
  available.current = [{ name: 'en0', address: '192.168.1.5', netmask: '255.255.255.0' }]
  await phone.start()

  watch.mock.results[0]!.value.emit('exit', 0)
  await vi.waitFor(() => expect(signature).toHaveBeenCalledTimes(2))
  await Promise.resolve()

  expect(stops).not.toHaveBeenCalled()
  expect(status.mock.lastCall?.[0].remoteUrl).toBe('test-remote')
  signature.mockResolvedValue('cafe')
  watch.mock.results[1]!.value.emit('exit', 0)
  await vi.waitFor(() => expect(stops).toHaveBeenCalledOnce())
})

it.runIf(process.platform === 'darwin')('ignores a previous watcher after restart and fails closed on watcher errors', async () => {
  const status = await open()
  available.current = [{ name: 'en0', address: '192.168.1.5', netmask: '255.255.255.0' }]
  await phone.start()
  const first = watch.mock.results[0]!.value

  phone.stop()
  await phone.start()
  first.emit('exit', null)
  const restarted = status.mock.lastCall?.[0].remoteUrl
  watch.mock.results[1]!.value.emit('error', new Error('Watcher unavailable'))

  expect(first.kill).toHaveBeenCalledOnce()
  expect(restarted).toBe('test-remote')
  expect(stops).toHaveBeenCalledTimes(2)
  expect(status.mock.lastCall?.[0].remoteUrl).toBeUndefined()
})

it('keeps the clicker available for a dialect whose player needs an external script', async () => {
  const status = await open({ 'index.html': '<html><head><title>Coastal walk</title></head><body>' +
    '<div class="reveal"><div class="slides"><section data-id="ridge">Ridge</section></div></div>' +
    '<script src="https://example.invalid/player.js"></script></body></html>' })

  await phone.start()
  phone.status()

  expect(status.mock.lastCall?.[0]).toMatchObject({ remoteUrl: 'test-remote', audienceReason: expect.stringContaining('single-file') })
  expect(audience).toBeUndefined()
})

it('refuses an audience export that attempts to embed the slide source as a public asset', async () => {
  const status = await open({ 'deck.json': '{"format":"slidewright/1","title":"Walk"}',
    'slides.html': '<section class="slide" data-id="ridge"><img src="slides.html"><aside class="notes">Private</aside></section>' })

  await phone.start()
  await phone.audience(true)

  expect(audience).toBeUndefined()
  expect(status.mock.lastCall?.[0]).toMatchObject({ remoteUrl: 'test-remote', audienceError: expect.stringContaining('self-contained') })
})
