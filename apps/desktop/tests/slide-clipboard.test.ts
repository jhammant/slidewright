import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DeckSession } from '../src/main/session'
import { copySlides } from '../src/main/slide-clipboard'
import { copySample } from '../../../examples/copy-sample'

let profile: string
let source: DeckSession, target: DeckSession
const options = { templates: resolve('../../packages/runtime/themes/default/templates.html') }
const first = '<section class="slide" data-id="map"><img src="assets/map.svg#pin" srcset="assets/map.svg 2x">' +
  '<div style="background-image:url(assets/map.svg)"></div></section>'
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'sw-paste-'))
  for (const name of ['source', 'target']) {
    const folder = join(profile, name)
    await copySample(folder)
    await writeFile(join(folder, 'assets/map.svg'), name)
    if (name === 'source') await writeFile(join(folder, 'slides.html'), first)
  }
  source = await DeckSession.open(join(profile, 'source'), options)
  target = await DeckSession.open(join(profile, 'target'), options)
})
afterEach(async () => {
  await Promise.all([source.close(), target.close()])
  await rm(profile, { recursive: true, force: true })
})

it('snapshots assets, resolves a name clash once across attributes and CSS, and undoes only the paste', async () => {
  const before = target.doc.source
  const copy = await copySlides([source.doc.slideHtml('map')], source.files)
  await source.close()

  const ids = await target.paste(copy, 0)
  await target.flush()

  expect(ids).toEqual(['map'])
  expect(target.doc.slideHtml('map')).toBe(first.replaceAll('assets/map.svg', 'assets/map-2.svg'))
  expect(await readFile(join(target.dir, 'assets/map.svg'), 'utf8')).toBe('target')
  expect(await readFile(join(target.dir, 'assets/map-2.svg'), 'utf8')).toBe('source')
  expect(await target.travel(false)).toBe('Paste slides')
  await target.flush()
  expect(target.doc.source).toBe(before)
  await expect(readFile(join(target.dir, 'assets/map-2.svg'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await target.travel(true)).toBe('Paste slides')
  await target.flush()
  expect(await readFile(join(target.dir, 'assets/map-2.svg'), 'utf8')).toBe('source')
})

it('keeps matching assets and rolls back new files when a later slide cannot be inserted', async () => {
  const copy = await copySlides([first], source.files)
  const existing = await readFile(join(target.dir, 'assets/map.svg'))
  const before = target.doc.source

  await expect(target.paste({ ...copy, html: [first, '<aside>invalid slide</aside>'] }, 0)).rejects.toThrow()
  await expect(readFile(join(target.dir, 'assets/map-2.svg'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(target.doc.source).toBe(before)
  expect(target.state.undo).toBeNull()
  await target.paste({ html: [first], assets: new Map([['assets/map.svg', existing], ['unreferenced.svg', Buffer.from('unused')]]) }, 0)
  await target.flush()

  expect(target.doc.slideHtml('map')).toBe(first)
  await expect(readFile(join(target.dir, 'assets/unreferenced.svg'))).rejects.toMatchObject({ code: 'ENOENT' })
  await target.travel(false)
  await target.flush()
  expect(await readFile(join(target.dir, 'assets/map.svg'))).toEqual(existing)
})

it('restores an inserted image from the same document’s clipboard after undo', async () => {
  const bytes = Buffer.from('<svg/>')
  await source.importAsset('map', null, 'new-pin.svg', bytes)
  const copy = { ...await source.copy(['map']), source: source.id }
  await source.travel(false)

  const [id] = await source.paste(copy, 1)
  await source.flush()

  expect(source.doc.slideHtml(id!)).toContain('src="assets/new-pin.svg"')
  expect(await readFile(join(source.dir, 'assets/new-pin.svg'))).toEqual(bytes)
  expect(await source.travel(false)).toBe('Paste slides')
  await source.flush()
  await expect(readFile(join(source.dir, 'assets/new-pin.svg'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('preserves a replacement image when pasting older bytes into the same document', async () => {
  const copy = { ...await source.copy(['map']), source: source.id }
  await writeFile(join(source.dir, 'assets/map.svg'), 'replacement')

  const [id] = await source.paste(copy, 1)
  await source.flush()

  expect(source.doc.slideHtml(id!)).toContain('src="assets/map-2.svg#pin"')
  expect(await readFile(join(source.dir, 'assets/map.svg'), 'utf8')).toBe('replacement')
  expect(await readFile(join(source.dir, 'assets/map-2.svg'), 'utf8')).toBe('source')
})

it('copies Reveal lazy images and background media with source-preserving URL replacements', async () => {
  const html = '<section class="slide" data-id="lazy" data-background-image = \'assets/map.svg\' ' +
    'data-background-video="assets/walk.mp4,&#32; assets/other.webm"><img data-src = "assets/map.svg#pin"></section>'
  await Promise.all([source, target].map(session => writeFile(join(session.dir, 'assets/walk.mp4'), session.id)))
  await writeFile(join(source.dir, 'assets/other.webm'), 'other')
  await writeFile(join(target.dir, 'assets/other.webm'), 'existing')
  const copy = await copySlides([html], source.files)

  await target.paste(copy, 0)
  await target.flush()

  expect(target.doc.slideHtml('lazy')).toBe(html.replaceAll('assets/map.svg', 'assets/map-2.svg').replace('walk.mp4', 'walk-2.mp4').replace('other.webm', 'other-2.webm'))
  expect(await readFile(join(target.dir, 'assets/map-2.svg'), 'utf8')).toBe('source')
  expect(await readFile(join(target.dir, 'assets/walk-2.mp4'), 'utf8')).toBe(source.id)
  expect(await readFile(join(target.dir, 'assets/other-2.webm'), 'utf8')).toBe('other')
})

it('escapes apostrophes and parentheses when renaming a CSS URL', async () => {
  const path = "assets/route's (west).svg"
  const url = 'assets/route%27s%20%28west%29.svg#map'
  const html = '<section class="slide" data-id="css"><div style="background:url(\'' + url + '\')"></div></section>'
  await Promise.all([source, target].map(session => writeFile(join(session.dir, path), session.id)))
  const copy = await copySlides([html], source.files)

  await target.paste(copy, 0)
  await target.flush()

  expect(target.doc.slideHtml('css')).toBe(html.replace('.svg#map', '-2.svg#map'))
  expect(await readFile(join(target.dir, path.replace('.svg', '-2.svg')), 'utf8')).toBe(source.id)
})

it('reconciles route exclusions and switches with the receiving deck and undoes the paste', async () => {
  const id = await source.editRoute({ type: 'save', title: 'Reed walk' })
  const html = '<section class=slide data-id=harbour data-exclude-routes="reed-walk  short-walk">' +
    '<a href="#" data-route="short-walk">Short</a><aside class=notes><a href="#" data-route="reed-walk">Walk</a></aside></section>'
  await source.insert([html], 1, 'Add harbour')
  const copy = await source.copy(['harbour'])
  const before = target.doc.source

  await target.paste(copy, 0)

  expect(target.doc.slideHtml('harbour')).toBe(html.replace(id + ' ', '').replace('data-route="reed-walk"', 'data-route=""'))
  expect(target.state.issues.filter(i => i.severity === 'error')).toEqual([])
  await target.travel(false)
  expect(target.doc.source).toBe(before)
})

it('remaps group links in both directions, keeping builds, external links, and reserved incoming IDs', async () => {
  const a = '<section class=slide data-id=gate><a href="#welcome/02">Detail</a>' +
    '<a href="other.html#welcome">External</a><a href="#folder">Existing</a></section>'
  const b = '<section class=slide data-id=welcome><a href="#gate">Return</a></section>'
  const c = '<section class=slide data-id=welcome-2>Spare</section>'
  await source.insert([a, b, c], 1, 'Add route')
  const copy = await source.copy(['gate', 'welcome', 'welcome-2'])
  const before = target.doc.source

  const ids = await target.paste(copy, 0)

  expect(ids).toEqual(['gate', 'welcome-3', 'welcome-2'])
  expect(target.doc.slideHtml('gate')).toBe(a.replace('#welcome/02', '#welcome-3/02'))
  expect(target.doc.slideHtml('welcome-3')).toBe(b.replace('data-id=welcome', 'data-id=welcome-3'))
  await target.travel(false)
  expect(target.doc.source).toBe(before)
})

async function write(session: DeckSession, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(session.dir, path)), { recursive: true })
    await writeFile(join(session.dir, path), text)
  }
}
const missing = { code: 'ENOENT' }

it('brings the fonts, images and stylesheets a slide’s stylesheet pulls in, renaming clashes, and undo removes them', async () => {
  const html = '<section class="slide" data-id="type"><style>@import "assets/css/type.css";</style><h1 class="walk">Walk</h1></section>'
  const type = '@import url(more.css);\n@font-face { font-family: Walk; src: url("../fonts/walk.woff2") format("woff2") }\n' +
    '.walk { background: url(../../theme/hills.png#top) }\n'
  await write(source, { 'assets/css/type.css': type, 'assets/css/more.css': '.walk { color: teal }',
    'assets/fonts/walk.woff2': 'source font', 'theme/hills.png': 'hills', 'assets/fonts/unused.woff2': 'unused' })
  await write(target, { 'assets/walk.woff2': 'target font' })
  await source.insert([html], 0, 'Add type')
  const copy = await source.copy(['type'])
  const before = target.doc.source

  await target.paste(copy, 0)
  await target.flush()

  const read = (path: string) => readFile(join(target.dir, path), 'utf8')
  expect(target.doc.slideHtml('type')).toBe(html.replace('assets/css/type.css', 'assets/type.css'))
  expect(await read('assets/type.css')).toBe(type.replace('../fonts/walk.woff2', 'walk-2.woff2').replace('../../theme/hills.png', 'hills.png'))
  expect(await read('assets/more.css')).toBe('.walk { color: teal }')
  expect(await read('assets/walk-2.woff2')).toBe('source font')
  expect(await read('assets/walk.woff2')).toBe('target font')
  expect(await read('assets/hills.png')).toBe('hills')
  await expect(read('assets/unused.woff2')).rejects.toMatchObject(missing)
  await target.travel(false)
  await target.flush()
  expect(target.doc.source).toBe(before)
  for (const path of ['assets/type.css', 'assets/more.css', 'assets/walk-2.woff2', 'assets/hills.png']) await expect(read(path)).rejects.toMatchObject(missing)
  expect(await read('assets/walk.woff2')).toBe('target font')
})

it('keeps a stylesheet’s links when pasting into the same deck and follows an import cycle once', async () => {
  const html = '<section class="slide" data-id="loop"><link rel="stylesheet" href="assets/a.css"><p>Loop</p></section>'
  await write(source, { 'assets/a.css': '@import "b.css"; p { background: url(map.svg) }', 'assets/b.css': '@import "a.css";' })
  await source.insert([html], 0, 'Add loop')
  const copy = { ...await source.copy(['loop']), source: source.id }

  const [id] = await source.paste(copy, 1)
  await source.flush()

  expect([...copy.assets.keys()].sort()).toEqual(['assets/a.css', 'assets/b.css', 'assets/map.svg'])
  expect(source.doc.slideHtml(id!)).toBe(html.replace('data-id="loop"', 'data-id="' + id + '"'))
  await expect(readFile(join(source.dir, 'assets/a-2.css'))).rejects.toMatchObject(missing)
})

it('rewrites a block stylesheet’s links to renamed fonts and images', async () => {
  const html = '<section class="slide" data-id="glow"><div data-block="glow" data-k="glow">Glow</div></section>'
  const css = '@font-face { font-family: Glow; src: url(../assets/glow.woff2) }\n.glow { background: url("../assets/glow.png") }\n'
  await write(source, { 'blocks/glow.js': 'deck.block("glow", () => {})', 'blocks/glow.css': css,
    'assets/glow.woff2': 'source font', 'assets/glow.png': 'glow' })
  await write(target, { 'assets/glow.woff2': 'target font' })
  await source.insert([html], 0, 'Add glow')
  const copy = await source.copy(['glow'])

  await target.paste(copy, 0)
  await target.flush()

  const read = (path: string) => readFile(join(target.dir, path), 'utf8')
  expect(target.doc.slideHtml('glow')).toBe(html)
  expect(await read('blocks/glow.css')).toBe(css.replace('glow.woff2', 'glow-2.woff2'))
  expect(await read('assets/glow-2.woff2')).toBe('source font')
  expect(await read('assets/glow.png')).toBe('glow')
  await target.travel(false)
  await target.flush()
  for (const path of ['blocks/glow.css', 'blocks/glow.js', 'assets/glow-2.woff2', 'assets/glow.png']) await expect(read(path)).rejects.toMatchObject(missing)
})
