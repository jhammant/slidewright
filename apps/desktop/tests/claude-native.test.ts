import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DeckDoc } from '@slidewright/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { identifyAction } from '../src/renderer/features/ask/actions'
import { claudeFeature } from '../src/main/features/claude'
import { SessionBridge } from '../src/main/features/claude/context'
import { FakeBackend } from '../src/main/features/claude/fake'
import { watchShots } from '../src/main/features/claude/visual'
import { DeckSession } from '../src/main/session'
import type { Brief, ClaudeEvent } from '../src/shared/claude'

const os = vi.hoisted(() => ({ choose: vi.fn() }))
const smoke = vi.hoisted(() => ({ run: vi.fn(async (..._args: unknown[]) => [] as { slide?: string; message: string }[]) }))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' }, dialog: { showSaveDialog: os.choose } }))
vi.mock('../src/main/features/claude/preview', () => ({
  renderSlides: async (_session: unknown, work: { dir: string }, ids: string[]) => {
    const doc = DeckDoc.parse(await readFile(join(work.dir, 'slides.html'), 'utf8'))
    return ids.map(id => ({ file: id + '.png', bytes: Buffer.from(doc.slideHtml(id)), overflow: doc.slideHtml(id).includes('Overflow marker') }))
  },
  contactSheet: async (shots: { file: string }[]) => ({ file: 'shots/contact-sheet.png', bytes: Buffer.from(shots.map(s => s.file).join(' ')) }),
  smokeBlocks: smoke.run
}))
const resources = resolve('../../packages')
const ids = Array.from({ length: 10 }, (_, i) => 's-' + i)
const original = ids.map(id => '<section class="slide" data-id="' + id + '"><h2 data-k="title">Point ' + id + '</h2></section>').join('\n')
const scope = { kind: 'slides' as const, ids: ['s-0'] }
let root: string, dir: string, session: DeckSession, feature: ReturnType<typeof claudeFeature>, events: ClaudeEvent[]
const disk = () => readFile(join(dir, 'slides.html'), 'utf8')
const script = (value: unknown) => vi.stubEnv('SLIDEWRIGHT_TEST_CLAUDE', JSON.stringify(value))
const change = (from: string, to: string) => ({ path: 'slides.html', from, to })
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sw-native-test-'))
  dir = await mkdtemp(join(root, 'deck-'))
  await writeFile(join(dir, 'deck.json'), '{"format":"slidewright/1","title":"Field guide"}')
  await writeFile(join(dir, 'slides.html'), original)
  session = await DeckSession.open(dir, { templates: join(resources, 'runtime/themes/default/templates.html') })
  events = []
  feature = claudeFeature(() => session, resources, (_, event) => events.push(event))
  script([])
})
afterEach(async () => {
  await feature.close()
  await session.close()
  await rm(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('attaches one element image, up to eight selected images, and one numbered-deck sheet', async () => {
  const run = vi.spyOn(FakeBackend.prototype, 'run')
  const request = feature.requests.claudeAsk
  await request(session.id, 'One', { kind: 'element', ref: { slide: 's-2', k: 'title' } })
  await request(session.id, 'Several', { kind: 'slides', ids })
  await request(session.id, 'All', { kind: 'deck' })
  const requests = run.mock.calls.map(([req]) => req)
  expect(requests.map(r => r.images.map(i => i.file))).toEqual([['shots/s-2.png'], ids.slice(0, 8).map(id => 'shots/' + id + '.png'), ['shots/contact-sheet.png']])
  expect(requests[2]!.images[0]!.bytes.toString()).toBe(ids.map(id => id + '.png').join(' '))
  expect(await disk()).toBe(original)
})

it('checks the edited copy, supplies the failed image for repair, and proposes the successful second render', async () => {
  script({ turns: [{ contains: 'Change heading', edits: [change('Point s-0', 'Overflow marker')] },
    { contains: 'Fix these problems', edits: [change('Overflow marker', 'A clear point')] }] })
  const run = vi.spyOn(FakeBackend.prototype, 'run')
  const review = await feature.requests.claudeAsk(session.id, 'Change heading', scope)
  expect(run).toHaveBeenCalledTimes(2)
  expect(run.mock.calls[1]![0].images[0]?.bytes.toString()).toContain('Overflow marker')
  expect(events).toContainEqual({ type: 'activity', text: 'Fixing overflow on slide 1…' })
  expect(review.problems).toEqual([])
  expect(review.parts[0]?.after).toContain('A clear point')
  expect(await disk()).toBe(original)
})

it('publishes fresh PNGs and a report before acknowledging each shots/REQUEST', async () => {
  const work = join(root, 'shots')
  const render = vi.fn(async (ids: string[]) => ({ images: ids.map(id => ({ file: id + '.png', bytes: Buffer.from('fresh ' + id) })),
    issues: [{ slide: ids[0], severity: 'error' as const, message: 'Overflow' }] }))
  const close = await watchShots(root, render)
  try {
    for (const request of ['s-1\ns-2\n', 's-3']) {
      await writeFile(join(work, 'REQUEST'), request)
      await vi.waitFor(async () => { await expect(stat(join(work, 'REQUEST'))).rejects.toThrow('ENOENT') })
      const ids = request.trim().split(/\s+/)
      expect(JSON.parse(await readFile(join(work, 'report.json'), 'utf8')).ids).toEqual(ids)
      for (const id of ids) expect(await readFile(join(work, id + '.png'), 'utf8')).toBe('fresh ' + id)
    }
    expect(render).toHaveBeenCalledTimes(2)
    await writeFile(join(work, 'REQUEST'), 's-4')
  } finally { await close() }
  expect(await readFile(join(work, 's-4.png'), 'utf8')).toBe('fresh s-4')
})

it('creates three independent alternatives and applies only the picked one as a single undo', async () => {
  const labels = ['Lead with evidence', 'Make it visual', 'Say it simply']
  script({ turns: labels.map(label => ({ contains: 'Direction: ' + label, edits: [change('Point s-0', label)] })) })
  const options = await feature.requests.claudeOptions(session.id, scope)
  expect(new Set(options.map(o => o.review.id)).size).toBe(3)
  for (const o of options) expect(await readFile(join(feature.work(o.review.id)!.dir, 'slides.html'), 'utf8')).toBe(original.replace('Point s-0', o.label))
  const selected = await feature.requests.claudePick(session.id, options[1]!.review.version)
  expect(await disk()).toBe(original)
  expect(feature.work(options[0]!.review.id)).toBeUndefined()
  await feature.requests.claudeAccept(session.id, selected.version, ['slide/s-0'], {})
  expect(await disk()).toBe(original.replace('Point s-0', labels[1]!))
  await session.travel(false)
  await session.flush()
  expect(await disk()).toBe(original)
  expect(session.state.undo).toBeNull()
})

it('builds only the edited outline, reports slides individually and creates a folder only on accept', async () => {
  const rows = ['First', 'Second', 'Remove me'].map(title => ({ title, point: title + ' point', layout: 'body' }))
  const chosen = [rows[1]!, { ...rows[0]!, title: 'Revised title' }, { title: 'Added', point: 'Finish', layout: 'title' }]
  const brief: Brief = { topic: 'Wetlands', audience: 'Volunteers', minutes: 6, theme: 'default', source: '', files: [] }
  script({ turns: [{ contains: 'Return only a JSON array of slides', summary: JSON.stringify(rows) },
    ...chosen.map((r, i) => ({ contains: 'Edit only the placeholder slide slide-' + (i + 1) + '.',
      edits: [change(r.point + '</p>', r.point + '</p><aside class="notes">Tell the story.</aside>')] }))] })
  const destination = join(root, 'New talk')
  os.choose.mockResolvedValue({ canceled: false, filePath: destination })
  expect(await feature.requests.claudeOutline(brief)).toEqual(rows)
  const slides = await feature.requests.claudeBuild(chosen)
  expect(events.filter(e => e.type === 'built')).toHaveLength(3)
  expect(slides.flatMap(s => s.problems)).toEqual([])
  await expect(stat(destination)).rejects.toThrow('ENOENT')
  expect(await disk()).toBe(original)
  expect(await feature.requests.claudeSaveCopy('create', slides.at(-1)!.version)).toBe(destination)
  const saved = DeckDoc.parse(await readFile(join(destination, 'slides.html'), 'utf8')).slides()
  expect(saved.map(s => s.title)).toEqual(chosen.map(r => r.title))
  expect(saved.every(s => s.notes)).toBe(true)
  expect(saved.map(s => s.classes)).toEqual(chosen.map(row => [row.layout]))
  expect(await readFile(join(destination, '.gitignore'), 'utf8')).toContain('.slidewright/')
  expect(await readdir(destination)).not.toContain('shots')
})

it('translates into a separate accepted sibling and keeps the original byte-identical', async () => {
  script([change('Point s-0', 'Un point')])
  const r = await feature.requests.claudeAsk(session.id, 'French', { kind: 'deck' }, undefined, 'translate')
  const destination = join(root, 'French')
  os.choose.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ canceled: false, filePath: destination })
  expect(r.copy).toBe('French')
  await expect(feature.requests.claudeAccept(session.id, r.version, ['slide/s-0'], {})).rejects.toThrow()
  await expect(stat(destination)).rejects.toThrow('ENOENT')
  expect(await feature.requests.claudeSaveCopy(session.id, r.version)).toBeNull()
  expect(events.some(event => event.type === 'copySaved')).toBe(false)
  await feature.requests.claudeSaveCopy(session.id, r.version)
  expect(events).toContainEqual({ type: 'copySaved', path: destination, version: r.version })
  expect(await readFile(join(destination, 'slides.html'), 'utf8')).toContain('Un point')
  expect(await disk()).toBe(original)
})

it('keeps structured questions in memory until explicit save', async () => {
  const questions = ids.map((slide, i) => ({ slide, question: 'Question ' + i, answer: 'Answer ' + i }))
  script({ turns: [{ contains: 'audience questions', summary: JSON.stringify(questions), edits: [change('Point s-0', 'Scratch')] }] })
  expect(await feature.requests.claudeInspect(session.id, 'questions', '')).toEqual({ kind: 'questions', questions })
  expect(await disk()).toBe(original)
  const path = join(dir, 'notes/questions.md')
  await expect(stat(path)).rejects.toThrow('ENOENT')
  await feature.requests.claudeSaveQuestions(session.id)
  expect(await readFile(path, 'utf8')).toContain('Answer 9\n\nSupporting slide: s-9')
})

it('throttles context writes, uses the selected source HTML and removes it on close', async () => {
  const bridge = new SessionBridge(e => { throw e }, 40)
  const path = join(dir, '.slidewright/context.json')
  bridge.update(session, 's-0', null)
  bridge.update(session, 's-2', { slide: 's-2', k: 'title' })
  await expect(stat(path)).rejects.toThrow('ENOENT')
  await vi.waitFor(async () => expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
    deckTitle: 'Field guide', slideId: 's-2', slideTitle: 'Point s-2', elementRef: { k: 'title' },
    outerHTML: '<h2 data-k="title">Point s-2</h2>', timestamp: expect.any(String)
  }))
  bridge.update(session, 's-1', null)
  await bridge.close()
  await expect(stat(path)).rejects.toThrow('ENOENT')
})

it('bases more-like alternatives on the chosen work and preserves a pending proposal when alternatives are discarded', async () => {
  script({ turns: [{ contains: 'Start an edit', edits: [change('Point s-0', 'Earlier proposal')] },
    { contains: 'Reference direction: Make it visual', edits: [change('A visual version', 'A related version')] },
    { contains: 'Create one alternative', edits: [change('Earlier proposal', 'A visual version')] }] })
  const pending = await feature.requests.claudeAsk(session.id, 'Start an edit', scope)
  const options = await feature.requests.claudeOptions(session.id, scope)
  const more = await feature.requests.claudeOptions(session.id, scope, options[1]!.review.version)
  expect(more.every(o => o.review.parts[0]?.after?.includes('A related version'))).toBe(true)
  await feature.requests.claudeDiscardOptions(session.id)
  expect(await disk()).toBe(original)
  await feature.requests.claudeAccept(session.id, pending.version, ['slide/s-0'], {})
  expect(await disk()).toBe(original.replace('Point s-0', 'Earlier proposal'))
})

it('sends only attached source material to the outline and build and excludes source files from the accepted deck', async () => {
  const row = { title: 'Water levels', point: 'The level rose', layout: 'body' }
  const files = [{ name: 'observations.md', bytes: Buffer.from('Observed change: 12 cm') },
    { name: 'records.pdf', bytes: Buffer.from('%PDF fixture') }]
  const brief: Brief = { topic: 'Water', audience: 'Volunteers', minutes: 5, source: 'Use metric units', theme: 'default', files }
  script({ turns: [{ contains: 'Return only a JSON array of slides', summary: JSON.stringify([row]) },
    { contains: 'Edit only the placeholder', edits: [change('</p>', '</p><aside class="notes">Share the readings.</aside>')] }] })
  const request = vi.spyOn(FakeBackend.prototype, 'run')
  await feature.requests.claudeOutline(brief)
  const built = await feature.requests.claudeBuild([row])
  for (const [req] of request.mock.calls) {
    expect(req.prompt).toContain('Observed change: 12 cm')
    expect(req.prompt).toContain('Use metric units')
    expect(req.documents?.map(d => d.name)).toEqual(['records.pdf'])
    expect(req.prompt).not.toContain('Point s-0')
  }
  const destination = join(root, 'Water')
  os.choose.mockResolvedValue({ canceled: false, filePath: destination })
  await feature.requests.claudeSaveCopy('create', built[0]!.version)
  expect(await readdir(destination)).toEqual(expect.arrayContaining(['slides.html','deck.json']))
  expect(await readdir(destination)).not.toContain('sources')
  expect(await disk()).toBe(original)
})

it('reviews terminal work in the same isolated copy and accepts it through normal undo', async () => {
  const cli = await import('../src/main/features/claude/cli')
  const handoff = await import('../src/main/features/claude/handoff')
  const settings = await import('../src/main/features/claude/settings')
  vi.spyOn(settings, 'loadPreferences').mockResolvedValue({ backend: 'auto', cliPath: '', model: 'test' })
  vi.spyOn(cli, 'discoverCli').mockResolvedValue('/test/claude')
  const terminal = vi.spyOn(handoff, 'openTerminal').mockImplementation(async (_cli, work) => {
    expect(work).not.toBe(dir)
    expect(await readFile(join(work, 'shots/s-0.png'), 'utf8')).toContain('Point s-0')
    await writeFile(join(work, 'slides.html'), original.replace('Point s-0', 'Terminal heading'))
  })
  await feature.requests.claudeHandoff(session.id, 'Improve the heading', scope)
  expect(terminal.mock.calls[0]![4]).toContain('--restricted')
  const review = await feature.requests.claudeReviewTerminal(session.id)
  expect(await disk()).toBe(original)
  expect(review.parts[0]?.after).toContain('Terminal heading')
  await feature.requests.claudeAccept(session.id, review.version, ['slide/s-0'], {})
  expect(await disk()).toContain('Terminal heading')
  await session.travel(false)
  await session.flush()
  expect(await disk()).toBe(original)
})

it('reviews the reasons for a shorter route and accepts its manifest and exclusions in one undo', async () => {
  const manifest = await readFile(join(dir, 'deck.json'), 'utf8')
  script({ turns: [{ contains: 'Choose a 20 minute cut', summary: JSON.stringify({
    title: 'Morning walk', omit: [{ id: 's-4', reason: 'The next slide covers this example.' }]
  }) }] })

  const review = await feature.requests.claudeAsk(session.id, '20', { kind: 'deck' }, undefined, 'shorter')
  expect(await disk()).toBe(original)
  expect(review.parts.find(p => p.slide === 's-4')?.description).toContain('The next slide covers this example.')
  await feature.requests.claudeAccept(session.id, review.version, review.parts.map(p => p.key), {})

  expect(await disk()).toBe(original.replace('data-id="s-4"', 'data-id="s-4" data-exclude-routes="cut-20"'))
  expect(session.state.manifest.routes).toEqual([{ id: 'cut-20', title: 'Morning walk', targetMinutes: 20 }])
  await session.travel(false)
  await session.flush()
  expect(await disk()).toBe(original)
  expect(await readFile(join(dir, 'deck.json'), 'utf8')).toBe(manifest)
})

it('keeps a pending edit reviewable when a shorter cut is requested', async () => {
  script([change('Point s-0', 'Walk to the gate')])
  const review = await feature.requests.claudeAsk(session.id, 'Change the heading', scope)

  const cut = feature.requests.claudeAsk(session.id, '20', { kind: 'deck' }, undefined, 'shorter')
  await expect(cut).rejects.toThrow('Accept or discard')
  await feature.requests.claudeAccept(session.id, review.version, ['slide/s-0'], {})

  expect(await disk()).toBe(original.replace('Point s-0', 'Walk to the gate'))
})

it('uses the duration attached to the requested cut for the prompt and accepted route', async () => {
  const prompt = 'Turn this 50-minute talk into a 20-minute cut.'
  script({ turns: [{ contains: 'Choose a 20 minute cut', summary: JSON.stringify({
    title: 'Short walk', omit: [{ id: 's-4', reason: 'Optional stop.' }]
  }) }] })

  const review = await feature.requests.claudeAsk(session.id, prompt, { kind: 'deck' }, undefined, identifyAction(prompt))
  await feature.requests.claudeAccept(session.id, review.version, review.parts.map(p => p.key), {})

  expect(session.state.manifest.routes).toEqual([{ id: 'cut-20', title: 'Short walk', targetMinutes: 20 }])
})

it('tries a proposed interactive block and sends its failures to the repair turn', async () => {
  // Arrange
  const block = '<div data-block="reed-tally" data-k="tally"><output>0</output></div>'
  script({ turns: [{ contains: 'Build an interactive block on this slide', edits: [change('Point s-0</h2>', 'Point s-0</h2>' + block),
    { path: 'blocks/reed-tally.js', from: '', to: 'deck.block("reed-tally", () => { throw new Error("no output") })' }] },
  { contains: 'Fix these problems', edits: [{ path: 'blocks/reed-tally.js', from: '', to: 'deck.block("reed-tally", () => {})' }] }] })
  smoke.run.mockResolvedValueOnce([{ slide: 's-0', message: 'Block reed-tally: no output' }]).mockResolvedValueOnce([])
  const run = vi.spyOn(FakeBackend.prototype, 'run')

  // Act
  const review = await feature.requests.claudeAsk(session.id, 'A reed counter', scope, undefined, 'block')

  // Assert
  expect(smoke.run).toHaveBeenCalledTimes(2)
  expect(smoke.run.mock.calls[0]![2]).toEqual(['s-0'])
  expect(run.mock.calls[1]![0].prompt).toContain('Block reed-tally: no output')
  expect(review.problems).toEqual([])
  expect(review.parts.map(p => p.key)).toEqual(['slide/s-0', 'file/blocks/reed-tally.js'])
  expect(await disk()).toBe(original)
})
