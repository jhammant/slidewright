import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { serveDeck } from '../src/main/protocol'
import { retain } from '../src/main/features/history/retention'
import { copySample } from '../../../examples/copy-sample'

const hour = 3_600_000, day = hour * 24, now = Date.UTC(2026, 11, 9, 12)
const sizes = new Map([['shared', 5], ['other', 4], ['third', 6]])
function version(age: number, hash = 'shared', name?: string) {
  return { time: now - age, files: { source: hash }, name }
}

it('retains recent edits, the last per older hour and day, and named versions', () => {
  const entries = [version(0), version(hour / 4), version(day), version(day + 1), version(day + 2),
    version(day + 3, 'shared', 'Review'), version(7 * day), version(8 * day + 1), version(8 * day + 2)]
  const kept = retain([...entries].reverse(), sizes, now)
  expect(kept).toEqual([0, 1, 2, 3, 5, 6, 7].map(i => entries[i]))
})

it('enforces the count cap, evicting the oldest unnamed entries', () => {
  const entries = Array.from({ length: 302 }, (_, i) => version(i, 'shared', i === 301 ? 'First' : undefined))
  const kept = retain(entries, sizes, now)
  expect(kept).toHaveLength(300)
  expect(kept).toContain(entries[301])
  expect(kept).not.toContain(entries[299])
  expect(kept).not.toContain(entries[300])
})

it('counts shared blobs once and protects named entries at the byte limit', () => {
  const entries = [version(0, 'shared'), version(1, 'other'), version(2, 'shared'), version(3, 'third', 'First')]
  const kept = retain(entries, sizes, now, 300, 11)
  expect(kept).toEqual([entries[0], entries[3]])
  expect(() => retain([entries[3]!], sizes, now, 300, 5)).toThrow('full')
})

let dir: string, session: DeckSession | undefined
let errors: Error[]
const templates = resolve('../../packages/runtime/themes/default/templates.html')
const file = (path: string) => join(dir, path)
const disk = (path: string) => readFile(file(path))
const history = (path: string) => file('.slidewright/history/' + path)
async function open() {
  session = await DeckSession.open(dir, { templates, error: e => errors.push(e), debounce: 500 })
  return session
}
beforeEach(async () => {
  errors = []
  dir = await mkdtemp(join(tmpdir(), 'sw-versions-'))
})
afterEach(async () => {
  await session?.close()
  session = undefined
  vi.unstubAllEnvs()
  await rm(dir, { force: true, recursive: true })
})
async function native() {
  await copySample(dir)
  return open()
}

it('deduplicates repeated saves, reuses blobs, and collects the last unreferenced blob on delete', async () => {
  const s = await native()
  const [first] = await s.versions.store.list()
  await s.saveVersion('First draft')
  await s.saveVersion('First draft')
  await s.rename('Second draft')
  await s.saveVersion()

  const [second, original] = await s.versions.store.list()
  expect(original).toMatchObject({ id: first!.id, name: 'First draft' })
  expect(second!.files['slides.html']).toBe(first!.files['slides.html'])
  // Includes the sample's blocks/tide-count.js and .css.
  expect(await readdir(history('blobs'))).toHaveLength(7)
  await s.versions.store.rename(second!.id, 'Review')
  expect((await s.versions.list())[0]?.name).toBe('Review')
  await s.versions.store.delete(second!.id)
  expect(await readdir(history('blobs'))).toHaveLength(6)
  expect(await s.versions.list()).toHaveLength(1)
})

it('restores every source file byte for byte and undoes the restore in one step', async () => {
  await copySample(dir)
  const originals = new Map<string, Buffer>()
  for (const path of ['slides.html', 'deck.json', 'deck.css', 'deck.js']) {
    const bytes = Buffer.from((await disk(path)).toString().trimEnd().replace(/\r?\n/g, '\r\n'))
    await writeFile(file(path), bytes)
    originals.set(path, bytes)
  }
  const s = await open()
  const [first] = await s.versions.store.list()
  await s.close()
  const edited = new Map<string, Buffer>()
  for (const [path, original] of originals) {
    const bytes = Buffer.concat([original, Buffer.from('\n')])
    edited.set(path, bytes)
    await writeFile(file(path), bytes)
  }
  await rm(file('assets/inlet.svg'))
  const changedAsset = Buffer.from([0, 1, 0xff])
  await writeFile(file('assets/survey.svg'), changedAsset)
  const reopened = await open()

  const missing = await reopened.restoreVersion(first!.id)

  for (const [path, bytes] of originals) expect(await disk(path)).toEqual(bytes)
  expect(missing).toEqual(['assets/inlet.svg'])
  expect(await disk('assets/survey.svg')).toEqual(changedAsset)
  await reopened.travel(false)
  await reopened.flush()
  for (const [path, bytes] of edited) expect(await disk(path)).toEqual(bytes)
  expect(await disk('assets/inlet.svg').catch(() => null)).toBeNull()
  expect(errors).toEqual([])
})

it('restores a removed slide at its old position and reports changed, added and removed slides', async () => {
  const s = await native()
  const [v] = await s.versions.list()
  const original = s.doc.slideHtml('inlet')
  const at = s.doc.slide('inlet')!.index
  await s.apply([{ type: 'deleteSlide', id: 'inlet' }, { type: 'duplicateSlide', id: 'folder', newId: 'copy' },
    { type: 'setText', ref: { slide: 'welcome', k: 'title' }, text: 'Edited' }], 'Edit slides')
  const present = s.doc.source

  expect((await s.versions.list())[0]!.summary).toEqual({ changed: 1, added: 1, removed: 1 })
  await s.restoreVersion(v!.id, 'inlet')

  expect(s.doc.slideHtml('inlet')).toBe(original)
  expect(s.doc.slide('inlet')!.index).toBe(at)
  expect(s.doc.slide('copy')).toBeDefined()
  expect(s.doc.slideHtml('welcome')).toContain('Edited')
  expect((await s.versions.list())[0]?.reason).toBe('restore')
  await s.travel(false)
  expect(s.doc.source).toBe(present)
})

it.each(['damaged', 'missing'])('recovers independent version records when the index is %s', async damage => {
  const s = await native()
  await s.rename('Review copy')
  await s.saveVersion('Review')
  const expected = await s.versions.list()
  await s.close()
  if (damage === 'damaged') await writeFile(history('index.json'), '{')
  else await rm(history('index.json'))
  await writeFile(history('versions/broken.json'), '{')

  const reopened = await open()

  expect(await reopened.versions.list()).toEqual(expected)
  expect(errors).toHaveLength(1)
  expect(errors[0]!.message).toContain('Recovered 2')
  expect(JSON.parse(await readFile(history('index.json'), 'utf8'))).toHaveLength(2)
})

it('versions exactly the Reveal inventory and serves old source and resources read-only', async () => {
  await cp(resolve('tests/fixtures/reveal-flat'), dir, { recursive: true })
  await writeFile(file('private.txt'), 'unrelated')
  const s = await open()
  const [v] = await s.versions.store.list()
  const original = await disk('index.html')
  await s.apply({ type: 'setText', ref: { slide: 'dawn', path: [0] }, text: 'Sunrise' }, 'Edit')
  await s.versions.select(v!.id)
  const base = 'deck://' + s.id + '/__history/' + v!.id + '/'
  const request = (path: string) => serveDeck(base + path, s, '', 'app://editor')

  const page = await (await request('__page?mode=edit')).text()

  expect(Object.keys(v!.files).sort()).toEqual(['index.html', 'reveal-test-stand-in.js'])
  expect(page).toContain('Dawn')
  expect(page).not.toContain('Sunrise')
  expect(page).not.toContain('__editor/agent.js')
  expect((await request('reveal-test-stand-in.js')).status).toBe(200)
  expect((await request('private.txt')).status).toBe(404)
  await s.restoreVersion(v!.id)
  expect(await disk('index.html')).toEqual(original)
  expect(await disk('private.txt')).toEqual(Buffer.from('unrelated'))
})

it('saves the pre-watcher editor state and saves edited bytes on window close', async () => {
  const s = await native()
  const original = s.doc.source
  await s.apply({ type: 'deleteSlide', id: 'inlet' }, 'Remove slide')
  const local = s.doc.source
  await writeFile(file('slides.html'), original + '\n<!-- outside -->')

  await s.flush()
  await s.close()

  const [closed, external] = await s.versions.store.list()
  expect(external?.reason).toBe('external')
  expect((await s.versions.store.read(external!.id)).bytes.get('slides.html')!.toString()).toBe(local)
  expect(closed?.reason).toBe('close')
  expect((await s.versions.store.read(closed!.id)).bytes.get('slides.html')).toEqual(await disk('slides.html'))
})

it('saves edited generations on the test interval and excludes oversized files and media', async () => {
  vi.stubEnv('SLIDEWRIGHT_TEST_HISTORY_INTERVAL_MS', '30')
  await copySample(dir)
  await writeFile(file('deck.js'), Buffer.alloc(2 * 1024 * 1024 + 1, 32))
  const s = await open()

  await s.rename('Interval edit')

  await vi.waitFor(async () => expect((await s.versions.list())[0]?.reason).toBe('interval'))
  const [entry] = await s.versions.store.list()
  expect(entry!.assets['deck.js']!.size).toBe(2 * 1024 * 1024 + 1)
  expect(entry!.assets['assets/inlet.svg']!.hash).toMatch(/^[a-f0-9]{64}$/)
  expect(await readdir(history('blobs'))).not.toContain(entry!.assets['deck.js']!.hash)
})

it('opens the deck even when private history storage cannot be written and reports it once', async () => {
  await copySample(dir)
  await writeFile(file('.slidewright-blocker'), '')
  await mkdir(file('.slidewright'))
  await symlink(file('.slidewright-blocker'), file('.slidewright/history'))

  const s = await open()
  await s.rename('Still editable')
  await s.close()

  expect(s.state.manifest.title).toBe('Still editable')
  expect(errors).toHaveLength(1)
})

it('keeps a current-only sidecar in the safety version and returns it on undo', async () => {
  await copySample(dir)
  await rm(file('deck.js'))
  const s = await open()
  const [original] = await s.versions.list()
  const js = Buffer.from('// Added later\r\nvoid 0')
  await writeFile(file('deck.js'), js)

  await s.restoreVersion(original!.id)

  await expect(disk('deck.js')).rejects.toMatchObject({ code: 'ENOENT' })
  const [saved] = await s.versions.list()
  expect((await s.versions.store.read(saved!.id)).bytes.get('deck.js')).toEqual(js)
  await s.travel(false)
  await s.flush()
  expect(await disk('deck.js')).toEqual(js)
})

it('records the exact pre-accept source and ignores a proposal that made no changes', async () => {
  const s = await native()
  await s.rename('Ready for review')
  const prior = s.doc.source
  const { doc } = s.doc.apply({ type: 'setText', ref: { slide: 'welcome', k: 'title' }, text: 'Revised' })
  await s.batch('Claude proposal', [], async () => ({ doc: s.doc, changes: new Map() }), 'claude')
  expect(await s.versions.list()).toHaveLength(1)

  await s.batch('Claude proposal', [], async () => ({ doc, changes: new Map() }), 'claude')

  const [before] = await s.versions.list()
  expect(before?.reason).toBe('claude')
  const { bytes } = await s.versions.store.read(before!.id)
  expect(bytes.get('slides.html')?.toString()).toBe(prior)
  expect(bytes.get('deck.json')?.toString()).toContain('Ready for review')
  expect(s.doc.source).toContain('>Revised</h1>')
})

it('can restore a Reveal version whose original script is still present but no longer referenced', async () => {
  await cp(resolve('tests/fixtures/reveal-flat'), dir, { recursive: true })
  const s = await open()
  const [original] = await s.versions.list()
  const source = await disk('index.html')
  const script = await disk('reveal-test-stand-in.js')
  await s.close()
  const edited = source.toString().replace('<script src="reveal-test-stand-in.js"></script>', '')
  await writeFile(file('index.html'), edited)
  const reopened = await open()

  await reopened.restoreVersion(original!.id)
  expect(await disk('index.html')).toEqual(source)
  await reopened.travel(false)
  await reopened.flush()

  expect(await disk('index.html')).toEqual(Buffer.from(edited))
  expect(await disk('reveal-test-stand-in.js')).toEqual(script)
})
