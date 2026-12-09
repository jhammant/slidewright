import { strToU8, zipSync } from 'fflate'
import { escape } from './deck'

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkg = 'http://schemas.openxmlformats.org/package/2006'
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const namespaces = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="${drawing}" xmlns:r="${office}"`
const mainType = 'application/vnd.openxmlformats-officedocument.presentationml.'
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const colorMap = '<p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" tx1="dk1" tx2="dk2" hlink="hlink" folHlink="folHlink"/>'
const inheritColors = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>'
const group = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
const common = (shapes = '') => '<p:cSld><p:spTree>' + group + shapes + '</p:spTree></p:cSld>'
function transform(x: number, y: number, cx: number, cy: number) {
  return `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`
}
function picture(cx: number, cy: number) {
  return '<p:pic><p:nvPicPr><p:cNvPr id="2" name="Slide picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>' +
    '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>' +
    transform(0, 0, cx, cy) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
}
function notesShape(type: 'body' | 'sldImg', position: string, notes = '') {
  const body = type === 'body'
  const text = notes.split(/\r\n?|\n/).map(line => '<a:p><a:r><a:t>' + escape(line) + '</a:t></a:r></a:p>').join('')
  return `<p:sp><p:nvSpPr><p:cNvPr id="${body ? 3 : 2}" name="${body ? 'Speaker notes' : 'Slide image'}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}" idx="${body ? 1 : 0}"/></p:nvPr></p:nvSpPr><p:spPr>${position}</p:spPr>` +
    (body ? '<p:txBody><a:bodyPr/><a:lstStyle/>' + text + '</p:txBody>' : '') + '</p:sp>'
}

function theme() {
  const palette = { dk1: '000000', lt1: 'FFFFFF', dk2: '333333', lt2: 'EEEEEE', accent1: '325A75',
    accent2: 'A05238', accent3: '526B49', accent4: '775982', accent5: '946629', accent6: '417977', hlink: '2453A0', folHlink: '763974' }
  const colors = Object.entries(palette).map(([name, rgb]) => `<a:${name}><a:srgbClr val="${rgb}"/></a:${name}>`).join('')
  const font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>'
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
  const line = '<a:ln w="12700">' + fill + '<a:prstDash val="solid"/></a:ln>'
  return `<a:theme xmlns:a="${drawing}" name="Slidewright"><a:themeElements><a:clrScheme name="Default">${colors}</a:clrScheme>` +
    `<a:fontScheme name="Default"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="Default"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line.repeat(3)}</a:lnStyleLst>` +
    '<a:effectStyleLst>' + '<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3) + '</a:effectStyleLst>' +
    `<a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`
}

export function exportPptx(input: { title: string; size: { width: number; height: number }; slides: { png: Uint8Array; notes: string }[] }) {
  const { title, size, slides } = input
  if (!slides.length || ![size.width, size.height].every(v => Number.isFinite(v) && v > 0)) throw new Error('Choose slides and a valid slide size.')
  // PowerPoint accepts page edges from 1 to 56 inches. Preserve the design ratio.
  const ratio = size.width / size.height
  const cy = Math.round(Math.max(914400, Math.min(6858000, 51206400 / ratio), 914400 / ratio))
  const cx = Math.round(cy * ratio)
  if (Math.min(cx, cy) < 914400 || Math.max(cx, cy) > 51206400) throw new Error('This aspect ratio exceeds the PowerPoint page limits.')
  // Reserve the first local ZIP header for the content-types manifest. Its
  // overrides are filled in after all parts have been written.
  const files: Record<string, Uint8Array> = { '[Content_Types].xml': new Uint8Array() }
  const overrides: string[] = []
  function xml(path: string, content: string, type?: string) {
    files[path] = strToU8(declaration + content)
    if (type) overrides.push(`<Override PartName="/${path}" ContentType="${type}"/>`)
  }
  function rels(path: string, entries: [string, string][]) {
    xml(path, `<Relationships xmlns="${pkg}/relationships">` + entries.map(([type, target], i) =>
      `<Relationship Id="rId${i + 1}" Type="${type.startsWith('http:') ? type : office + '/' + type}" Target="${target}"/>`
    ).join('') + '</Relationships>')
  }
  rels('_rels/.rels', [['officeDocument','ppt/presentation.xml'], [pkg + '/relationships/metadata/core-properties','docProps/core.xml'],
    ['extended-properties','docProps/app.xml']])
  xml('docProps/core.xml', '<cp:coreProperties xmlns:cp="' + pkg + '/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' +
    escape(title) + '</dc:title></cp:coreProperties>', 'application/vnd.openxmlformats-package.core-properties+xml')
  xml('docProps/app.xml', '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Slidewright</Application><Slides>' +
    slides.length + '</Slides></Properties>', 'application/vnd.openxmlformats-officedocument.extended-properties+xml')
  xml('ppt/theme/theme1.xml', theme(), 'application/vnd.openxmlformats-officedocument.theme+xml')
  xml('ppt/slideMasters/slideMaster1.xml', `<p:sldMaster ${namespaces}>` + common() + colorMap +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>', mainType + 'slideMaster+xml')
  rels('ppt/slideMasters/_rels/slideMaster1.xml.rels', [['slideLayout','../slideLayouts/slideLayout1.xml'], ['theme','../theme/theme1.xml']])
  xml('ppt/slideLayouts/slideLayout1.xml', `<p:sldLayout ${namespaces} type="blank" preserve="1">` + common() + inheritColors + '</p:sldLayout>', mainType + 'slideLayout+xml')
  rels('ppt/slideLayouts/_rels/slideLayout1.xml.rels', [['slideMaster','../slideMasters/slideMaster1.xml']])
  xml('ppt/notesMasters/notesMaster1.xml', `<p:notesMaster ${namespaces}>` + common(notesShape('sldImg', transform(457200,457200,5943600,3343275)) +
    notesShape('body', transform(457200,4100000,5943600,4500000))) + colorMap + '<p:notesStyle/></p:notesMaster>', mainType + 'notesMaster+xml')
  rels('ppt/notesMasters/_rels/notesMaster1.xml.rels', [['theme','../theme/theme1.xml']])
  const presentationRels: [string, string][] = [['slideMaster','slideMasters/slideMaster1.xml'], ['notesMaster','notesMasters/notesMaster1.xml']]
  const ids: string[] = []
  for (const [i, slide] of slides.entries()) {
    const n = i + 1
    presentationRels.push(['slide', `slides/slide${n}.xml`])
    ids.push(`<p:sldId id="${256 + i}" r:id="rId${presentationRels.length}"/>`)
    files[`ppt/media/image${n}.png`] = slide.png
    xml(`ppt/slides/slide${n}.xml`, `<p:sld ${namespaces}>` + common(picture(cx, cy)) + inheritColors + '</p:sld>', mainType + 'slide+xml')
    rels(`ppt/slides/_rels/slide${n}.xml.rels`, [['slideLayout','../slideLayouts/slideLayout1.xml'], ['image',`../media/image${n}.png`], ['notesSlide',`../notesSlides/notesSlide${n}.xml`]])
    xml(`ppt/notesSlides/notesSlide${n}.xml`, `<p:notes ${namespaces}>` + common(notesShape('sldImg','') + notesShape('body','',slide.notes)) + inheritColors + '</p:notes>', mainType + 'notesSlide+xml')
    rels(`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, [['notesMaster','../notesMasters/notesMaster1.xml'], ['slide',`../slides/slide${n}.xml`]])
  }
  xml('ppt/presentation.xml', `<p:presentation ${namespaces}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    '<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst><p:sldIdLst>' + ids.join('') +
    `</p:sldIdLst><p:sldSz cx="${cx}" cy="${cy}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`, mainType + 'presentation.main+xml')
  rels('ppt/_rels/presentation.xml.rels', presentationRels)
  xml('[Content_Types].xml', `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` + overrides.join('') + '</Types>')
  return zipSync(files, { level: 1 })
}
