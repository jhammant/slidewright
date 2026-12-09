import { posix } from 'node:path'
import { strFromU8, strToU8, Unzip, unzipSync, zipSync } from 'fflate'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { DeckDoc, lintDeck } from '@slidewright/core'
import { describe, expect, it } from 'vitest'
import { importMarkdown, importPdf, importPptx, exportPptx, type ImportedDeck, type PdfPage, type PdfTextItem } from '../src/decks'
import { examplePptx, pixel } from './powerpoint-fixture'

async function lint(deck: ImportedDeck) {
  const texts: Record<string, string> = { 'slides.html': deck.slidesHtml, 'deck.json': JSON.stringify(deck.manifest), 'deck.css': deck.deckCss }
  const paths = new Set([...Object.keys(texts), ...deck.assets.map(a => 'assets/' + a.name)])
  return lintDeck({ exists: async p => paths.has(p), read: async p => texts[p]!, readBytes: async () => pixel(),
    list: async () => [...paths], write: async () => { throw new Error('Read-only fixture') } })
}

describe('Markdown import', () => {
  it('uses explicit separators, keeps other headings and parses front matter and both notes markers', async () => {
    const input = '---\ntitle: "A walk"\n---\n# Intro\n## Still here\nNote:\nFirst note\n---\n## Route\n???\nSecond note'
    const deck = importMarkdown(input)
    const slides = DeckDoc.parse(deck.slidesHtml).slides()
    expect(deck.manifest.title).toBe('A walk')
    expect(slides.map(s => [s.title, s.notes])).toEqual([['Intro','<p>First note</p>'], ['Route','<p>Second note</p>']])
    expect(slides[0]!.classes).toContain('title')
    expect(deck.slidesHtml).toContain('<h2>Still here</h2>')
    expect(await lint(deck)).toEqual([])
  })
  it('splits on top-level headings and keeps Markdown structure, including delimiter-like code', async () => {
    const input = '# Cover\n~~~text\n---\n## code\n???\n~~~\n## Body\n### Detail\n\n> quoted\n\n- *near* [shore](https://example.invalid)\n\n| Path |\n| --- |\n| West |'
    const deck = importMarkdown(input)
    expect(DeckDoc.parse(deck.slidesHtml).slides().map(s => s.title)).toEqual(['Cover','Body'])
    for (const tag of ['blockquote','ul','li','em','table','pre','code']) expect(deck.slidesHtml).toContain('<' + tag)
    expect(deck.slidesHtml).toContain('---\n## code\n???')
    expect(deck.slidesHtml).toContain('href="https://example.invalid"')
    expect(await lint(deck)).toEqual([])
  })
  it('styles the tables, quotes, code and pictures an outline uses', async () => {
    // Arrange
    const outline = '# Tides\n\n| Time | Height |\n|---|---|\n| 05:12 | 0.8 m |\n\n> A quote\n\n![Map](map.svg)\n'

    // Act
    const deck = importMarkdown(outline)

    // Assert: a picture has a definite height, because a slide shrink-wraps its items.
    expect(deck.deckCss).toMatch(/\.deck \.slide p > img \{[^}]*height: \d+px/)
    for (const selector of ['table', 'th, .deck .slide td', 'blockquote', 'pre']) expect(deck.deckCss).toContain('.deck .slide ' + selector)
    expect((await lint(deck)).filter(issue => issue.severity === 'error')).toEqual([])
  })

  it('confines image references and emits safe HTML for bodies and notes', async () => {
    const input = '# Cover\n![Map](art/map.png) ![remote](https://example.invalid/a.png)\n\n' +
      '<script>bad()</script>\n\n<b onclick="bad()">safe</b> [bad](javascript:bad)\n\n' +
      'Note:\n<iframe src="https://example.invalid"></iframe>\n\n<object data="x"></object>\n\n<img src=x onerror=bad()>'
    const deck = importMarkdown(input, { title: 'Override' })
    expect(deck.manifest.title).toBe('Override')
    expect(deck.assets).toEqual([{ source: 'art/map.png', name: 'image-1.png' }])
    expect(deck.slidesHtml).toContain('<b>safe</b>')
    expect(deck.slidesHtml).not.toMatch(/<script|<iframe|onclick|<object|onerror|javascript:|example.invalid/)
    expect(deck.report).toContainEqual({ slide: 1, message: expect.stringContaining('https://example.invalid/a.png') })
    expect(await lint(deck)).toEqual([])
  })
})

describe('PowerPoint import', () => {
  it('follows presentation order, resolves layout, master, theme and grouped coordinates, and preserves editable content', async () => {
    const bytes = examplePptx()
    const deck = importPptx(bytes)
    const slides = DeckDoc.parse(deck.slidesHtml).slides()
    expect(deck.manifest.size).toEqual({ width: 1920, height: 1440 })
    expect(slides.map(s => [s.title, s.hidden])).toEqual([['Harbour walk',false], ['Low water',true]])
    expect(slides[0]!.notes).toBe('<p>Look west.</p><p>Take questions.</p>')
    expect(deck.report).toEqual([{ slide: 1, message: 'Chart shown as a placeholder.' }])
    for (const s of ['left:20px;top:40px;width:600px;height:180px','left:140px','scale(2,2) translate(-0.24px,-0.4px)',
      'Inside group','<table>','West inlet','background-color:#FFEECC','font-weight:bold','font-style:italic','text-decoration:underline',
      'font-size:60.96px','color:#24683A','Inlet Sans','text-align:center','display:list-item','margin-left:2.5em','>Chart</div>']) expect(deck.slidesHtml).toContain(s)
    expect(deck.assets).toEqual([{ name: 'image-1.png', bytes: new Uint8Array(pixel()) }])
    expect(await lint(deck)).toEqual([])
  })
  it('reports a damaged slide and imports the rest', async () => {
    const bytes = examplePptx({ 'ppt/slides/slide8.xml': '<p:sld><p:sp></p:sld>' })
    const deck = importPptx(bytes)
    expect(DeckDoc.parse(deck.slidesHtml).slides().map(s => s.title)).toEqual(['Low water'])
    expect(deck.report).toContainEqual({ slide: 1, message: expect.stringContaining('damaged') })
    expect(await lint(deck)).toEqual([])
  })
  it('rejects non-presentations, unsafe paths and oversized directories before extraction', () => {
    const traversal = zipSync({ '../outside.png': strToU8('pixel') })
    const tooMany = zipSync(Object.fromEntries(Array.from({ length: 4097 }, (_, i) => [String(i), new Uint8Array()])))
    // Stored entry with a declared 129 MiB length. No large allocation in the fixture.
    const oversized = Buffer.from(zipSync({ 'large.xml': strToU8('x') }, { level: 0 }))
    oversized.writeUInt32LE(129 * 1024 * 1024, oversized.indexOf(Buffer.from([80,75,1,2])) + 24)
    for (const bytes of [strToU8('not zipped'), zipSync({ 'ordinary.xml': strToU8('<root/>') })]) {
      expect(() => importPptx(bytes)).toThrow('not a PowerPoint package')
    }
    expect(() => importPptx(traversal)).toThrow(/unsafe/i)
    expect(() => importPptx(tooMany)).toThrow(/limit/)
    expect(() => importPptx(oversized)).toThrow(/limit/)
  })
})

it('exports full-slide PNGs and notes with complete package relationships and content types', async () => {
  const slides = ['A & B\nNext line', 'On arrival'].map(notes => ({ notes, png: pixel() }))
  const bytes = exportPptx({ title: 'A <walk>', size: { width: 1600, height: 1000 }, slides })
  const parts = unzipSync(bytes)
  const deck = importPptx(bytes)
  expect(deck.report).toEqual([])
  expect(deck.manifest.title).toBe('A <walk>')
  expect(deck.manifest.size).toEqual({ width: 1920, height: 1200 })
  expect(DeckDoc.parse(deck.slidesHtml).slides().map(s => s.notes)).toEqual(['<p>A &amp; B</p><p>Next line</p>', '<p>On arrival</p>'])
  expect(deck.slidesHtml.match(/width:1920px;height:1200px/g)).toHaveLength(2)
  const types = strFromU8(parts['[Content_Types].xml']!)
  const reader = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' })
  const declarations = reader.parse(types).Types
  const overrides = Object.fromEntries(declarations.Override.map((t: { PartName: string; ContentType: string }) => [t.PartName.slice(1), t.ContentType]))
  const main = 'application/vnd.openxmlformats-officedocument.presentationml.'
  const contentTypes: Record<string, string> = {
    'ppt/presentation.xml': main + 'presentation.main+xml',
    'ppt/slideMasters/slideMaster1.xml': main + 'slideMaster+xml',
    'ppt/slideLayouts/slideLayout1.xml': main + 'slideLayout+xml',
    'ppt/notesMasters/notesMaster1.xml': main + 'notesMaster+xml',
    'ppt/theme/theme1.xml': 'application/vnd.openxmlformats-officedocument.theme+xml',
    'docProps/core.xml': 'application/vnd.openxmlformats-package.core-properties+xml',
    'docProps/app.xml': 'application/vnd.openxmlformats-officedocument.extended-properties+xml'
  }
  const links: Record<string, string[]> = {
    '_rels/.rels': ['officeDocument','core-properties','extended-properties'],
    'ppt/_rels/presentation.xml.rels': ['slideMaster','notesMaster','slide','slide'],
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': ['slideLayout','theme'],
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': ['slideMaster'],
    'ppt/notesMasters/_rels/notesMaster1.xml.rels': ['theme']
  }
  for (const n of [1, 2]) {
    contentTypes[`ppt/slides/slide${n}.xml`] = main + 'slide+xml'
    contentTypes[`ppt/notesSlides/notesSlide${n}.xml`] = main + 'notesSlide+xml'
    links[`ppt/slides/_rels/slide${n}.xml.rels`] = ['slideLayout', 'image', 'notesSlide']
    links[`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`] = ['notesMaster','slide']
  }
  expect(overrides).toEqual(contentTypes)
  expect(declarations.Default).toContainEqual({ Extension: 'png', ContentType: 'image/png' })
  for (const path of Object.keys(contentTypes)) expect(parts[path], path).toBeDefined()
  for (const [path, required] of Object.entries(links)) {
    const relationships = [reader.parse(strFromU8(parts[path]!)).Relationships.Relationship].flat()
    expect(relationships.map(r => r.Type.split('/').at(-1)).sort()).toEqual(required.sort())
    for (const { Target } of relationships) {
      expect(parts[posix.join(posix.dirname(path), '..', Target)], path + ' → ' + Target).toBeDefined()
    }
  }
  for (const [path, contents] of Object.entries(parts)) {
    if (!path.endsWith('.png')) expect(XMLValidator.validate(strFromU8(contents)), path).toBe(true)
  }
  expect(await lint(deck)).toEqual([])
})

it('recognizes setext headings, cross-slide reference links and local HTML pictures', async () => {
  const input = 'Opening\n=======\n\nSee [field notes][notes].\n\nLanding\n======\n\n' +
    '<div><img src="art/map.png" alt="Map" onload="bad()"><em>Here</em></div>\n\n[notes]: handout.pdf#page=2'
  const deck = importMarkdown(input)
  expect(DeckDoc.parse(deck.slidesHtml).slides().map(s => s.title)).toEqual(['Opening','Landing'])
  expect(deck.slidesHtml).toContain('href="assets/file-1.pdf#page=2"')
  expect(deck.slidesHtml).toContain('src="assets/image-2.png" alt="Map"')
  expect(deck.slidesHtml).not.toContain('onload')
  expect(deck.report).toEqual([{ slide: 2, message: 'Removed onload attribute from img.' }])
  expect(await lint(deck)).toEqual([])
})

it('makes labelled placeholders for unsupported PowerPoint objects', async () => {
  const elements = ['<a:relIds/>','<a:videoFile/>','<a:audioFile/>','<a:oleObj/>']
  const input = examplePptx({ 'ppt/slides/slide8.xml': '<p:sld><p:cSld><p:spTree>' +
    elements.map(el => '<p:sp><p:spPr><a:xfrm><a:off x="10000" y="20000"/><a:ext cx="50000" cy="60000"/></a:xfrm>' + el + '</p:spPr></p:sp>').join('') +
    '</p:spTree></p:cSld></p:sld>' })
  const deck = importPptx(input)
  expect(deck.report.map(i => [i.slide, i.message.split(' shown')[0]])).toEqual(
    ['SmartArt', 'Video', 'Audio', 'Embedded object'].map(label => [1, label]))
  expect(deck.slidesHtml.match(/class="shape unsupported" style="left:2px;top:4px;width:10px;height:12px"/g)).toHaveLength(4)
  expect(await lint(deck)).toEqual([])
})

it('mixes dividers, headings and notes, keeping the indented code as its own slide', async () => {
  const input = '# Tide tables\n\nIntro line.\n\nNote: Welcome everyone.\n\n## Why tides matter\n\n- One\n\n???\nAsk the room.\n\n' +
    '## Reading the table\n\n| Time | Height |\n|------|--------|\n| 05:12 | 0.8 m |\n\n---\n\n    code slide\n\n## Questions'

  const deck = importMarkdown(input)

  const doc = DeckDoc.parse(deck.slidesHtml)
  expect(doc.slides().map(s => s.title)).toEqual(['Tide tables', 'Why tides matter', 'Reading the table', 'code slide', 'Questions'])
  expect(doc.slides().map(s => s.notes)).toEqual(['<p>Welcome everyone.</p>', '<p>Ask the room.</p>', '', '', ''])
  expect(doc.slideHtml('slide-3')).toContain('<table>')
  expect(doc.slideHtml('slide-4')).toContain('<pre><code>code slide')
  expect(await lint(deck)).toEqual([])
})

it('keeps an adjacent subtitle and starts a slide at the next heading even after notes', async () => {
  const input = '---\ntitle: An outing\n---\n# Opening\n\n## By the inlet\n\nNote: *Pause*.\n\n## Next\n---\n# Final\n### Detail\n## Questions'

  const deck = importMarkdown(input)

  const doc = DeckDoc.parse(deck.slidesHtml)
  expect(doc.slides().map(s => s.title)).toEqual(['Opening', 'Next', 'Final', 'Questions'])
  expect(doc.slideHtml('slide-1')).toContain('<h2>By the inlet</h2>')
  expect(doc.slides()[0]?.notes).toBe('<p><em>Pause</em>.</p>')
  expect(deck.manifest.title).toBe('An outing')
  expect(await lint(deck)).toEqual([])
})

it('keeps safe inline and block HTML around removed content and reports the specific removals', async () => {
  const input = '# Shore\nRead <mark class="key" title="A > B" onclick="bad()">here</mark>.\n\n' +
    '<div><strong>First</strong><script>bad()</script><em>next</em><img src="https://example.invalid/p.png"></div>\n\n' +
    'Note: <abbr title="Low water">LW</abbr> <iframe src="away">hidden</iframe><span style="color:navy">last</span>'

  const deck = importMarkdown(input)

  expect(deck.slidesHtml).toContain('<mark class="key" title="A &gt; B">here</mark>')
  expect(deck.slidesHtml).toContain('<div><strong>First</strong><em>next</em></div>')
  expect(deck.slidesHtml).toContain('<abbr title="Low water">LW</abbr> <span style="color:navy">last</span>')
  expect(deck.slidesHtml).not.toMatch(/onclick|bad\(\)|<script|<iframe|hidden|example.invalid/)
  expect(deck.assets).toEqual([])
  expect(deck.report.map(i => i.message)).toEqual(['Removed onclick attribute from mark.', 'Removed script element.',
    'Skipped image https://example.invalid/p.png', 'Removed iframe element.'])
  expect(await lint(deck)).toEqual([])
})

it('writes the content types and root relationships as the first two physical ZIP entries', () => {
  const deck = { title: 'Coast', size: { width: 1920, height: 1080 }, slides: [{ png: pixel(), notes: 'Pause.' }] }

  const bytes = exportPptx(deck)

  const localEntries: string[] = []
  new Unzip(file => localEntries.push(file.name)).push(bytes, true)
  expect(localEntries.slice(0, 2)).toEqual(['[Content_Types].xml', '_rels/.rels'])
})

it('recognizes a leading divider when the first slide contains inline notes', async () => {
  const input = '---\n# A headland\nNote: Welcome.\n---\n## Shore walk'

  const deck = importMarkdown(input)

  expect(DeckDoc.parse(deck.slidesHtml).slides().map(s => [s.title, s.notes])).toEqual([
    ['A headland', '<p>Welcome.</p>'], ['Shore walk', '']
  ])
  expect(await lint(deck)).toEqual([])
})

describe('PDF import', () => {
  const item = (text: string, x: number, y: number, size = 12, width = 50): PdfTextItem =>
    ({ text, x, y, size, width, height: size, font: 'Helvetica' })
  const page = (items: PdfTextItem[], width = 600, height = 400): PdfPage => ({ items, width, height, png: pixel() })

  it('groups scattered runs on the same baseline and reads down each column', async () => {
    const input = page([item('Right bottom', 350, 240), item('bank', 85, 200.6),
      item('Left bottom', 30, 240), item('Right top', 350, 200), item('Left', 30, 200)])

    const deck = importPdf({ title: 'Two banks', pages: [input] })

    expect(deck.slidesHtml.match(/<p>.*?<\/p>/g)).toEqual(['<p>Left bank</p>', '<p>Left bottom</p>', '<p>Right top</p>', '<p>Right bottom</p>'])
    expect(DeckDoc.parse(deck.slidesHtml).slides()[0]?.title).toBe('Page 1')
    expect(await lint(deck)).toEqual([])
  })

  it('joins letter-spaced text and names a title slide after its title, not its eyebrow', async () => {
    // Arrange: a title slide. The small label at the top is letter-spaced, the title sits mid-page.
    const input = page([item('H A R B O U R  ×  S U R V E Y', 40, 20, 9, 180), item('01', 560, 20, 9, 10),
      item('Salt Reed Inlet', 40, 190, 42, 300), item('A walk at low water', 40, 240, 20, 200)])

    // Act
    const deck = importPdf({ pages: [input] })

    // Assert
    expect(DeckDoc.parse(deck.slidesHtml).slides()[0]?.title).toBe('Salt Reed Inlet')
    expect(deck.slidesHtml).toContain('<p>HARBOUR×SURVEY</p>')
    expect(deck.slidesHtml).not.toContain('H A R B O U R')
    expect(await lint(deck)).toEqual([])
  })

  it('leaves ordinary short words and initials alone', () => {
    // Arrange
    const input = page([item('A walk to B and C', 40, 30, 24, 200), item('I am at a pier', 40, 80, 12, 100)])

    // Act
    const deck = importPdf({ pages: [input] })

    // Assert
    expect(deck.slidesHtml).toContain('<p>A walk to B and C</p>')
    expect(deck.slidesHtml).toContain('<p>I am at a pier</p>')
  })

  it('joins adjacent title lines near the top and limits their length', () => {
    const long = 'Measurements '.repeat(9)
    const input = page([item('Fieldwork', 10, 32, 28), item('Small label', 10, 5, 8),
      item(long, 10, 65, 28), item('Large footer', 10, 380, 55)])

    const deck = importPdf({ pages: [input] })

    expect(DeckDoc.parse(deck.slidesHtml).slides()[0]?.title).toBe(('Fieldwork ' + long).slice(0, 80))
    expect(deck.slidesHtml).toContain(long.trim())
  })

  it('keeps portrait and landscape page assets and centres each one in the first page size', async () => {
    const pages = [page([item('A < B', 20, 40)], 300, 400), page([], 400, 200)]

    const deck = importPdf({ title: 'Walk & map', pages })

    expect(deck.manifest.size).toEqual({ width: 1920, height: 2560 })
    expect(deck.assets).toEqual(pages.map((p, i) => ({ name: 'page-' + (i + 1) + '.png', bytes: p.png })))
    expect(deck.deckCss).toMatch(/width: 100%; height: 100%; object-fit: contain; object-position: center/)
    expect(deck.deckCss).toContain('clip-path: inset(50%)')
    expect(deck.slidesHtml).toContain('alt="Page 2 of Walk &amp; map"')
    expect(deck.slidesHtml).toContain('<p>A &lt; B</p>')
    expect(await lint(deck)).toEqual([])
  })

  it('reports image-only pages together and states where a truncated import stopped', () => {
    const pages = [page([]), page([item('One word', 0, 0)]), page([item('  ', 3, 4)])]

    const deck = importPdf({ pages, totalPages: 5 })

    expect(deck.report.map(issue => issue.message)).toEqual([
      'Pages 1, 3: no text found; the page is a picture only.', 'Imported the first 3 of 5 pages (page limit).'])
    expect(DeckDoc.parse(deck.slidesHtml).slides().map(s => s.id)).toEqual(['page-1', 'page-2', 'page-3'])
  })

  it.each([['  Field notes ', 'Field notes'], ['Untitled', 'river'], [' ', 'river'], [undefined, 'river']])(
    'chooses usable PDF metadata or the file name (%s)', (title, expected) => {
      const input = { pages: [page([])], title, fileName: 'river.PDF' }

      const deck = importPdf(input)

      expect(deck.manifest.title).toBe(expected)
    })

  it('rejects a document with no pages', () => {
    const pages: PdfPage[] = []

    expect(() => importPdf({ pages })).toThrow('The PDF contains no pages.')
  })
})
