// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"handleDisabledFileLoadingAsSuccess":true}}
import { describe, expect, it } from 'vitest'
import { assemble, DeckDoc, excludeFromRoute, lintDeck, lintManifest, lintSlides, parseManifest, renameBlocks, updateManifest, updateRoute,
  type AssembleResources, type DeckFiles } from '../src/index.js'

function memory(initial: Record<string, string | Uint8Array>): DeckFiles {
  const files = new Map(Object.entries(initial))
  function get(path: string) {
    const value = files.get(path)
    if (value === undefined) throw new Error('File not found: ' + path)
    return value
  }
  return {
    async read(path) {
      const value = get(path)
      return typeof value === 'string' ? value : new TextDecoder().decode(value)
    },
    async readBytes(path) {
      const value = get(path)
      return typeof value === 'string' ? new TextEncoder().encode(value) : value
    },
    async write(path, text) { files.set(path, text) },
    async exists(path) { return files.has(path) },
    async list(dir) { return [...files.keys()].filter(path => !dir || path.startsWith(dir + '/')) }
  }
}

const manifest = { format: 'slidewright/1', title: 'Paper < & >', lang: 'fr',
  size: { width: 800, height: 450 }, vars: { literal: '</ScRiPt><aside>Still JSON</aside>' }, extra: [1, 2] }
const css = '/* url(ignored) */\n.hero { background: url( "assets/sky%20map.png?v=1" ); content: "url(ignored)" }'
const slides = [
  '<section class=slide data-id=one>', '  <!-- retain -->',
  "  <img src='assets/sky%20map.png' srcset='assets/sky%20map.png 1x, assets/large.png 2x'>",
  '  <video poster="assets/sky%20map.png" src="assets/clip.mp4"></video>',
  '  <a href="assets/info.pdf">Read</a> <a href="#one">Here</a>',
  '  <b style="background: url(assets/sky%20map.png)">Text</b>',
  '  <svg><use href="assets/shape.svg#icon"/></svg>',
  '  <style>.example { background:url(assets/large.png) }</style>',
  '  <aside class=notes><p>private</p></aside>', '</section>'
].join('\r\n')
const resources: AssembleResources = { defaultThemeCss: '.built-in {}', runtimeCss: '.runtime {}',
  runtimeJs: 'window.runtimeReady = "</SCRIPT>"' }
function fullFiles() {
  return memory({ 'deck.json': JSON.stringify(manifest), 'slides.html': slides, 'deck.css': css,
    'deck.js': 'window.deckReady = true', 'assets/sky map.png': Uint8Array.of(0, 255, 13),
    'assets/large.png': 'hi', 'assets/shape.svg': '<svg/>', 'assets/info.pdf': '%PDF', 'assets/clip.mp4': 'clip',
    'themes/paper/theme.css': "@font-face { src: url('fonts/display.woff2') } .a {background:URL(../../assets/large.png)}",
    'themes/paper/fonts/display.woff2': 'font' })
}

describe('manifest', () => {
  it('applies defaults and preserves unknown fields', () => {
    const text = '{"format":"slidewright/1","title":"Quiet","future":{"n":2}}'
    expect(parseManifest(text)).toEqual({ format: 'slidewright/1', title: 'Quiet', size: { width: 1920, height: 1080 },
      theme: 'default', lang: 'en', vars: {}, future: { n: 2 } })
  })
  it('preserves indentation, CRLF, trailing newline, compact formatting and omitted defaults', () => {
    const json = '{\r\n\t"format": "slidewright/1",\r\n\t"title": "Sky",\r\n\t"extra": true\r\n}\r\n'
    expect(updateManifest(json, { title: 'Sea' })).toBe(json.replace('Sky', 'Sea'))
    expect(updateManifest('{"format":"slidewright/1","title":"A"}', { title: 'B' })).toBe('{"format":"slidewright/1","title":"B"}')
  })
  it.each([
    ['bad JSON', 'invalid-json'], ['[]', 'invalid-manifest'], ['{"title":"A"}', 'invalid-format'],
    ['{"format":"slidewright/1"}', 'invalid-title'],
    [JSON.stringify({ ...manifest, size: { width: 0, height: 2 } }), 'invalid-size'],
    [JSON.stringify({ ...manifest, theme: '../escape' }), 'invalid-theme'],
    [JSON.stringify({ ...manifest, vars: { n: 3 } }), 'invalid-vars'],
    [JSON.stringify({ ...manifest, lang: false }), 'invalid-lang'],
    [JSON.stringify({ ...manifest, travel: 'zoom' }), 'invalid-travel'],
  ])('rejects %s and reports %s', (text, code) => {
    expect(() => parseManifest(text!)).toThrow(/deck\.json/)
    expect(lintManifest(text!)).toContainEqual(expect.objectContaining({ code, file: 'deck.json', line: 1, severity: 'error' }))
  })
  it('accepts both ways of moving between slides and drops the field to go back to cutting', () => {
    const compact = '{"format":"slidewright/1","title":"Walk"}'

    const fly = updateManifest(compact, { travel: 'fly' })
    const cut = updateManifest(fly, { travel: undefined })

    expect(parseManifest(fly).travel).toBe('fly')
    expect(lintManifest(JSON.stringify({ ...manifest, travel: 'cut' }))).toEqual([])
    expect(cut).toBe(compact)
  })
  it('points to the failing field and reports multiple independent problems', () => {
    const issues = lintManifest('{\n  "format": "new",\n  "title": false\n}')
    expect(issues.map(i => [i.code, i.line])).toEqual([['invalid-format', 2], ['invalid-title', 3]])
  })
})

describe('lint', () => {
  it('reports every slide rule with the offending line and id', () => {
    const source = ['not a slide', '<div></div>', '<section class=slide></section>', '<section class=slide data-id=BAD></section>',
      '<section class=slide data-id=one>', '<p data-k=A></p><p data-k=A></p><b data-k="bad key"></b>',
      '<b data-s=-1></b><b data-s=1.2></b><b data-s=1 data-s-end=1></b><b data-s-end=3></b><b data-fx=spin></b>',
      '<div><aside class=notes></aside></div><aside class=notes></aside>', '</section>',
      '<section class=slide data-id=one></section>'].join('\r\n')
    const issues = lintSlides(source)
    expect(issues.map(i => [i.code, i.line, i.slide])).toEqual([
      ['invalid-top-level', 1, undefined], ['invalid-top-level', 2, undefined], ['missing-id', 3, undefined],
      ['invalid-id', 4, 'BAD'], ['duplicate-key', 6, 'one'], ['invalid-key', 6, 'one'],
      ['bad-step', 7, 'one'], ['bad-step', 7, 'one'], ['bad-step', 7, 'one'], ['bad-step', 7, 'one'],
      ['bad-effect', 7, 'one'], ['nested-notes', 8, 'one'], ['duplicate-notes', 8, 'one'], ['duplicate-id', 10, 'one']
    ])
    expect(issues.every(i => i.message && i.file === 'slides.html' && i.severity === 'error')).toBe(true)
  })
  it('checks missing assets across all supported contexts and skips network, data and fragment URLs', async () => {
    const files = memory({ 'deck.json': JSON.stringify(manifest), 'slides.html': [
      '<section class=slide data-id=one>', '<img src=lost.jpg>', '<a href=lost.pdf></a>',
      '<video poster="lost.png"></video>', '<img srcset="data:image/png;base64,AA== 1x, lost2.png 2x">',
      '<p style="background: url(lost3.png)"></p>', '<style>p{background:url(lost4.png)}</style>',
      '<img src="//example.invalid/no"><a href="#one"></a><img src="https://example.invalid/no">',
      '<b style="background: url(../../../outside)"></b></section>'].join('\n'),
      'deck.css': '\nbody { background: url(lost5.png) }' })
    const issues = await lintDeck(files)
    expect(issues.map(i => [i.file, i.line, i.slide, i.code])).toEqual([
      ...[2, 3, 4, 5, 6, 7].map(line => ['slides.html', line, 'one', 'missing-asset']),
      ['slides.html', 9, 'one', 'invalid-asset'], ['deck.css', 2, undefined, 'missing-asset']
    ])
  })
  it('reports missing required files and checks custom theme-relative URLs', async () => {
    const missing = await lintDeck(memory({}))
    expect(missing.map(i => i.file).sort()).toEqual(['deck.json', 'slides.html'])
    expect(missing.every(i => i.code === 'missing-file')).toBe(true)
    const files = fullFiles()
    await files.write('deck.json', JSON.stringify({ ...manifest, theme: './themes/paper' }))
    expect(await lintDeck(files)).toEqual([])
    await files.write('themes/paper/theme.css', 'a{background:url(unknown.png)}')
    expect(await lintDeck(files)).toMatchObject([{ code: 'missing-asset', file: 'themes/paper/theme.css', line: 1 }])
  })
})

describe('assemble', () => {
  it('links styles and scripts in format order and preserves the entire fragment and original manifest', async () => {
    const files = fullFiles()
    const html = await assemble(files, { assets: 'link', mode: 'edit', baseUrl: '/deck/', runtimeUrl: '/app' })
    const page = new DOMParser().parseFromString(html, 'text/html')
    expect(page.documentElement.lang).toBe('fr')
    expect(page.documentElement.dataset.mode).toBe('edit')
    expect(page.title).toBe(manifest.title)
    expect(page.querySelector('base')?.getAttribute('href')).toBe('/deck/')
    expect([...page.querySelectorAll('link')].map(l => l.getAttribute('href'))).toEqual([
      '/app/themes/default/theme.css', '/app/runtime.css', '/deck/deck.css'])
    expect([...page.querySelectorAll('script[src]')].map(s => s.getAttribute('src'))).toEqual(['/app/runtime.js', '/deck/deck.js'])
    expect(JSON.parse(page.querySelector('#deck-manifest')!.textContent!)).toEqual(manifest)
    expect(html).toContain(slides)
    expect(page.querySelector('main')?.dataset).toMatchObject({ width: '800', height: '450' })
  })
  it('resolves custom themes under a relative base exactly once and omits optional scripts/styles', async () => {
    const files = memory({ 'deck.json': JSON.stringify({ ...manifest, theme: './ink' }), 'slides.html': slides })
    const html = await assemble(files, { assets: 'link', baseUrl: 'content', runtimeUrl: '/play', stripNotes: true })
    const page = new DOMParser().parseFromString(html, 'text/html')
    const base = new URL(page.querySelector('base')!.getAttribute('href')!, 'https://example.invalid/pub/index.html')
    expect([...page.querySelectorAll('link')].map(l => new URL(l.getAttribute('href')!, base).pathname)).toEqual([
      '/pub/content/ink/theme.css', '/play/runtime.css'])
    expect(page.querySelectorAll('script[src]')).toHaveLength(1)
    expect(html).not.toContain('private')
  })
  it('inlines CSS, JS, binary assets, font paths, SVG fragments, srcset descriptors and a safe JSON script', async () => {
    const files = fullFiles()
    await files.write('deck.json', JSON.stringify({ ...manifest, theme: './themes/paper' }))
    const html = await assemble(files, { assets: 'inline', mode: 'print', stripNotes: true }, resources)
    const page = new DOMParser().parseFromString(html, 'text/html')
    const png = 'data:image/png;base64,AP8N'
    expect(page.querySelectorAll('link,base,script[src],aside.notes')).toHaveLength(0)
    expect(page.querySelector('img')?.getAttribute('src')).toBe(png)
    expect(page.querySelector('img')?.getAttribute('srcset')).toBe(png + ' 1x, data:image/png;base64,aGk= 2x')
    expect(page.querySelector('video')?.getAttribute('poster')).toBe(png)
    expect(page.querySelector('video')?.getAttribute('src')).toBe('data:video/mp4;base64,Y2xpcA==')
    expect(page.querySelector('a')?.getAttribute('href')).toBe('data:application/pdf;base64,JVBERg==')
    expect(page.querySelector('use')?.getAttribute('href')).toBe('data:image/svg+xml;base64,PHN2Zy8+#icon')
    expect(page.querySelector('b')?.getAttribute('style')).toBe('background: url(' + png + ')')
    const styles = [...page.querySelectorAll('style')].map(s => s.textContent)
    expect(styles[0]).toContain("url('data:font/woff2;base64,Zm9udA==')")
    expect(styles[1]).toBe(resources.runtimeCss)
    expect(styles[2]).toContain(png)
    expect(styles[3]).toContain('data:image/png;base64,aGk=')
    expect(page.querySelectorAll('script')).toHaveLength(3)
    expect(JSON.parse(page.querySelector('#deck-manifest')!.textContent!)).toEqual({ ...manifest, theme: './themes/paper' })
    expect(html.indexOf('runtimeReady')).toBeLessThan(html.indexOf('deckReady'))
    expect(html).not.toContain('assets/')
  })
  it('inlines the default theme and resolves its assets from the supplied deck files', async () => {
    const html = await assemble(fullFiles(), { assets: 'inline' }, { ...resources, defaultThemeCss: '.a{background:url(assets/large.png)}' })
    expect(html).toContain('<style>.a{background:url(data:image/png;base64,aGk=)}</style>')
    expect(html).toContain('private')
  })
  it('reports a missing resource bundle or local asset clearly', async () => {
    const files = fullFiles()
    await expect(assemble(files, { assets: 'inline' })).rejects.toThrow(/requires.*resources/)
    await files.write('deck.css', '.a {background:url(lost.png)}')
    await expect(assemble(files, { assets: 'inline' }, resources)).rejects.toThrow(/Missing asset: lost.png/)
  })
  it('edits, persists, lints, exports, and restores an undo snapshot through the public API', async () => {
    const files = fullFiles()
    const undo = await files.read('slides.html')
    const doc = DeckDoc.parse(undo)
    const { doc: edited } = doc.apply({ type: 'setText', ref: { slide: 'one', path: [2] }, text: 'Updated' })
    await files.write('slides.html', edited.source)
    const issues = await lintDeck(files)
    const html = await assemble(files, { assets: 'inline' }, resources)
    const page = new DOMParser().parseFromString(html, 'text/html')
    expect(page.querySelector('main a')?.textContent).toBe('Updated')
    expect(issues).toEqual([])
    await files.write('slides.html', undo)
    expect(await files.read('slides.html')).toBe(slides)
  })
})

it('embeds nested stylesheet dependencies relative to each stylesheet and lints their original locations', async () => {
  const files = fullFiles()
  await files.write('deck.css', '@import "extra/screen.css" screen;')
  await files.write('extra/screen.css', 'p { background: url(../assets/large.png) }')
  const page = await assemble(files, { assets: 'inline' }, resources)
  const imported = page.match(/@import "data:text\/css;base64,([^"]+)"/)?.[1]
  expect(atob(imported!)).toBe('p { background: url(data:image/png;base64,aGk=) }')
  await files.write('extra/screen.css', '\np { background: url(missing.png) }')
  expect(await lintDeck(files)).toMatchObject([{ code: 'missing-asset', file: 'extra/screen.css', line: 2 }])
  await files.write('extra/screen.css', '@import url(../deck.css)')
  await expect(assemble(files, { assets: 'inline' }, resources)).rejects.toThrow(/circular stylesheet/i)
})

it('updates manifest fields without rounding unknown numbers or altering nested JSON formatting', () => {
  const original = '{\r\n\t"opaque" : { "title":"unrelated", "huge": 900719925474099389 },\r\n\t"title":"old",\r\n\t"format": "slidewright/1"\r\n}\r\n'
  expect(updateManifest(original, { title: 'new' })).toBe(original.replace('"old"', '"new"'))
  const updated = updateManifest(original, { size: { width: 100, height: 80 } })
  expect(updated).toContain('"size": {\r\n\t\t"width": 100,\r\n\t\t"height": 80\r\n\t}')
  expect(updateManifest(updated, { size: undefined })).toBe(original)
  expect(lintManifest(original.replace('"old"', 'null'))[0]?.line).toBe(3)
})

it.each([
  'data-s="0"', 'data-s-end="0"', 'data-s="0" data-s-end="0"',
  'data-s="0" data-s-end="2"', 'data-s="2" data-s-end="0"',
])('warns once for an always-visible element with %s', attributes => {
  const source = '<section class=slide data-id=title>\r\n<p\r\n ' + attributes + '>Intro</p></section>'
  const issues = lintSlides(source)
  expect(issues).toEqual([{ code: 'step-zero', severity: 'warning', file: 'slides.html', slide: 'title', line: 3,
    message: expect.stringMatching(/steps start at 1.*element is treated as always visible/i) }])
})

it('warns on the incoming Morph attribute when its direct predecessor shares no content keys', () => {
  const slide = (id: string, key: string, morph = '') =>
    `<section class="slide" data-id="${id}" ${morph}><div><b data-k="${key}">Map</b></div><aside class="notes" data-k="notes"></aside></section>`
  const source = [slide('first', 'a', 'data-morph'), slide('second', 'b', 'data-morph'),
    slide('third', 'b', 'data-morph'), slide('fourth', 'a')].join('\n')

  const issues = lintSlides(source)

  expect(issues.map(({ code, severity, line, slide }) => ({ code, severity, line, slide }))).toEqual([
    { code: 'morph-no-shared-keys', severity: 'warning', line: 1, slide: 'first' },
    { code: 'morph-no-shared-keys', severity: 'warning', line: 2, slide: 'second' }
  ])
})

it('checks duplicate routes, unknown references and routes empty after hiding or exclusion', async () => {
  const route = { id: 'brief', title: 'Brief walk' }
  const json = { format: 'slidewright/1', title: 'Field walk', routes: [route] }
  const html = '<section class=slide data-id=one data-exclude-routes="brief unknown"><a data-route="other" href="#">Switch</a></section>\n' +
    '<section class=slide data-id=two data-hidden></section>'

  const issues = await lintDeck(memory({ 'deck.json': JSON.stringify(json), 'slides.html': html }))
  const duplicates = lintManifest(JSON.stringify({ ...json, routes: [route, route] }))

  expect(issues.map(i => i.code)).toEqual(['unknown-route', 'unknown-route', 'empty-route'])
  expect(duplicates.map(i => i.code)).toEqual(['duplicate-route-id'])
})

it('changes only the route attribute value and removes it after the last exclusion', () => {
  const html = "<!-- Trail -->\r\n<section class=slide data-id=start  data-exclude-routes='short' ><h1>Path</h1></section>"
  const doc = DeckDoc.parse(html)
  const add = doc.apply(excludeFromRoute(doc.slides()[0]!, 'wet', true)).doc
  const remove = add.apply(excludeFromRoute(add.slides()[0]!, 'short', false)).doc

  expect(add.source).toBe(html.replace("'short'", "'short wet'"))
  expect(remove.source).toBe(html.replace("'short'", "'wet'"))
  expect(remove.apply(excludeFromRoute(remove.slides()[0]!, 'wet', false)).doc.source)
    .toBe(html.replace(" data-exclude-routes='short'", ''))
})

it('edits, duplicates and removes a route without normalising unknown fields or neighbouring entries', () => {
  const first = '{ "id" : "wet", "title": "Rain", "extension": { "n":9007199254740993, "detail":"}{" } }'
  const last = '{ "id":"dry", "title":"Dry" }'
  const source = '{"format":"slidewright/1","title":"Walk","routes":[\r\n  ' + first + ',\r\n  ' + last + '\r\n]}'

  const renamed = updateRoute(source, 'wet', { id: 'wet', title: 'Rainy path' })
  const copy = updateRoute(renamed, 'wet-copy', { id: 'wet-copy', title: 'Rain copy' }, 'wet')

  expect(renamed).toBe(source.replace('"Rain"', '"Rainy path"'))
  expect(copy).toContain(first.replace('"wet"', '"wet-copy"').replace('"Rain"', '"Rain copy"'))
  expect(updateRoute(copy, 'wet-copy', null)).toBe(renamed)
})

it('keeps authored separators and skips existing memberships in a mixed selection', () => {
  const html = "<section class=slide data-id=a data-exclude-routes='brief  keynote'></section>\n" +
    "<section class=slide data-id=b data-exclude-routes='brief&#9; demo   keynote'></section>"
  const original = DeckDoc.parse(html)

  let doc = original
  for (const slide of original.slides()) doc = doc.apply(excludeFromRoute(slide, 'demo', true)).doc
  const remove = doc.apply(excludeFromRoute(doc.slide('a')!, 'demo', false))

  expect(doc.source).toBe(html.replace("brief  keynote'", "brief  keynote demo'"))
  expect(remove.doc.source).toBe(html)
  expect(doc.apply(excludeFromRoute(doc.slide('b')!, 'demo', true)).touched).toEqual([])
})

it('allows Morph across an omitted slide only when an included predecessor shares a key', () => {
  const html = '<section class=slide data-id=a><p data-k=boat></p></section>' +
    '<section class=slide data-id=b data-exclude-routes=short><p data-k=tree></p></section>' +
    '<section class=slide data-id=c data-morph><p data-k=boat></p></section>'
  const routes = [{ id: 'short', title: 'Short walk' }]

  const issues = lintSlides(html, routes)
  const hidden = lintSlides(html.replace('data-id=a', 'data-id=a data-hidden'), routes)

  expect(issues).toEqual([])
  expect(hidden).toMatchObject([{ slide: 'c', code: 'morph-no-shared-keys' }])
})

it('rejects linking a table row before any parser-relocated anchor can be saved', () => {
  const html = '<section class=slide data-id=a><table><tbody><tr data-k=row><td>Map</td></tr></tbody></table></section>'
  const doc = DeckDoc.parse(html)

  const link = () => doc.apply({ type: 'setSlideLink', ref: { slide: 'a', k: 'row' }, target: 'a' })

  expect(link).toThrow('cannot be wrapped in a link')
  expect(doc.source).toBe(html)
})

it.each([
  ['<a href="#a" data-k="target"/><circle/>', '<g data-k="target"/><circle/>'],
  ['<a style="fill:blue" href="#a"><circle/></a><path/>', '<g style="fill:blue"><circle/></g><path/>'],
  ['<a href="#a"/><circle/>', '<circle/>']
])('unlinks an SVG anchor without changing its namespace or its next sibling: %s', (before, after) => {
  const svg = (graphics: string) => '<section class=slide data-id=a><svg>' + graphics + '</svg></section>'
  const doc = DeckDoc.parse(svg(before))

  const result = doc.apply({ type: 'setSlideLink', ref: { slide: 'a', path: [0, 0] }, target: null }).doc

  expect(result.source).toBe(svg(after))
  expect(result.elements('a')).toHaveLength(1)
  expect(result.elements('a')[0]!.children.map(el => el.tag)).toEqual(after.startsWith('<g') ? ['g', after.includes('<path') ? 'path' : 'circle'] : ['circle'])
})

it('links the whole variable and rejects ranges that split its displayed value', () => {
  const variable = "<span data-var='customer'>Winter reeds</span>"
  const html = '<section class=slide data-id=a><p>Visit ' + variable + ' soon</p></section>'
  const doc = DeckDoc.parse(html)
  const link = (path: number[], textRange?: { start: number; end: number; text: string }) =>
    doc.apply({ type: 'setSlideLink', ref: { slide: 'a', path }, target: 'a', textRange }).doc.source

  const whole = link([0, 0])
  const range = link([0], { start: 6, end: 18, text: 'Winter reeds' })

  expect(whole).toBe(html.replace(variable, '<a href="#a">' + variable + '</a>'))
  expect(range).toBe(whole)
  expect(() => link([0], { start: 6, end: 12, text: 'Winter' })).toThrow('entire variable')
})

it.each(['video', 'audio', 'label', 'summary', 'span role="button"', 'span role="link"', 'span contenteditable=""'])(
  'rejects a player control as a slide link target: %s', opening => {
    const tag = opening.split(' ')[0]
    const html = '<section class=slide data-id=a><div><' + opening + '>Trail</' + tag + '></div></section>'
    const doc = DeckDoc.parse(html)

    const direct = () => doc.apply({ type: 'setSlideLink', ref: { slide: 'a', path: [0, 0] }, target: 'a' })
    const enclosing = () => doc.apply({ type: 'setSlideLink', ref: { slide: 'a', path: [0] }, target: 'a' })

    expect(direct).toThrow('interactive control')
    expect(enclosing).toThrow('noninteractive')
  })

describe('interactive blocks and web embeds', () => {
  const blockSlides = '<section class="slide" data-id="calc">\n  <div data-block="cost-slider" data-k="calc"><p>Team of 5: 300,000 a year</p></div>\n</section>\n'
  function blockDeck(extra: Record<string, string> = {}, deck: object = { format: 'slidewright/1', title: 'Blocks' }) {
    return memory({ 'deck.json': JSON.stringify(deck), 'slides.html': blockSlides, ...extra })
  }
  const codes = (issues: { code: string }[]) => issues.map(issue => issue.code)

  it('reports a block with no script, a script nothing uses and a block name that is not a slug', async () => {
    const files = blockDeck({ 'blocks/old-chart.js': 'deck.block("old-chart", () => {})', 'blocks/Bad_Name.js': '' })
    const bad = lintSlides('<section class="slide" data-id="a"><div data-block="Big Chart"></div></section>')

    const issues = await lintDeck(files)

    expect(codes(issues).sort()).toEqual(['invalid-block-name', 'missing-block-script', 'unused-block-script'])
    expect(issues[0]).toMatchObject({ slide: 'calc', line: 2, file: 'slides.html' })
    expect(codes(bad)).toEqual(['invalid-block-name'])
  })

  it('accepts a used block with its script and checks assets referenced by its stylesheet', async () => {
    const files = blockDeck({ 'blocks/cost-slider.js': '', 'blocks/cost-slider.css': '.a { background: url(../assets/none.png) }' })

    const issues = await lintDeck(files)

    expect(issues).toEqual([expect.objectContaining({ code: 'missing-asset', file: 'blocks/cost-slider.css', message: 'Missing local asset assets/none.png' })])
  })

  it('accepts exact https origins and localhost http in deck.json embeds and refuses everything else', () => {
    const lint = (embeds: unknown) => codes(lintManifest(JSON.stringify({ format: 'slidewright/1', title: 'E', embeds })))
    const good = ['https://demo.example.com', 'https://demo.example.com:8443', 'http://localhost:5173', 'http://127.0.0.1:8080']
    const bad = ['http://demo.example.com', 'https://user:secret@demo.example.com', 'https://*.example.com', 'https://demo.example.com/path',
      'https://demo.example.com/', 'file:///etc/hosts', 'data:text/html,hi', 'javascript:alert(1)', '*', 'https://', 42]

    const results = bad.map(entry => lint([entry]))

    expect(lint(good)).toEqual([])
    expect(lint('https://demo.example.com')).toEqual(['invalid-embeds'])
    expect(results.every(result => result.join() === 'invalid-embeds')).toBe(true)
    expect(parseManifest(JSON.stringify({ format: 'slidewright/1', title: 'E', embeds: good })).embeds).toEqual(good)
  })

  it('validates embed addresses on slides and warns when the origin is not listed or unsandboxed', () => {
    const slide = (src: string, sandbox = ' sandbox="allow-scripts allow-same-origin"') =>
      '<section class="slide" data-id="web"><iframe data-embed src="' + src + '"' + sandbox + '></iframe></section>'

    const listed = lintSlides(slide('https://demo.example.com/app?x=1'), [], ['https://demo.example.com'])
    const unlisted = lintSlides(slide('https://other.example.com/'), [], ['https://demo.example.com'])
    const refused = ['http://demo.example.com/', 'https://a:b@demo.example.com/', 'https://*.example.com/', 'javascript:alert(1)', 'file:///x', '']
      .map(src => codes(lintSlides(slide(src), [], [])))
    const open = lintSlides(slide('https://demo.example.com/', ''), [], ['https://demo.example.com'])

    expect(listed).toEqual([])
    expect(unlisted).toEqual([expect.objectContaining({ code: 'unlisted-embed', severity: 'warning' })])
    expect(refused.every(result => result.join() === 'invalid-embed')).toBe(true)
    expect(codes(open)).toEqual(['embed-sandbox'])
  })

  it('accepts the camera shapes and mirror switch, and warns about unknown values', () => {
    const slide = (attrs: string) => '<section class="slide" data-id="host"><div data-camera' + attrs + '></div></section>'

    const good = ['', ' data-camera-shape="circle"', ' data-camera-shape="rounded"', ' data-camera-shape="rectangle"', ' data-camera-mirror="off"']
      .flatMap(attrs => lintSlides(slide(attrs)))
    const odd = lintSlides(slide(' data-camera-shape="hexagon" data-camera-mirror="sideways"'))

    expect(good).toEqual([])
    expect(odd.map(issue => [issue.code, issue.severity])).toEqual([['bad-camera-shape', 'warning'], ['bad-camera-mirror', 'warning']])
  })

  it('links block styles after deck.css and block scripts between the runtime and deck.js', async () => {
    const files = blockDeck({ 'deck.css': '', 'deck.js': '', 'blocks/cost-slider.js': 'deck.block("cost-slider", () => {})', 'blocks/cost-slider.css': '.a{}' })

    const html = await assemble(files, { assets: 'link', baseUrl: '/', runtimeUrl: '/__runtime/' })

    const order = ['deck.css"', 'blocks/cost-slider.css"', '__runtime/runtime.js"', 'blocks/cost-slider.js"', '/deck.js"'].map(part => html.indexOf(part))
    expect(order.every(at => at > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('inlines block scripts and styles in single-file pages and leaves decks without blocks unchanged', async () => {
    const files = blockDeck({ 'blocks/cost-slider.js': 'deck.block("cost-slider", () => "</script>")', 'blocks/cost-slider.css': '.a { background: url(../assets/dot.png) }', 'assets/dot.png': 'png' })
    const plain = memory({ 'deck.json': JSON.stringify({ format: 'slidewright/1', title: 'Plain' }), 'slides.html': slides })

    const html = await assemble(files, { assets: 'inline' }, resources)
    const before = await assemble(plain, { assets: 'link' })

    expect(html).toContain('deck.block("cost-slider", () => "<\\/script>")')
    expect(html).toContain('url(data:image/png;base64,')
    expect(before).not.toContain('blocks/')
  })

  it('holds web embeds with an empty srcdoc in assembled pages so nothing loads before the player decides', async () => {
    const web = '<section class="slide" data-id="web"><iframe data-embed src="https://demo.example.com/" title="Demo"></iframe>' +
      '<iframe data-embed srcdoc="<p>Own</p>" src="https://demo.example.com/"></iframe><iframe src="assets/map.html"></iframe></section>'
    const files = memory({ 'deck.json': JSON.stringify({ format: 'slidewright/1', title: 'Web', embeds: ['https://demo.example.com'] }), 'slides.html': web })

    const html = await assemble(files, { assets: 'link' })

    expect(html).toContain('<iframe data-embed src="https://demo.example.com/" title="Demo" srcdoc=""></iframe>')
    expect(html).toContain('srcdoc="<p>Own</p>"')
    expect(html).toContain('<iframe src="assets/map.html"></iframe>')
  })

  it('renames pasted block references with minimal splices', () => {
    const html = '<section class="slide" data-id="a">\n  <div  data-block=\'cost-slider\' data-k="x">Keep <b data-block="cost-slider">this</b></div>\n</section>'

    const renamed = renameBlocks(html, new Map([['cost-slider', 'cost-slider-2']]))

    expect(renamed).toBe(html.replaceAll('cost-slider', 'cost-slider-2'))
    expect(renameBlocks(html, new Map())).toBe(html)
  })
})

describe('lens layers, device frames and step focus', () => {
  const issues = (html: string) => lintSlides('<section class="slide" data-id="tide">' + html + '</section>')
    .map(({ code, severity }) => code + ':' + severity)

  it('accepts a lens over a keyed element, frames, tilts and focus values', () => {
    // Arrange
    const html = '<img data-k="map" src="https://example.com/m.png" alt=""><div data-lens data-lens-over="map" data-lens-size="300" ' +
      'data-lens-shape="square"><p>Tides</p></div><img data-frame="phone" style="--tilt-x: -12deg; --tilt-y: 4.5deg" src="https://example.com/a.png" alt="">'

    // Act
    const found = issues(html)

    // Assert
    expect(found).toEqual([])
  })

  it('warns about a second or nested lens layer, a missing target and unknown options', () => {
    // Arrange
    const html = '<div data-lens data-lens-over="nowhere" data-lens-size="0" data-lens-shape="star"><p data-k="inside">x</p></div>' +
      '<div data-lens data-lens-over="own"><p data-k="own">y</p></div><div><div data-lens></div></div>'

    // Act
    const found = issues(html)

    // Assert
    expect(found).toEqual(['bad-lens-size:warning', 'bad-lens-shape:warning', 'multiple-lens-layers:warning', 'nested-lens:warning',
      'lens-target-missing:warning', 'lens-target-missing:warning'])
  })

  it('warns about unknown frames, tilts beyond 30 degrees and unknown focus values', () => {
    // Arrange
    const slide = '<section class="slide" data-id="demo" data-focus="all"><div data-frame="tablet" style="--tilt-x: 45deg; --tilt-y: 3"></div></section>'

    // Act
    const found = lintSlides(slide).map(issue => issue.code)
    const manifest = lintManifest(JSON.stringify({ format: 'slidewright/1', title: 'T', focus: 'all' })).map(issue => issue.code)
    const accepted = parseManifest(JSON.stringify({ format: 'slidewright/1', title: 'T', focus: 'step' })).focus

    // Assert
    expect(found).toEqual(['bad-focus', 'bad-frame', 'bad-tilt', 'bad-tilt'])
    expect(manifest).toEqual(['invalid-focus'])
    expect(accepted).toBe('step')
  })

  it('warns when a laptop frame is taller than wide or a phone frame wider than tall', () => {
    // Arrange
    const slide = '<section class="slide" data-id="demo">' +
      '<img data-frame="laptop" style="width: 768px; height: 880px" src="a.png" alt="A">' +
      '<img data-frame="phone" style="width:600px;height:400px" src="a.png" alt="B">' +
      '<img data-frame="laptop" style="width: 960px; height: 645px" src="a.png" alt="C">' +
      '<img data-frame="phone" style="max-width: 900px; width: 300px; height: 626px" src="a.png" alt="D">' +
      '<img data-frame="browser" style="width: 300px; height: 900px" src="a.png" alt="E"></section>'

    // Act
    const found = lintSlides(slide).filter(issue => issue.code === 'frame-shape').map(issue => issue.message.split(' frame')[0])

    // Assert
    expect(found).toEqual(['This laptop', 'This phone'])
  })
})
