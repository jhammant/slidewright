import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DeckDoc } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { revealjs } from '../src/main/dialects/revealjs'
import { detectDialect, loadDialects } from '../src/main/dialects/loader'
import { DeckSession } from '../src/main/session'
import { serveDeck } from '../src/main/protocol'
import { createWorkcopy, readWorkingFiles } from '../src/main/features/claude/workcopy'
import { Proposal } from '../src/main/features/claude/proposal'

const fixtures = resolve('tests/fixtures')
let root: string
let session: DeckSession | undefined
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'sw-dialects-'))) })
afterEach(async () => { await session?.close(); session = undefined; await rm(root, { recursive: true, force: true }) })

it('detects by descending priority and continues past a failed probe', async () => {
  await cp(join(fixtures, 'reveal-flat'), root, { recursive: true })
  const seen: string[] = []
  const candidate = (id: string, priority: number, fails = false) => ({ ...revealjs, id, priority, async detect() {
    seen.push(id)
    if (fails) throw new Error('broken probe')
    return true
  } })

  const found = await detectDialect([candidate('late', 0), candidate('first', 3, true), candidate('winner', 1),
    candidate('equal', 1)], nodeFiles(root), root)

  expect(found.dialect.id).toBe('winner')
  expect(seen).toEqual(['first','winner'])
})

it('loads trusted installations, reports throwing and invalid modules, and excludes the deck before importing', async () => {
  const dir = join(root, 'dialects')
  await cp(join(fixtures, 'reload-plugin'), join(dir, 'good'), { recursive: true })
  const included = join(root, 'configured')
  const folders = [join(dir, 'throws'), join(dir, 'invalid'), included, join(root, 'deck')]
  for (const folder of folders) await mkdir(folder)
  await writeFile(join(folders[0]!, 'index.mjs'), "throw Error('test failure')")
  await writeFile(join(folders[1]!, 'index.mjs'), 'export default {}')
  await writeFile(join(included, 'index.mjs'), "export default [{id:'extra',name:'Extra',detect(){},open(){}}]")
  await writeFile(join(folders[3]!, 'index.mjs'), "throw Error('executed deck code')")

  const { plugins, dialects } = await loadDialects([revealjs], root, [included, folders[3]!], folders[3])

  expect(dialects.map(d => d.id)).toEqual(['revealjs','reload-test','extra'])
  expect(plugins.filter(p => p.error)).toHaveLength(3)
  expect(plugins.find(p => p.path.includes('/deck/'))?.error).toContain('outside the deck')
})

it('commits left/top in one undo, applies preview rewrites, and routes text notes and scripted steps', async () => {
  const raw = '<section class="slide" data-id="one"><div class="content"><p style="left:10px;top:20px">Box</p></div></section>\n' +
    '<section class="slide" data-id="two"><div class="content"><img src="example-image:sky.png"></div></section>'
  await writeFile(join(root, 'content.html'), raw)
  await writeFile(join(root, 'notes.txt'), 'A < B')
  const { dialects } = await loadDialects([], root, [join(fixtures, 'reload-plugin')], root)
  session = await DeckSession.open(root, { templates: '', dialects })
  const ref = { slide: 'one', path: [0,0] }
  const reload = session.state.reload

  await session.commitGeometry({ type: 'moveCommit', ref, x: 42, y: 31 })
  await session.flush()

  expect(session.doc.element(ref)?.style).toEqual({ left: '42px', top: '31px' })
  expect(session.state.reload).toBeGreaterThan(reload)
  expect(session.state.dialect?.positioned).toContain('one/0.0')
  expect(session.fullState().preview?.two).toContain('pictures/sky.png')
  expect(session.fullState().patch.html.two).toContain('example-image:sky.png')
  expect(session.state.slides[1]).toMatchObject({ notes: 'A < B', stepCount: 2 })
  await session.travel(false)
  await session.flush()
  expect(await readFile(join(root, 'content.html'), 'utf8')).toBe(raw)
  await expect(session.apply({ type: 'setStep', ref: { slide: 'two', path: [0] }, step: 1 }, 'Step')).rejects.toThrow('scripted')
  await session.apply({ type: 'setNotes', id: 'two', html: '<p>literal</p>\nNext' }, 'Notes')
  await session.flush()
  expect(await readFile(join(root, 'notes.txt'), 'utf8')).toBe('<p>literal</p>\nNext')
  expect(await readFile(join(root, 'content.html'), 'utf8')).toBe(raw)
})

it('edits only the target Reveal bytes and undoes an assigned id exactly', async () => {
  await cp(join(fixtures, 'reveal-flat'), root, { recursive: true })
  const disk = () => readFile(join(root, 'index.html'), 'utf8')
  const original = await disk()
  session = await DeckSession.open(root, { templates: '' })
  const id = session.state.slides[1]!.id
  expect(await disk()).toBe(original)
  expect(session.state.slides[1]?.stepCount).toBe(2)

  await session.apply({ type: 'setText', ref: { slide: id, path: [0] }, text: 'Low tide' }, 'Heading')
  await session.flush()

  const edited = original.replace('title="sky > sea">', 'title="sky > sea" data-id="' + id + '">').replace('>High tide<', '>Low tide<')
  expect(await disk()).toBe(edited)
  await session.travel(false)
  await session.flush()
  expect(await disk()).toBe(original)
  await session.apply({ type: 'setNotes', id: 'dawn', html: 'Open the log.' }, 'Speaker notes')
  await session.flush()
  expect(await disk()).toBe(original.replace('Start outside.', 'Open the log.'))
})

it('moves a complete vertical group between its original byte slots', async () => {
  await cp(join(fixtures, 'reveal-stack'), root, { recursive: true })
  const file = join(root, 'index.html')
  const before = await readFile(file, 'utf8')
  session = await DeckSession.open(root, { templates: '' })
  const first = before.slice(before.indexOf('<section'), before.indexOf('\n<section data-id="camp"'))
  const second = '<section data-id="camp"><h2>Camp</h2></section>'

  await session.apply({ type: 'moveSlide', id: 'route', toIndex: 1 }, 'Move group')
  await session.flush()

  expect(session.state.slides.map(s => [s.id,s.stepCount])).toEqual([['camp',0],['route',2]])
  expect(await readFile(file, 'utf8')).toBe(before.replace(first + '\n' + second, second + '\n' + first))
})

it('preserves Reveal data-id values used by scripts, including repeated and mixed-case identities', async () => {
  const file = join(root, 'index.html')
  const raw = '<div class="reveal"><div class="slides"><section data-id="scene">One</section>' +
    '<section data-id="scene">Two</section><section data-id="Act:III"><h2>Three</h2></section></div></div>'
  await writeFile(file, raw)
  session = await DeckSession.open(root, { templates: '' })
  const [one, two, three] = session.state.slides.map(slide => slide.id)

  await session.apply({ type: 'deleteSlide', id: one! }, 'Delete')
  await session.apply({ type: 'setText', ref: { slide: three!, path: [0] }, text: 'Finale' }, 'Heading')
  await session.flush()

  expect(session.state.slides.map(slide => slide.id)).toEqual([two, three])
  expect(await readFile(file, 'utf8')).toBe(raw.replace('<section data-id="scene">One</section>', '')
    .replace('data-id="scene"', 'data-id="scene" data-slidewright-id="' + two + '"')
    .replace('data-id="Act:III"', 'data-id="Act:III" data-slidewright-id="' + three + '"').replace('Three', 'Finale'))
})

it('reviews and accepts one Reveal heading from an isolated physical working copy', async () => {
  await cp(join(fixtures, 'reveal-flat'), root, { recursive: true })
  await writeFile(join(root, 'unrelated.txt'), 'private')
  session = await DeckSession.open(root, { templates: '' })
  const before = await readFile(join(root, 'index.html'), 'utf8')
  const work = await createWorkcopy(session)
  const adapter = await session.openCopy(nodeFiles(work.dir), work.dir)
  const candidate = DeckDoc.parse(await adapter.slides.read()).apply({ type: 'setText', ref: { slide: 'dawn', path: [0] }, text: 'Sunrise' }).doc
  await adapter.slides.write(candidate.source)

  const proposal = await Proposal.forDialect(work, await readWorkingFiles(work))
  const review = proposal.review(session.snapshot(), session.doc)
  await session.batch('Accept heading', proposal.files, async live => {
    const result = await proposal.plan(live, ['slide/dawn'], {})
    if (result.review) throw new Error('Unexpected conflict')
    return result
  })
  await session.flush()

  expect([...work.base.keys()].sort()).toEqual(['index.html','reveal-test-stand-in.js'])
  expect(review.parts.map(p => p.key)).toEqual(['slide/dawn'])
  expect(await readFile(join(root, 'index.html'), 'utf8')).toBe(before.replace('>Dawn<', '>Sunrise<'))
})

it('falls back if an installed reader fails during session initialization', async () => {
  await cp(join(fixtures, 'reveal-flat'), root, { recursive: true })
  const failed: string[] = []
  const broken = { ...revealjs, id: 'broken', name: 'Broken reader', priority: 20, async open(files: ReturnType<typeof nodeFiles>) {
    const adapter = await revealjs.open(files, { path: root })
    adapter.slides.read = async () => { throw new Error('cannot read slides') }
    return adapter
  } }

  session = await DeckSession.open(root, { templates: '', dialects: [broken, revealjs], error: e => failed.push(e.message) })

  expect(session.dialect.id).toBe('revealjs')
  expect(failed).toEqual(['Broken reader: Error: cannot read slides'])
})

it('applies previewHtml to patch payloads while preserving the original editable source', async () => {
  await cp(join(fixtures, 'reveal-flat'), root, { recursive: true })
  const patcher = { ...revealjs, id: 'patcher', async open(files: ReturnType<typeof nodeFiles>) {
    const adapter = await revealjs.open(files, { path: root })
    adapter.capabilities.preview = 'patch'
    adapter.previewHtml = html => html.replaceAll('Sunrise', 'First light')
    return adapter
  } }
  session = await DeckSession.open(root, { templates: '', dialects: [patcher] })
  const reload = session.state.reload

  await session.apply({ type: 'setText', ref: { slide: 'dawn', path: [0] }, text: 'Sunrise' }, 'Change text')

  expect(session.state.reload).toBe(reload)
  expect(session.state.preview?.dawn).toContain('First light')
  expect(session.state.patch.html.dawn).toContain('Sunrise')
  expect(session.doc.source).toContain('Sunrise')
})

it('serves a dialect page from unsaved slides, local resources and its shared resource resolver', async () => {
  await cp(join(fixtures, 'reveal-flat'), root, { recursive: true })
  await writeFile(join(root, 'shell.txt'), 'outside the watched source')
  const dialect = { ...revealjs, async open(files: ReturnType<typeof nodeFiles>) {
    const deck = await revealjs.open(files, { path: root })
    delete deck.copyFiles
    const assemble = deck.page
    deck.page = async (mode, ctx) => (await assemble(mode, ctx)) + '<!-- ' + await files.read('shell.txt') + ' -->'
    deck.resolve = async path => path === 'shared.css' ? { body: '.slide{color:navy}', type: 'text/css' } : undefined
    return deck
  } }
  session = await DeckSession.open(root, { templates: '', dialects: [dialect] })
  const serve = (path: string) => serveDeck('deck://' + session!.id + '/' + path, session, '', 'app://editor')

  await session.apply({ type: 'setText', ref: { slide: 'dawn', path: [0] }, text: 'Unsaved' }, 'Heading')
  const page = await (await serve('__page?mode=edit')).text()

  expect(page).toContain('>Unsaved</h1>')
  expect(page).toContain('outside the watched source')
  expect(await (await serve('shell.txt')).text()).toBe('outside the watched source')
  expect((await serve('shared.css')).headers.get('Content-Type')).toBe('text/css')
  expect((await serve('missing.png')).status).toBe(404)
})

it('writes stack notes, hidden state, and title using Reveal markup', async () => {
  await cp(join(fixtures, 'reveal-stack'), root, { recursive: true })
  const path = join(root, 'index.html')
  const original = await readFile(path, 'utf8')
  session = await DeckSession.open(root, { templates: '' })

  await session.apply({ type: 'setNotes', id: 'route', html: 'At the ridge.' }, 'Notes')
  await session.apply({ type: 'setSlideHidden', id: 'camp', hidden: true }, 'Hide')
  await session.rename('Trail & shelter')
  await session.flush()

  expect(await readFile(path, 'utf8')).toBe(original.replace('Bring a map.', 'At the ridge.')
    .replace('data-id="camp"', 'data-id="camp" data-visibility="hidden"').replace('Trail log', 'Trail &amp; shelter'))
  expect(session.state.slides[1]?.hidden).toBe(true)
  const html = await session.deck.exportHtml!({ stripNotes: true })
  expect(html).not.toContain('At the ridge.')
  expect(html).not.toContain('<h2>Camp</h2>')
})
