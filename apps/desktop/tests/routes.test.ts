import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeEach, afterEach, expect, it } from 'vitest'
import { DeckSession } from '../src/main/session'
import { pagePlan } from '../src/main/features/export/plan'
import { defaultOptions } from '../src/shared/export'

const source = "<!-- Walk -->\r\n<section class=slide data-id=gate><p data-k=label>Near &amp; far</p></section>\r\n" +
  "<section class=slide data-id=marsh><img alt='Reeds' src='data:,'></section>\r\n<section class=slide data-id=hideout data-hidden></section>"
const manifest = '{"format":"slidewright/1", "title":"Walk", "extra":9007199254740993}'
let dir: string, session: DeckSession
const disk = (name: string) => readFile(join(dir, name), 'utf8')
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sw-route-'))
  await writeFile(join(dir, 'deck.json'), manifest)
  await writeFile(join(dir, 'slides.html'), source)
  session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
})
afterEach(async () => { await session.close(); await rm(dir, { recursive: true, force: true }) })

it('edits a cut in place, duplicates its membership and undoes deletion of both files together', async () => {
  const id = await session.editRoute({ type: 'save', title: 'Short walk', targetMinutes: 8 })
  await session.editRoute({ type: 'exclude', id, slides: ['marsh'], exclude: true })

  await session.flush()
  expect(await disk('slides.html')).toBe(source.replace('data-id=marsh', 'data-id=marsh data-exclude-routes="short-walk"'))
  const copy = await session.editRoute({ type: 'duplicate', id })
  await session.editRoute({ type: 'save', id: copy, title: 'Marsh walk', targetMinutes: 5 })
  const before = session.snapshot()
  await session.editRoute({ type: 'delete', id })
  await session.flush()

  expect(session.doc.slide('marsh')?.excludedRoutes).toEqual([copy])
  expect(session.state.manifest.routes).toEqual([{ id: copy, title: 'Marsh walk', targetMinutes: 5 }])
  await session.travel(false)
  await session.flush()
  expect(await disk('slides.html')).toBe(before.get('slides.html')!.toString())
  expect(await disk('deck.json')).toBe(before.get('deck.json')!.toString())
  expect(await disk('deck.json')).toContain('9007199254740993')
})

it('wraps selected words, edits the destination, and unwraps the same source bytes', async () => {
  const ref = { slide: 'gate', k: 'label' }
  const anchor = { slide: 'gate', path: [0, 0] }

  await session.apply({ type: 'setSlideLink', ref, target: 'marsh', textRange: { start: 5, end: 10, text: '& far' } }, 'Link text')
  expect(session.doc.source).toBe(source.replace('&amp; far', '<a href="#marsh">&amp; far</a>'))
  await session.apply({ type: 'setSlideLink', ref: anchor, target: 'hideout' }, 'Edit link')
  expect(session.doc.source).toContain('<a href="#hideout">&amp; far</a>')
  await session.apply({ type: 'setSlideLink', ref: anchor, target: null }, 'Remove link')

  expect(session.doc.source).toBe(source)
  await session.apply({ type: 'setSlideLink', ref: { slide: 'marsh', path: [0] }, target: 'gate' }, 'Link image')
  expect(session.doc.source).toContain('<a href="#gate"><img alt=\'Reeds\' src=\'data:,\'></a>')
  await session.travel(false)
  expect(session.doc.source).toBe(source)
})

it.each(['pdf','png','pptx','html'] as const)('plans %s on the chosen route before range and build expansion', async format => {
  const route = await session.editRoute({ type: 'save', title: 'Short walk' })
  await session.editRoute({ type: 'exclude', id: route, slides: ['marsh'], exclude: true })

  const pages = pagePlan(session.state.slides, { ...defaultOptions, format, route, includeHidden: true })

  expect(pages.map(page => page.id)).toEqual(['gate'])
})

it('links a selection spanning partial inline formatting without changing surrounding content', async () => {
  const ref = { slide: 'gate', k: 'label' }
  await session.apply({ type: 'setInnerHtml', ref, html: "<b class='place'>Near marsh</b> &amp; <em>far gate</em>" }, 'Prepare text')

  await session.apply({ type: 'setSlideLink', ref, target: 'marsh', textRange: { start: 5, end: 16, text: 'marsh & far' } }, 'Link selected words')

  expect(session.doc.source).toContain("<b class='place'>Near </b><a href=\"#marsh\"><b class='place'>marsh</b> &amp; <em>far</em></a><em> gate</em>")
})

it('rejects an entire selection that leaves only hidden slides and preserves both files', async () => {
  const id = await session.editRoute({ type: 'save', title: 'Short walk' })
  const other = await session.editRoute({ type: 'save', title: 'Long walk' })
  const before = session.snapshot()

  const leaveOut = (slides: string[]) => session.editRoute({ type: 'exclude', id, slides, exclude: true })
  await expect(leaveOut(['gate', 'marsh'])).rejects.toThrow('one visible slide must remain')
  expect(session.snapshot()).toEqual(before)
  await leaveOut(['marsh'])
  await expect(leaveOut(['gate'])).rejects.toThrow('one visible slide must remain')

  expect(session.state.issues.filter(issue => issue.severity === 'error')).toEqual([])
  expect(pagePlan(session.state.slides, { ...defaultOptions, route: other }).map(p => p.id)).toEqual(['gate', 'marsh'])
  await session.travel(false)
  expect(session.snapshot()).toEqual(before)
})

it('clears switch links in slide content and direct-child notes and undoes the deletion byte-for-byte', async () => {
  const id = await session.editRoute({ type: 'save', title: 'Quiet walk' })
  const anchor = "<a href='#' data-route='quiet-walk'>Quiet</a>"
  await session.apply({ type: 'setInnerHtml', ref: { slide: 'gate', k: 'label' }, html: anchor }, 'Link the slide')
  await session.apply({ type: 'setNotes', id: 'marsh', html: '<p>' + anchor + '</p>' }, 'Link the notes')
  const before = session.snapshot()

  await session.editRoute({ type: 'delete', id })

  expect(session.doc.source).toBe(before.get('slides.html')!.toString().replaceAll("data-route='quiet-walk'", "data-route=''"))
  expect(session.state.issues.filter(issue => issue.code === 'unknown-route')).toEqual([])
  await session.travel(false)
  expect(session.snapshot()).toEqual(before)
})
