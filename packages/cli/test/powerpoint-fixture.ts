import { strToU8, zipSync, zlibSync } from 'fflate'

export function pixel() {
  function chunk(kind: string, data: Uint8Array) {
    const chunk = Buffer.alloc(12 + data.length)
    chunk.writeUInt32BE(data.length)
    chunk.write(kind, 4)
    chunk.set(data, 8)
    let crc = 0xffffffff
    for (const byte of chunk.subarray(4, -4)) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
    }
    chunk.writeUInt32BE(~crc >>> 0, chunk.length - 4)
    return chunk
  }
  const header = Buffer.from([0,0,0,1, 0,0,0,1, 8,2,0,0,0])
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header),
    chunk('IDAT', zlibSync(new Uint8Array([0,100,120,130]))), chunk('IEND', new Uint8Array())])
}

const ns = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const rect = '<a:xfrm><a:off x="100000" y="200000"/><a:ext cx="3000000" cy="900000"/></a:xfrm>'
const run = (s: string) => '<a:p><a:r><a:t>' + s + '</a:t></a:r></a:p>'
const ph = (type: string, idx: number) => `<p:nvSpPr><p:nvPr><p:ph type="${type}" idx="${idx}"/></p:nvPr></p:nvSpPr>`
const shape = (props: string, text: string, bounds = '') => `<p:sp>${props}<p:spPr>${bounds}</p:spPr><p:txBody>${text}</p:txBody></p:sp>`
const tree = (content: string) => '<p:cSld><p:spTree>' + content + '</p:spTree></p:cSld>'
const rels = (...rels: [string, string, string][]) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  rels.map(([id, type, path]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${path}"/>`).join('') + '</Relationships>'

export function examplePptx(edits: Record<string, string> = {}) {
  const title = ph('title', 0), body = ph('body', 4)
  const group = '<p:grpSp><p:grpSpPr>' + rect.replace('</a:xfrm>', '<a:chOff x="1200" y="2000"/><a:chExt cx="1500000" cy="450000"/></a:xfrm>') +
    '</p:grpSpPr>' + shape('', run('Inside group'), rect) + '</p:grpSp>'
  const picture = '<p:pic><p:blipFill><a:blip r:embed="img"/></p:blipFill><p:spPr>' + rect + '</p:spPr></p:pic>'
  const frame = (graphic: string) => '<p:graphicFrame>' + rect.replaceAll('a:xfrm','p:xfrm') + '<a:graphic><a:graphicData>' + graphic + '</a:graphicData></a:graphic></p:graphicFrame>'
  const cells = frame('<a:tbl><a:tr><a:tc><a:txBody>' + run('West inlet') + '</a:txBody></a:tc></a:tr></a:tbl>')
  const bullet = '<a:p><a:pPr lvl="1" algn="ctr"><a:buChar char="•"/></a:pPr><a:r><a:rPr b="1" i="1" u="sng" sz="2400"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:rPr><a:t>Two </a:t></a:r><a:r><a:t>paths</a:t></a:r></a:p>'
  const first = tree(shape(title, run('Harbour walk')) + shape(body, bullet) + group + picture + cells + frame('<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="chart"/>'))
    .replace('<p:spTree>', '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFEECC"/></a:solidFill></p:bgPr></p:bg><p:spTree>')
  const parts = {
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldIdLst><p:sldId id="261" r:id="first"/><p:sldId id="256" r:id="next"/></p:sldIdLst><p:sldSz cx="9600000" cy="7200000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(['next','slide','slides/slide1.xml'], ['first','slide','slides/slide8.xml']),
    'ppt/slides/slide8.xml': `<p:sld ${ns}>${first}</p:sld>`,
    'ppt/slides/slide1.xml': `<p:sld ${ns} show="0">${tree(shape(title, run('Low water'), rect))}</p:sld>`,
    'ppt/slides/_rels/slide8.xml.rels': rels(['layout','slideLayout','../slideLayouts/layout.xml'], ['img','image','../media/inlet.png'], ['notes','notesSlide','../notesSlides/n.xml']),
    'ppt/notesSlides/n.xml': `<p:notes ${ns}>${tree(shape(ph('sldNum', 2), run('8')) + shape(body, run('Look west.') + run('Take questions.')))}</p:notes>`,
    'ppt/slideLayouts/layout.xml': `<p:sldLayout ${ns}>${tree(shape(title, '', rect) + shape(body, ''))}</p:sldLayout>`,
    'ppt/slideLayouts/_rels/layout.xml.rels': rels(['master','slideMaster','../slideMasters/master.xml']),
    'ppt/slideMasters/master.xml': `<p:sldMaster ${ns}>${tree(shape(body, '', rect.replace('100000"', '700000"')))}</p:sldMaster>`,
    'ppt/slideMasters/_rels/master.xml.rels': rels(['theme','theme','../theme/theme.xml']),
    'ppt/theme/theme.xml': `<a:theme ${ns}><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="24683A"/></a:accent1></a:clrScheme><a:fontScheme><a:minorFont><a:latin typeface="Inlet Sans"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`,
    ...edits
  }
  return zipSync({ ...Object.fromEntries(Object.entries(parts).map(([key, xml]) => [key, strToU8(xml)])), 'ppt/media/inlet.png': pixel() })
}

export function chartOnlyPptx() {
  const chart = '<p:graphicFrame>' + rect + '<a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphicData></a:graphic></p:graphicFrame>'
  const slide = `<p:sld ${ns}>${tree(chart + chart)}</p:sld>`
  return examplePptx({ 'ppt/slides/slide1.xml': slide, 'ppt/slides/slide8.xml': slide })
}
