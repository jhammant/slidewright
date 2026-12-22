import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestPath, resource, serveDeck } from '../src/main/protocol'
import { DeckSession } from '../src/main/session'
import { approveResources, httpsOrigin } from '../src/main/resource-permissions'
import { atomicWrite } from '../src/main/files'
import type { Workcopy } from '../src/main/features/claude/workcopy'

it.each(['../private', '%2e%2e/private', 'assets%2f..%2fsecret', '%2fetc/passwd', '%5cwindows', '.slidewright/backup/file', '%00'])
  ('refuses an unsafe protocol path %s', path => {
    expect(() => requestPath('deck://session/' + path)).toThrow()
  })

it('decodes a deck-relative resource name without its query string', () => {
  expect(requestPath('deck://session/assets/hello%20world.png?v=test')).toBe('assets/hello world.png')
})

let root: string
let deck: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sw-protocol-'))
  deck = join(root, 'deck')
  await mkdir(deck)
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('confines reads and writes through symlinked directories', async () => {
  await writeFile(join(root, 'outside.txt'), 'private')
  await symlink(root, join(deck, 'link'))

  await expect(resource(deck, 'link/outside.txt')).rejects.toThrow('outside folder')
  await expect(atomicWrite(deck, 'link/outside.txt', 'oops')).rejects.toThrow('outside folder')
  expect(await readFile(join(root, 'outside.txt'), 'utf8')).toBe('private')
})

it('serves local assets with their media type', async () => {
  await writeFile(join(deck, 'theme.css'), '.slide {}')

  const response = await resource(deck, 'theme.css')

  expect(response.headers.get('Content-Type')).toBe('text/css')
  expect(await response.text()).toBe('.slide {}')
})

it('rejects a request with no matching session', async () => {
  const response = await serveDeck('deck://other/__page', undefined, root, 'app://editor')
  expect(response.status).toBe(404)
})

it('requires separate, explicit approval for each HTTPS asset origin', async () => {
  await writeFile(join(deck, 'deck.json'), JSON.stringify({ format: 'slidewright/1', title: 'Walk', embeds: ['https://frame.example'] }))
  await writeFile(join(deck, 'slides.html'), '<section class="slide" data-id="map">' +
    '<img src="https://media.example:8443/map.png"><video src="https://media.example:8443/walk.mp4"></video>' +
    '<a href="https://link.example/">Walk</a><iframe data-embed src="https://frame.example/"></iframe></section>')
  await writeFile(join(deck, 'deck.css'), '@import "more.css";')
  await writeFile(join(deck, 'more.css'), '@import "deck.css"; @font-face { src: url(https://fonts.example/font.woff2) }')
  const session = await DeckSession.open(deck, { templates: join(process.cwd(), '../../packages/runtime/themes/default/templates.html') })
  const ask = vi.fn(async (origin: string) => origin === 'https://media.example:8443' ? 'allow' as const : 'deny' as const)
  const policy = async (approved?: string[]) => (await serveDeck('deck://' + session.id + '/__page', session, root, 'app://editor',
    undefined, undefined, declared => declared, approved)).headers.get('Content-Security-Policy')!
  try {
    const before = await policy()
    const approved = await approveResources(session, ask)
    const after = await policy(approved)

    expect(ask.mock.calls.flat()).toEqual(['https://media.example:8443', 'https://fonts.example'])
    expect(before).toContain('frame-src https://frame.example;')
    expect(before.replace('frame-src https://frame.example;', '')).not.toContain('https:')
    for (const kind of ['img', 'media', 'font', 'style']) expect(after).toContain(kind + "-src 'self' https://media.example:8443")
    expect(after).not.toContain('fonts.example')
    expect(after).toContain("script-src 'self';")
    expect(after).toContain("connect-src 'self';")
  } finally { await session.close() }
})

it.each([
  ['https://assets/reveal.js', 'https://assets'], ['https://cdn.example:8443/a.css', 'https://cdn.example:8443'],
  ['https://*.example', undefined], ['https://user:secret@assets/a.js', undefined], ['http://assets/a.js', undefined],
  ['https://bad.example;img-src/a', undefined], ['assets/a.js', undefined]
])('reads the asset origin of %s as %s', (url, origin) => { expect(httpsOrigin(url)).toBe(origin) })

it('asks about a single-word host on an office network and lets it load once approved', async () => {
  await writeFile(join(deck, 'index.html'), '<!doctype html><title>Walk</title><div class="reveal"><div class="slides"><section>Hi</section></div></div>' +
    '<script src="https://assets/reveal.js"></script>')
  const session = await DeckSession.open(deck, { templates: '' })
  try {
    const approved = await approveResources(session, async () => 'allow')
    const response = await serveDeck('deck://' + session.id + '/__page', session, root, 'app://editor', undefined, undefined, undefined, approved)

    expect(approved).toEqual(['https://assets'])
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'self' https://assets 'unsafe-inline';")
  } finally { await session.close() }
})

it('ignores a reveal.js asset whose address carries a login', async () => {
  await writeFile(join(deck, 'index.html'), '<!doctype html><title>Walk</title><div class="reveal"><div class="slides"><section>Hi</section></div></div>' +
    '<script src="https://name:pass@assets/reveal.js"></script><link rel="stylesheet" href="https://cdn.example/reveal.css">')
  const session = await DeckSession.open(deck, { templates: '' })
  const ask = vi.fn(async (_origin: string) => 'allow' as const)
  try {
    const approved = await approveResources(session, ask)

    expect(ask.mock.calls).toEqual([['https://cdn.example']])
    expect(approved).toEqual(['https://cdn.example'])
  } finally { await session.close() }
})

it('restricts third-party resources and scripts to approved exact origins declared by that dialect', async () => {
  const requested = ['https://player.example', 'https://blocked.example', 'https://*.example', 'https://bad.example/;img-src *']
  const session = {
    id: 'session', dialect: { id: 'other' }, doc: { source: '' },
    deck: { resourceOrigins: requested, page: async () => '<html></html>' }
  } as unknown as DeckSession
  const page = async (approved?: string[]) => (await serveDeck('deck://session/__page', session, root, 'app://editor',
    undefined, undefined, undefined, approved)).headers.get('Content-Security-Policy')!

  const denied = await page()
  const policy = await page(['https://player.example', 'https://undeclared.example', ...requested.slice(2)])

  expect(denied).not.toContain('https:')
  for (const kind of ['script', 'img', 'media', 'font', 'style']) expect(policy).toContain(kind + "-src 'self' https://player.example")
  expect(policy.replaceAll('https://player.example', '')).not.toContain('https:')
  expect(policy).toContain("connect-src 'self';")
})

it.each([
  ['', 'live'], ['__history/current/', 'live'], ['__history/saved/', 'saved'], ['__ai/draft/', 'draft']
])('serves the page at /%s from the %s files, with only the approved origins those files declare', async (base, name) => {
  const adapter = (title: string, ...resourceOrigins: string[]) => ({ resourceOrigins, slides: { read: async () => '' },
    page: async () => '<html><title>' + title + '</title></html>' })
  // The saved version and the working copy lack one approved origin and add one the deck was never approved for.
  const changed = (title: string) => adapter(title, 'https://player.example', 'https://added.example')
  const session = {
    id: 'session', dialect: { id: 'other' }, doc: { source: '' }, deck: adapter('live', 'https://player.example', 'https://live.example'),
    openCopy: async () => changed('draft'),
    versions: { previewFor: async (id: string) => id === 'saved' ? { files: {}, adapter: changed('saved') } : undefined }
  } as unknown as DeckSession
  const work = { id: 'draft', dir: deck, root } as unknown as Workcopy

  const response = await serveDeck('deck://session/' + base + '__page?mode=edit', session, root, 'app://editor',
    work, undefined, undefined, ['https://player.example', 'https://live.example'])

  const policy = response.headers.get('Content-Security-Policy')!
  expect(await response.text()).toContain('<title>' + name + '</title>')
  expect(policy).toContain("script-src 'self' https://player.example " + (name === 'live' ? 'https://live.example ' : '') + "'unsafe-inline';")
  expect(policy).not.toContain('added.example')
})
