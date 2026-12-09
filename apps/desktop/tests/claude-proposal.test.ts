import { mkdtemp, readFile, rm, writeFile, mkdir, stat, utimes } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DeckDoc } from '@slidewright/core'
import { shareHtml } from 'slidewright/decks'
import { DeckSession } from '../src/main/session'
import { FakeBackend } from '../src/main/features/claude/fake'
import { Proposal } from '../src/main/features/claude/proposal'
import { scopePrompt, systemPrompt } from '../src/main/features/claude/prompt'
import { collectOldRuns, createWorkcopy, disposeWorkcopy, readWorkingFiles, type Workcopy } from '../src/main/features/claude/workcopy'

const section = (id: string) => '<section data-id="' + id + '" class="slide"><p data-k="body">' + id + '</p></section>'
const before = [section('a'), '<!-- label b -->\r\n' + section('b'), section('c'), section('d')].join('\r\n\r\n') + '\r\n'
let root: string
let session: DeckSession
let work: Workcopy
const templates = resolve('../../packages/runtime/themes/default/templates.html')
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sw-proposal-'))
  await writeFile(join(root, 'slides.html'), before)
  await writeFile(join(root, 'deck.json'), '{"format":"slidewright/1","title":"Test"}')
  await mkdir(join(root, 'assets'))
  await writeFile(join(root, 'assets/image.bin'), Buffer.from([0, 255, 1]))
  session = await DeckSession.open(root, { templates })
  work = await createWorkcopy(session)
})
afterEach(async () => {
  await session.close()
  await rm(root, { recursive: true, force: true })
})
async function proposal(source: string) {
  await writeFile(join(work.dir, 'slides.html'), source)
  return new Proposal(work, await readWorkingFiles(work))
}
async function accept(p: Proposal, keys: string[], overrides: Record<string, string> = {}) {
  await session.batch('Claude: Tighten these', p.files, async live => {
    const planned = await p.plan(live, keys, overrides)
    if (planned.review) throw new Error('Conflict')
    return planned
  })
  await session.flush()
}

it('compares slide identity, exact HTML and relative order without marking shifted neighbours as moves', async () => {
  const target = [section('d'), section('a').replace('>a<', '>A<'), section('e'), section('c')].join('\n')
  const p = await proposal(target)
  const review = p.review(session.snapshot())
  expect(review.parts.map(part => [part.slide, part.description])).toEqual([
    ['d', 'Moved'], ['a', 'Edited'], ['e', 'Added'], ['b', 'Removed']
  ])

  await accept(p, review.parts.map(part => part.key))
  expect(session.doc.slides().map(s => s.id)).toEqual(['d', 'a', 'e', 'c'])
  expect(session.doc.slideHtml('a')).toContain('>A<')
  expect(session.doc.slideHtml('c')).toBe(section('c'))
  await session.travel(false)
  expect(session.doc.source).toBe(before)
})

it('partially accepts a scripted edit and preserves all other bytes including CRLF and comments', async () => {
  const fake = new FakeBackend([
    { path: 'slides.html', from: '>a<', to: '>Short<' }, { path: 'slides.html', from: '>b<', to: '>Another<' }
  ])
  await fake.run({ cwd: work.dir, prompt: 'Shorten', system: '', model: '', conversation: { history: [] },
    images: [], scope: { kind: 'deck' } }, () => {}, new AbortController().signal)
  const p = new Proposal(work, await readWorkingFiles(work))
  expect(await readFile(join(root, 'slides.html'), 'utf8')).toBe(before)

  await accept(p, ['slide/a'])
  expect(await readFile(join(root, 'slides.html'), 'utf8')).toBe(before.replace('>a<', '>Short<'))
  await session.travel(false)
  expect(session.state.undo).toBeNull()
  expect(session.doc.source).toBe(before)
})

it('accepts slides, manifest, stylesheet and a new binary asset as one undoable change', async () => {
  const css = '.deck { color: navy; }'
  const asset = Buffer.from([0, 222, 255, 128])
  await writeFile(join(work.dir, 'deck.css'), css)
  await writeFile(join(work.dir, 'assets/new.bin'), asset)
  await writeFile(join(work.dir, 'deck.json'), '{"format":"slidewright/1","title":"Calmer"}')
  const p = await proposal(before.replace('>a<', '>Calm<'))
  const review = p.review(session.snapshot())
  expect(review.previews).toHaveLength(4)
  const path = join(root, 'assets/new.bin')

  await accept(p, review.parts.map(part => part.key))
  expect(await readFile(path)).toEqual(asset)
  expect(session.state.manifest.title).toBe('Calmer')
  expect(await session.travel(false)).toBe('Claude: Tighten these')
  await session.flush()
  expect(session.doc.source).toBe(before)
  expect(session.state.manifest.title).toBe('Test')
  expect(session.state.undo).toBeNull()
  await expect(stat(path)).rejects.toThrow('ENOENT')
  await expect(stat(join(root, 'deck.css'))).rejects.toThrow('ENOENT')
  await session.travel(true)
  await session.flush()
  expect(await readFile(path)).toEqual(asset)
})

it('exports a proposal and a queued image import, then undoes and redoes each separately', async () => {
  const css = '.slide { color: navy; }'
  const proposed = before.replace('>a<', '>Revised<')
  const imported = Buffer.from([1, 2, 3])
  const asset = Buffer.from([4, 5, 6])
  await writeFile(join(work.dir, 'assets/photo.png'), asset)
  await writeFile(join(work.dir, 'deck.css'), css)
  const p = await proposal(proposed)
  const reload = session.state.reload

  // Queue the import before the accepted proposal has flushed its asset to disk.
  const accepted = accept(p, ['slide/a', 'file/deck.css', 'file/assets/photo.png'])
  const image = session.importAsset('c', null, 'photo.png', imported)
  const [, ref] = await Promise.all([accepted, image])
  const exported = await session.withSavedSource(() => shareHtml(session.files))

  expect(session.doc.element(ref)?.attrs.src).toBe('assets/photo-2.png')
  expect(exported).toContain('>Revised<')
  expect(exported).toContain(css)
  expect(exported).toContain(imported.toString('base64'))
  expect(await readFile(join(root, 'assets/photo.png'))).toEqual(asset)
  expect(session.state.reload).toBe(reload + 1)
  expect(await session.travel(false)).toBe('Insert image')
  expect(session.doc.source).toBe(proposed)
  expect(session.state.reload).toBe(reload + 1)
  expect(await session.travel(false)).toBe('Claude: Tighten these')
  expect(session.doc.source).toBe(before)
  expect(session.state.reload).toBe(reload + 2)
  expect(session.state.undo).toBeNull()
  await session.travel(true)
  await session.travel(true)
  await session.flush()
  expect(session.state.reload).toBe(reload + 3)
  expect(await readFile(join(root, 'assets/photo-2.png'))).toEqual(imported)
})

it('rebases a clean slide and requires the reviewed live version before replacing a conflict', async () => {
  const p = await proposal(before.replace('>a<', '>AI A<').replace('>b<', '>AI B<'))
  await writeFile(join(root, 'slides.html'), before.replace('>b<', '>Live B<').replace('>c<', '>Live C<'))
  // Deliberately accept before the watcher has time to publish.
  await expect(accept(p, ['slide/a', 'slide/b'])).rejects.toThrow('Conflict')
  const review = p.review(session.snapshot())
  expect(review.parts.find(part => part.slide === 'a')!.conflict).toBeUndefined()
  const token = review.parts.find(part => part.slide === 'b')!.conflict!
  expect(token).toBeTruthy()
  await accept(p, ['slide/a'])
  expect(session.doc.source).toBe(before.replace('>a<', '>AI A<').replace('>b<', '>Live B<').replace('>c<', '>Live C<'))
  await session.apply({ type: 'setText', ref: { slide: 'b', k: 'body' }, text: 'Later B' }, 'Later edit')
  await expect(accept(p, ['slide/b'], { 'slide/b': token })).rejects.toThrow('Conflict')
  const current = p.review(session.snapshot()).parts.find(part => part.slide === 'b')!.conflict!
  await accept(p, ['slide/b'], { 'slide/b': current })
  expect(session.doc.slideHtml('b')).toContain('AI B')
  expect(session.doc.slideHtml('c')).toContain('Live C')
})

it('keeps a partial selection atomic when a selected slide needs an unchecked asset', async () => {
  await writeFile(join(work.dir, 'assets/new.png'), 'image')
  const p = await proposal(before.replace('>a</p>', '>a<img src="assets/new.png"></p>'))
  await expect(accept(p, ['slide/a'])).rejects.toThrow('Missing local asset')
  expect(session.state.undo).toBeNull()
  expect(session.doc.source).toBe(before)
})

it('copies assets independently, collects abandoned runs and disposes discarded work', async () => {
  await writeFile(join(work.dir, 'assets/image.bin'), 'different')
  expect(await readFile(join(root, 'assets/image.bin'))).toEqual(Buffer.from([0, 255, 1]))
  const abandoned = await createWorkcopy(session)
  await utimes(abandoned.root, new Date(0), new Date(0))
  await collectOldRuns(root)
  await expect(stat(abandoned.root)).rejects.toThrow('ENOENT')
  await disposeWorkcopy(work)
  await expect(stat(work.root)).rejects.toThrow('ENOENT')
  expect(await readFile(join(root, 'slides.html'), 'utf8')).toBe(before)
})

it('includes theme tokens, slide size, element ref and exact scoped source in the prompt', async () => {
  const rules = await systemPrompt(session.files, resolve(templates, '../theme.css'))
  expect(rules).toContain('--body-size')
  expect(rules).toContain('two-col')
  expect(rules).toContain('1920 × 1080')
  expect(rules).toContain('28px')
  const doc = DeckDoc.parse(before)
  expect(scopePrompt(doc, { kind: 'element', ref: { slide: 'a', k: 'body' } }, 'Tighten')).toContain('<p data-k="body">a</p>')
  expect(scopePrompt(doc, { kind: 'slides', ids: ['c', 'd'] }, 'Notes')).toContain(section('d'))
})

it('counts separated CSS edits without counting the rules between them', async () => {
  const original = 'a {}\nb {}\nc {}\nd {}\n'
  work.base.set('deck.css', Buffer.from(original))
  await writeFile(join(work.dir, 'deck.css'), original.replace('a {}', 'a { color: navy }').replace('d {}', 'd { color: gold }'))
  const p = new Proposal(work, await readWorkingFiles(work))
  expect(p.review(work.base).parts[0]?.description).toBe('2 lines changed')
})
