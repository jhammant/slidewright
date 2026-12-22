import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { serveDeck } from '../src/main/protocol'
import { askForEmbeds, EmbedPermissions } from '../src/main/features/embeds/permissions'
import { createWorkcopy, disposeWorkcopy, readWorkingFiles } from '../src/main/features/claude/workcopy'
import { Proposal } from '../src/main/features/claude/proposal'
import { copySlides } from '../src/main/slide-clipboard'

const templates = resolve('../../packages/runtime/themes/default/templates.html')
const slide = '<section class="slide" data-id="calc">\n  <div data-block="cost" data-k="cost"><p>Five people cost 300,000 a year</p></div>\n</section>\n'
const script = 'deck.block("cost", (el, api) => { el.querySelector("p").textContent = "Live" })\n'
const policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'; frame-ancestors app://editor"
let root: string
const sessions: DeckSession[] = []

async function deck(name: string, manifest: object = {}, files: Record<string, string> = {}) {
  const dir = join(root, name)
  await mkdir(join(dir, 'blocks'), { recursive: true })
  await writeFile(join(dir, 'deck.json'), JSON.stringify({ format: 'slidewright/1', title: 'Fictional costs', ...manifest }))
  await writeFile(join(dir, 'slides.html'), slide)
  await writeFile(join(dir, 'blocks/cost.js'), script)
  for (const [path, text] of Object.entries(files)) await writeFile(join(dir, path), text)
  const session = await DeckSession.open(dir, { templates })
  sessions.push(session)
  return session
}
async function page(session: DeckSession, embeds?: (declared: string[]) => string[]) {
  const response = await serveDeck('deck://' + session.id + '/__page?mode=present', session, resolve('../../packages'), 'app://editor', undefined, undefined, embeds)
  return { csp: response.headers.get('Content-Security-Policy'), html: await response.text() }
}

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'sw-blocks-')) })
afterEach(async () => {
  await Promise.all(sessions.splice(0).map(session => session.close()))
  await rm(root, { recursive: true, force: true })
})

it('serves a deck without embeds with the expected asset policy and links its block script', async () => {
  const session = await deck('plain')

  const { csp, html } = await page(session, () => ['https://demo.example.com'])

  expect(csp).toBe(policy)
  expect(html).toContain('<script src="/blocks/cost.js"></script>')
})

it('adds only the allowed origins the deck declares to frame-src and leaves the rest of the policy alone', async () => {
  const session = await deck('web', { embeds: ['https://demo.example.com', 'https://other.example.com'] })
  const permissions = new EmbedPermissions(root)
  await permissions.decide(session.dir, 'https://demo.example.com', true)
  await permissions.decide(session.dir, 'https://other.example.com', false)
  await permissions.decide(session.dir, 'https://unlisted.example.com', true)

  const allowed = await page(session, declared => permissions.allowed(session.dir, declared))
  const refused = await page(session, () => [])

  expect(allowed.csp).toBe(policy.replace("frame-src 'none'", 'frame-src https://demo.example.com'))
  expect(refused.csp).toBe(policy)
})

it('remembers one answer per deck folder and origin, and asks again after a revoke', async () => {
  const permissions = new EmbedPermissions(root)
  const ask = vi.fn(async (host: string) => host === 'demo.example.com')
  const origins = ['https://demo.example.com', 'http://localhost:5173', 'https://demo.example.com']

  const first = await askForEmbeds(permissions, '/decks/a', origins, ask)
  const second = await askForEmbeds(permissions, '/decks/a', origins, ask)
  const reloaded = new EmbedPermissions(root)
  await reloaded.load()
  await reloaded.revoke('/decks/a', 'https://demo.example.com')
  const again = reloaded.undecided('/decks/a', origins)

  expect([first, second]).toEqual([true, false])
  expect(ask.mock.calls.map(call => call[0])).toEqual(['demo.example.com', 'localhost:5173'])
  expect(reloaded.allowed('/decks/a')).toEqual([])
  expect(reloaded.list()).toEqual([{ folder: '/decks/a', origin: 'http://localhost:5173', allowed: false }])
  expect(again).toEqual(['https://demo.example.com'])
  expect(permissions.allowed('/decks/b')).toEqual([])
  expect(() => permissions.decide('/decks/a', 'https://*.example.com', true)).toThrow()
})

it('puts blocks/* in the Claude working copy and proposes new and changed block files', async () => {
  const session = await deck('claude', {}, { 'blocks/cost.css': '.cost { color: teal }' })
  const work = await createWorkcopy(session)
  try {
    await writeFile(join(work.dir, 'blocks/cost.js'), script.replace('Live', 'Seven people'))
    await writeFile(join(work.dir, 'blocks/poll.js'), 'deck.block("poll", () => {})\n')

    const proposal = new Proposal(work, await readWorkingFiles(work))

    expect([...work.base.keys()]).toEqual(expect.arrayContaining(['blocks/cost.js', 'blocks/cost.css']))
    expect(proposal.files.sort()).toEqual(['blocks/cost.js', 'blocks/poll.js'])
  } finally { await disposeWorkcopy(work) }
})

it('carries block files when a slide is pasted into another deck, renaming on a clash with different bytes', async () => {
  const source = await deck('source', {}, { 'blocks/cost.css': '.cost {}' })
  const same = await deck('same')
  const clash = await deck('clash')
  await writeFile(join(clash.dir, 'blocks/cost.js'), 'deck.block("cost", () => {})\n')
  await clash.flush()
  const copy = await copySlides([source.doc.slideHtml('calc')], source.files)

  await same.paste(copy, 0)
  await clash.paste(copy, 0)
  await Promise.all([same.flush(), clash.flush()])

  expect([...copy.assets.keys()].sort()).toEqual(['blocks/cost.css', 'blocks/cost.js'])
  expect(same.doc.slideHtml('calc-2')).toContain('data-block="cost"')
  expect(await readFile(join(same.dir, 'blocks/cost.css'), 'utf8')).toBe('.cost {}')
  expect(clash.doc.slideHtml('calc-2')).toContain('data-block="cost-2"')
  expect(await readFile(join(clash.dir, 'blocks/cost-2.js'), 'utf8')).toBe(script)
  expect(await readFile(join(clash.dir, 'blocks/cost.js'), 'utf8')).toBe('deck.block("cost", () => {})\n')
})

it('edits markup and block files as one undo, and finds files left unused by a delete', async () => {
  const session = await deck('edit', {}, { 'blocks/cost.css': '.cost {}' })
  const before = await readFile(join(session.dir, 'slides.html'), 'utf8')
  const ref = { slide: 'calc', k: 'cost' }

  const unused = session.unusedBlockFiles([{ type: 'removeElement', ref }])
  await session.applyBlockFiles([{ type: 'setInnerHtml', ref, html: '<p>Six people</p>' }], 'Edit block source', { 'blocks/cost.js': '// new\n', 'blocks/cost.css': null })
  await session.flush()
  const edited = [await readFile(join(session.dir, 'blocks/cost.js'), 'utf8'), session.doc.slideHtml('calc')]
  await session.travel(false)
  await session.flush()

  expect(unused.sort()).toEqual(['blocks/cost.css', 'blocks/cost.js'])
  expect(edited).toEqual(['// new\n', slide.trim().replace('<p>Five people cost 300,000 a year</p>', '<p>Six people</p>')])
  expect(await readFile(join(session.dir, 'slides.html'), 'utf8')).toBe(before)
  expect(await readFile(join(session.dir, 'blocks/cost.css'), 'utf8')).toBe('.cost {}')
  await expect(session.applyBlockFiles([], 'Nope', { 'deck.js': 'x' })).rejects.toThrow('Only block files')
})

it('inserts a web page and lists its origin in deck.json as one undo', async () => {
  const session = await deck('insert')
  const manifest = await readFile(join(session.dir, 'deck.json'), 'utf8')

  const ref = await session.insertEmbed('calc', 'https://demo.example.com/live?view=1&x=2', 'https://demo.example.com')
  await session.flush()
  const listed = JSON.parse(await readFile(join(session.dir, 'deck.json'), 'utf8')).embeds
  const html = session.doc.slideHtml('calc')
  await session.travel(false)
  await session.flush()

  expect(ref.k).toBeTruthy()
  expect(listed).toEqual(['https://demo.example.com'])
  expect(html).toContain('<iframe data-embed src="https://demo.example.com/live?view=1&amp;x=2"')
  expect(html).toContain('sandbox="allow-scripts allow-same-origin" allow=""')
  expect(session.state.issues.filter(issue => issue.severity === 'error')).toEqual([])
  expect(await readFile(join(session.dir, 'deck.json'), 'utf8')).toBe(manifest)
})
