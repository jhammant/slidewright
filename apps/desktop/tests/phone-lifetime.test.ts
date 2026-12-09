import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { PhoneRemote } from '../src/main/features/present/phone'
import type { LinkStatus } from '../src/shared/presentation'
import type { LinkPage } from '../src/main/features/present/link-pages'
import { copySample } from '../../../examples/copy-sample'

// Keep the real session, scoped file reads and export. The socket tests exercise the listener.
const starts = vi.hoisted(() => vi.fn())
let audience: LinkPage | undefined
vi.mock('../src/main/features/present/link', () => ({
  PresentationLink: class {
    remoteUrl = 'test-remote'
    get audienceUrl() { return audience && 'test-audience' }
    count = 0
    start = starts
    setAudience(page?: LinkPage) { audience = page }
    suspendAudience() { audience = undefined }
    stop() { audience = undefined }
  }
}))
let folder: string
let session: DeckSession
let phone: PhoneRemote
async function open(files?: Record<string, string>) {
  vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', '[]')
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
  phone?.stop()
  await session?.close()
  if (folder) await rm(folder, { force: true, recursive: true })
  starts.mockClear()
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
