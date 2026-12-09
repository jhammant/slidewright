import { DeckDoc, lintDeck } from '@slidewright/core'
import { expect, it } from 'vitest'
import { formatImportReport, importPptx } from '../src/decks'
import { examplePptx } from './powerpoint-fixture'

// 5,000 EMU per output pixel in this presentation.
const transform = (y = 0, attrs = '') => `<a:xfrm ${attrs}><a:off x="0" y="${y}"/><a:ext cx="600000" cy="400000"/></a:xfrm>`
const para = (words: string, sz = 2400) => `<a:p><a:r><a:rPr sz="${sz}"/><a:t>${words}</a:t></a:r></a:p>`
const shape = (pr: string, body = '', xfrm = transform(), extra = '') =>
  `<p:sp><p:spPr>${xfrm}${pr}</p:spPr>${extra}<p:txBody>${body}</p:txBody></p:sp>`
const slide = (shapes: string, bg = '') => `<p:sld><p:cSld>${bg}<p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`
const xml = (first: string, extra: Record<string, string> = {}) => examplePptx({ 'ppt/slides/slide8.xml': first, ...extra })
const theme = (fmt: string) => `<a:theme><a:themeElements><a:fmtScheme>${fmt}</a:fmtScheme></a:themeElements></a:theme>`
const style = '<p:style><a:effectRef idx="1"/></p:style>'
const shadow = '<a:outerShdw dist="50000" dir="5400000" blurRad="15000"><a:srgbClr val="24683A"><a:alpha val="25000"/></a:srgbClr></a:outerShdw>'
const effect = (s: string) => '<a:effectLst>' + s + '</a:effectLst>'
const relationships = (...refs: string[]) => '<Relationships>' + refs.join('') + '</Relationships>'
const ref = (id: string, type: string, path: string, external = false) => `<Relationship Id="${id}" Target="${path}" Type="relationships/${type}" ${external ? 'TargetMode="External"' : ''}/>`
const slideRels = 'ppt/slides/_rels/slide8.xml.rels'

async function imported(bytes: Uint8Array, fileName?: string) {
  const deck = importPptx(bytes, { fileName })
  const texts = new Map(Object.entries({ 'deck.json': JSON.stringify(deck.manifest), 'slides.html': deck.slidesHtml, 'deck.css': deck.deckCss }))
  const paths = new Set([...texts.keys(), ...deck.assets.map(a => 'assets/' + a.name)])
  expect(await lintDeck({ exists: async path => paths.has(path), read: async path => texts.get(path)!,
    readBytes: async () => new Uint8Array(), list: async () => [...paths], write: async () => {} })).toEqual([])
  return deck
}

it('keeps shapes and backgrounds with empty effect lists, including a shape overriding a themed effect', async () => {
  const empty = '<a:effectLst/>'
  const first = slide(shape(empty, para('Keep this title'), transform(), style), '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="998877"/></a:solidFill>' + empty + '</p:bgPr></p:bg>')
  const input = xml(first, { 'ppt/theme/theme.xml': theme('<a:effectStyleLst><a:effectStyle>' + effect('<a:glow/>') + '</a:effectStyle></a:effectStyleLst>') })

  const deck = await imported(input)

  expect(deck.slidesHtml).toContain('Keep this title')
  expect(deck.slidesHtml).toContain('background-color:#998877')
  expect(deck.slidesHtml).not.toMatch(/class="shape unsupported"|box-shadow/)
  expect(deck.report).toEqual([])
})

it('renders an outer shadow and groups dropped effects without losing shape text', async () => {
  const ignored = '<a:innerShdw/><a:glow/><a:softEdge/><a:reflection/>'
  const input = xml(slide(shape(effect(shadow + ignored), para('Inside shadow')) + shape('', '<a:p><a:r><a:rPr>' + effect(ignored) + '</a:rPr><a:t>Also visible</a:t></a:r></a:p>')))

  const deck = await imported(input)

  expect(deck.slidesHtml).toContain('box-shadow:0px 10px 3px rgba(36, 104, 58, 0.25)')
  expect(deck.slidesHtml).toContain('Also visible')
  expect(deck.slidesHtml).toContain('>Inside shadow<')
  expect(deck.report).toEqual([{ slide: 1, message: 'A visual effect was left out.' }])
})

it('renders linear and path gradients on shapes and backgrounds without a warning', async () => {
  const stops = '<a:gsLst><a:gs pos="0"><a:srgbClr val="FEDCBA"/></a:gs><a:gs pos="80000"><a:prstClr val="navy"/></a:gs></a:gsLst>'
  const first = slide(shape('<a:gradFill>' + stops + '<a:lin ang="5400000"/></a:gradFill>', para('Shaded coast')),
    '<p:bg><p:bgPr><a:gradFill>' + stops + '<a:path path="circle"/></a:gradFill></p:bgPr></p:bg>')

  const deck = await imported(xml(first))

  expect(deck.slidesHtml).toContain('linear-gradient(180deg, #FEDCBA 0%, #000080 80%)')
  expect(deck.slidesHtml).toContain('radial-gradient(ellipse, #FEDCBA 0%, #000080 80%)')
  expect(deck.report).toEqual([])
})

it('applies ordered colour modifiers to RGB, theme, system and preset colours', async () => {
  const colors = ['<a:srgbClr val="FF0000"><a:lumMod val="50000"/><a:alpha val="40000"/></a:srgbClr>',
    '<a:schemeClr val="accent1"><a:lumOff val="100000"/></a:schemeClr>',
    '<a:sysClr val="windowText" lastClr="FFFFFF"><a:shade val="50000"/></a:sysClr>',
    '<a:prstClr val="black"><a:tint val="50000"/></a:prstClr>']
  const input = xml(slide(colors.map(c => shape('<a:solidFill>' + c + '</a:solidFill>')).join('')))

  const deck = await imported(input)

  for (const color of ['rgba(128, 0, 0, 0.4)', '#FFFFFF', '#BCBCBC']) expect(deck.slidesHtml).toContain('background-color:' + color)
  expect(deck.slidesHtml.match(/background-color:#BCBCBC/g)).toHaveLength(2)
})

it('draws adjusted and default round rectangles, ellipses, and flipped diagonal connectors with real strokes', async () => {
  const stroke = '<a:ln w="12500"><a:solidFill><a:prstClr val="blue"><a:alpha val="20000"/></a:prstClr></a:solidFill><a:prstDash val="dash"/></a:ln>'
  const first = slide(shape('<a:prstGeom prst="roundRect"/>') +
    shape('<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 25000"/></a:avLst></a:prstGeom><a:noFill/>' + stroke) +
    shape('<a:prstGeom prst="ellipse"/><a:ln><a:noFill/></a:ln>') +
    '<p:cxnSp><p:spPr>' + transform(0, 'flipV="1"') + '<a:prstGeom prst="straightConnector1"/>' + stroke + '</p:spPr></p:cxnSp>')

  const deck = await imported(xml(first))

  for (const s of ['border-radius:13.334px','border-radius:20px','border-radius:50%', 'background-color:transparent','border:none',
    'border:2.5px dashed rgba(0, 0, 255, 0.2)','scale(1,-1)','width:144.222px;height:0;border-top:2.5px dashed','rotate(33.69']) expect(deck.slidesHtml).toContain(s)
  expect(deck.report).toEqual([])
})

it('maps body insets, vertical alignment, no-wrap, run formatting, spacing and autofit to editable HTML', async () => {
  const body = '<a:bodyPr lIns="5000" tIns="10000" rIns="15000" bIns="20000" anchor="ctr" wrap="none" vert="vert"><a:normAutofit fontScale="80000" lnSpcReduction="10000"/></a:bodyPr>'
  const pPr = '<a:pPr marL="50000" indent="-25000"><a:lnSpc><a:spcPct val="150000"/></a:lnSpc><a:spcBef><a:spcPts val="200"/></a:spcBef><a:spcAft><a:spcPct val="50000"/></a:spcAft></a:pPr>'
  const rPr = '<a:rPr sz="2500" spc="100" cap="all" strike="sngStrike" baseline="30000"><a:latin typeface="+mn-lt"/><a:ea typeface="Inlet East"/><a:hlinkClick r:id="web"/></a:rPr>'
  const bodyXml = body + '<a:p>' + pPr + '<a:r>' + rPr + '<a:t>Harbour map</a:t></a:r><a:br/><a:r><a:rPr cap="small" baseline="-20000"/><a:t>Here</a:t></a:r></a:p>' +
    '<a:p><a:pPr><a:lnSpc><a:spcPts val="1000"/></a:lnSpc></a:pPr><a:r><a:t>Tide</a:t></a:r></a:p>'
  const input = xml(slide(shape('', bodyXml) + shape('', '<a:bodyPr anchor="b"/>' + para('Bottom'))),
    { [slideRels]: relationships(ref('web','hyperlink','https://example.invalid/map',true), ref('l','slideLayout','../slideLayouts/layout.xml')) })

  const deck = await imported(input)

  for (const s of ['padding:2px 3px 4px 1px','justify-content:center','white-space:pre','padding:9.144px 18.288px 9.144px 18.288px',
    'justify-content:flex-end','font-size:50.8px','line-height:1.35','line-height:22.86px','margin-top:5.08px','margin-bottom:25.4px','margin-left:10px',
    'text-indent:-5px','letter-spacing:2.54px','text-transform:uppercase','font-variant:small-caps','text-decoration:line-through',
    'vertical-align:30%','vertical-align:-20%','Inlet Sans','Inlet East','sans-serif','href="https://example.invalid/map"','</a><br>']) expect(deck.slidesHtml).toContain(s)
  expect(deck.report).toEqual([{ slide: 1, message: 'Vertical text was left horizontal.' }])
})

it('names slides and marks headings using effective font size and position, excluding slide numbers and eyebrows', async () => {
  const title = 'Survey of the harbour ' + 'and the inlet '.repeat(6)
  const boxes = shape('', para('7', 9200)) + shape('', para('SURVEY', 8200)) + shape('', para('Normal body text', 1800)) +
    shape('', para('Lower headline', 4400), transform(90000)) + shape('', para(title, 4400) + para('Second paragraph'), transform(10000))

  const deck = await imported(xml(slide(boxes)), 'untitled.pptx')

  const expected = title.trim().slice(0, 80).trimEnd()
  expect(deck.manifest.title).toBe(expected)
  expect(DeckDoc.parse(deck.slidesHtml).slides().map(s => s.title)).toEqual([expected, 'Low water'])
  expect(deck.slidesHtml).toMatch(/<h1[^>]*><span[^>]*>Survey of the harbour/)
  expect(deck.slidesHtml).toMatch(/<h2[^>]*>(?:<span[^>]*>)?Low water/)
  expect(deck.slidesHtml.match(/<h[12]\b/g)).toHaveLength(2)
})

it('takes a core title before slide text and uses the source filename for a picture-only cover', async () => {
  const core = { 'docProps/core.xml': '<cp:coreProperties><dc:title>Filed survey</dc:title></cp:coreProperties>' }
  const numeric = xml(slide(shape('', para('Slide 10'))))

  const fromCore = await imported(xml(slide(shape('', para('A headline'))), core), 'field.pptx')
  const fromName = await imported(numeric, 'Field survey.PPTX')

  expect(fromCore.manifest.title).toBe('Filed survey')
  expect(fromName.manifest.title).toBe('Field survey')
  expect(DeckDoc.parse(fromName.slidesHtml).slides()[0]!.title).toBe('Slide 1')
})

const picture = (blip: string, crop = '', pr = '') => '<p:pic><p:blipFill>' + blip + crop + '</p:blipFill><p:spPr>' + transform() + pr + '</p:spPr></p:pic>'
it('prefers the sanitised SVG and copies neither its PNG preview nor unrelated media', async () => {
  const vector = '<svg xmlns="http://www.w3.org/2000/svg" onload="bad()"><style>.ink{fill:#24683A}</style><defs><path id="shore" d="M0 0L1 1"/></defs>' +
    '<script>bad()</script><foreignObject><iframe/></foreignObject><use href="#shore" class="ink" onclick="bad()"/>' +
    '<image href="https://example.invalid/img"/><rect fill="url(https://example.invalid/paint)" style="stroke:red;fill:url(other.svg)"/></svg>'
  const blip = '<a:blip r:embed="png"><a:extLst><a:ext><asvg:svgBlip r:embed="vector"/></a:ext></a:extLst></a:blip>'
  const input = xml(slide(picture(blip) + picture(blip)), { [slideRels]: relationships(ref('vector','image','../media/mark.svg'),
    ref('png','image','../media/inlet.png'), ref('unused','image','../media/unused.svg')), 'ppt/media/mark.svg': vector, 'ppt/media/unused.svg': '<svg/>' })

  const deck = await imported(input)

  expect(deck.assets.map(a => a.name)).toEqual(['image-1.svg'])
  const asset = deck.assets[0]!
  const svg = 'bytes' in asset && new TextDecoder().decode(asset.bytes)
  expect(svg).toContain('href="#shore"')
  expect(svg).toContain('.ink{fill:#24683A}')
  expect(svg).not.toMatch(/bad\(|<script|onload|onclick|foreignObject|example.invalid|other.svg/)
  expect(deck.slidesHtml.match(/assets\/image-1.svg/g)).toHaveLength(2)
})

it('clips a cropped picture inside its rounded frame and preserves the outline', async () => {
  const cropped = picture('<a:blip r:embed="img"/>','<a:srcRect l="25000" t="10000" r="25000" b="10000"/>',
    '<a:prstGeom prst="roundRect"/><a:ln w="10000"><a:solidFill><a:prstClr val="red"/></a:solidFill><a:prstDash val="sysDot"/></a:ln>')

  const deck = await imported(xml(slide(cropped)))

  for (const s of ['overflow:hidden','border-radius:13.334px','border:2px dotted #FF0000','left:-50%;top:-12.5%;width:200%;height:125%','src="assets/image-1.png"']) expect(deck.slidesHtml).toContain(s)
})

it('shows one report entry per kind with sorted unique source slide numbers', async () => {
  const frames = '<p:graphicFrame><a:graphic><c:chart/></a:graphic></p:graphicFrame>'.repeat(4)
  const input = xml(slide(frames), { 'ppt/slides/slide1.xml': slide(frames + shape(effect('<a:reflection/>'))) })

  const deck = await imported(input)

  expect(formatImportReport(deck.report)).toEqual(['Slides 1, 2: Chart shown as a placeholder.', 'Slide 2: A visual effect was left out.'])
  expect(deck.slidesHtml.match(/class="shape unsupported"/g)).toHaveLength(8)
})

it('recovers the PNG preview when a referenced vector part is damaged', async () => {
  const blip = '<a:blip r:embed="png"><a:extLst><a:ext><asvg:svgBlip r:embed="vector"/></a:ext></a:extLst></a:blip>'
  const input = xml(slide(picture(blip)), { [slideRels]: relationships(ref('vector','image','../media/mark.svg'),
    ref('png','image','../media/inlet.png')), 'ppt/media/mark.svg': '<svg><path>' })

  const deck = await imported(input)

  expect(deck.assets.map(a => a.name)).toEqual(['image-1.png'])
  expect(deck.slidesHtml).toContain('src="assets/image-1.png"')
  expect(deck.report).toEqual([{ slide: 1, message: 'A damaged SVG was replaced by its picture preview.' }])
})

it('only paints outlines with an explicit fill or a positive line reference', async () => {
  const ref = (idx: number) => '<p:style><a:lnRef idx="' + idx + '"><a:srgbClr val="426889"/></a:lnRef></p:style>'
  const explicit = '<a:ln w="20000"><a:solidFill><a:prstClr val="red"/></a:solidFill></a:ln>'
  const style = '<a:lnStyleLst><a:ln w="15000"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="dash"/></a:ln></a:lnStyleLst>'
  const boxes = [shape('<a:ln/>'), shape('<a:ln></a:ln>'), shape('<a:ln w="5000"/>'), shape('', '', transform(), ref(0)),
    shape('<a:ln><a:noFill/></a:ln>', '', transform(), ref(1)), shape('<a:ln/>', '', transform(), ref(1)),
    shape('<a:ln w="10000"/>', '', transform(), ref(1)), shape(explicit)]
  const connector = '<p:cxnSp><p:spPr>' + transform() + '<a:ln/></p:spPr></p:cxnSp>'

  const deck = await imported(xml(slide(boxes.join('') + connector), { 'ppt/theme/theme.xml': theme(style) }))

  const elements = DeckDoc.parse(deck.slidesHtml).elements('slide-1')
  expect(elements.map(el => el.style.border)).toEqual([undefined, undefined, undefined, undefined, 'none',
    '3px dashed #426889', '2px dashed #426889', '4px solid #FF0000', undefined])
  expect(elements.at(-1)?.children[0]?.style['border-top']).toBeUndefined()
})

it('resolves placeholder outlines from the layout and master, including gradient paint', async () => {
  const ph = (idx: number, type: string) => `<p:nvSpPr><p:nvPr><p:ph idx="${idx}" type="${type}"/></p:nvPr></p:nvSpPr>`
  const title = ph(1, 'title'), body = ph(2, 'body')
  const line = '<a:ln w="10000"><a:gradFill><a:gsLst><a:gs pos="0"><a:prstClr val="red"/></a:gs>' +
    '<a:gs pos="100000"><a:prstClr val="blue"/></a:gs></a:gsLst></a:gradFill></a:ln>'
  const titleOutline = '<a:ln w="20000"><a:solidFill><a:prstClr val="blue"/></a:solidFill></a:ln>'
  const first = slide(shape('', para('The headland'), '', title) + shape('', para('Sand paths'), '', body))
  const parts = { 'ppt/slideLayouts/layout.xml': slide(shape(titleOutline, '', transform(), title) + shape('', '', transform(), body)),
    'ppt/slideMasters/master.xml': slide(shape(line, '', transform(), body)) }

  const deck = await imported(xml(first, parts))

  const [heading, text] = DeckDoc.parse(deck.slidesHtml).elements('slide-1')
  expect(heading?.style.border).toBe('4px solid #0000FF')
  expect(text?.style.border).toBe('2px solid transparent')
  expect(text?.style['border-image']).toContain('linear-gradient(90deg, #FF0000 0%, #0000FF 100%)')
})

it.each([
  ['Harbour ExtraBold', '', 800, false],
  ['Harbour-Light', '', 300, false],
  ['HarbourExtraLight', '', 200, false],
  ['Harbour Semi-Bold Italic', '', 600, true],
  ['Harbour Medium', 'b="1"', 700, false],
  ['Harbour-UltraBoldItalic', 'b="1"', 800, true]
])('resolves the family, weight and slant of %s', async (face, flags, weight, italic) => {
  const run = `<a:p><a:r><a:rPr ${flags}><a:latin typeface="${face}"/></a:rPr><a:t>Beach walk</a:t></a:r></a:p>`

  const deck = await imported(xml(slide(shape('', run))))

  const style = DeckDoc.parse(deck.slidesHtml).elements('slide-1')[0]?.children[0]?.children[0]?.style
  expect(style?.['font-family']).toBe(`"Harbour", "${face}", sans-serif`)
  expect(style?.['font-weight']).toBe(String(weight))
  expect(style?.['font-style']).toBe(italic ? 'italic' : undefined)
})

it('joins short title paragraphs and manual breaks while preserving their editable layout', async () => {
  const paragraphs = para('Walking the') + para('outer harbour')
  const manual = '<a:p><a:r><a:t>Return</a:t></a:r><a:br/><a:r><a:t>by the inlet</a:t></a:r></a:p>'
  const parts = { 'ppt/slides/slide1.xml': slide(shape('', manual + para('at sunset') + para('on foot'))) }

  const deck = await imported(xml(slide(shape('', paragraphs)), parts))

  expect(deck.manifest.title).toBe('Walking the outer harbour')
  expect(DeckDoc.parse(deck.slidesHtml).slides().map(s => s.title)).toEqual(['Walking the outer harbour', 'Return by the inlet at sunset on foot'])
  expect(deck.slidesHtml).toContain('</h1><p')
  expect(deck.slidesHtml).toContain('</span><br><span')
})
