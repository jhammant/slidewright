import { emptyDeck, escape, type ImportAsset } from './deck'

/** Coordinates in page units from the top left. y is the text baseline. */
export interface PdfTextItem {
  text: string
  x: number
  y: number
  width: number
  height: number
  size: number
  font: string
}
export interface PdfPage { width: number; height: number; png: Uint8Array; items: PdfTextItem[] }
interface PdfInfo { title?: string; fileName?: string; totalPages?: number }
type Line = Pick<PdfTextItem, 'x' | 'y' | 'width' | 'size' | 'text'> & { tracked?: boolean }

/** Letter-spaced text reaches us as "O R B I T A L": the PDF places each glyph on its own and the reader puts a
 * space in every gap. Join the letters again so Find can match a word. The PDF holds no word spaces for such
 * text, so the words come back run together; the page picture still shows them as designed. */
function tracked(text: string) {
  const tokens = text.trim().split(/\s+/)
  return tokens.length >= 5 && tokens.filter(token => Array.from(token).length === 1).length / tokens.length >= 0.7
}
const untrack = (text: string) => tracked(text) ? text.trim().split(/\s+/).join('') : text

const css = `/* Fit the original page inside the first page's proportions, including portrait pages. */
.deck .slide.pdf-page { padding: 0; background: white }
.deck .slide.pdf-page::after { content: none }
.pdf-page > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; object-position: center }
/* Retain the reading order for Find, assistive technology and editing tools. */
.pdf-page .pdf-words { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%) }
`

function linesOf(page: PdfPage) {
  const items = page.items.filter(item => item.text.trim()).map(item => tracked(item.text) ? { ...item, text: untrack(item.text), tracked: true } : item)
    .sort((a, b) => a.y - b.y || a.x - b.x) as (PdfTextItem & { tracked?: boolean })[]
  const lines: Line[] = []
  for (let i = 0; i < items.length;) {
    const first = items[i++]!
    const row = [first]
    while (i < items.length && items[i]!.y - first.y <= Math.max(1, first.size * 0.3)) row.push(items[i++]!)
    let line: Line | undefined
    for (const item of row.sort((a, b) => a.x - b.x)) {
      const gap = line ? item.x - line.x - line.width : 0
      if (!line || gap > Math.max(item.size * 1.5, page.width * 0.025)) {
        line = { x: item.x, y: first.y, width: item.width, size: item.size, text: item.text, tracked: item.tracked }
        lines.push(line)
      } else {
        const space = gap > item.size * 0.12 && !/\s$/.test(line.text) && !/^\s/.test(item.text) ? ' ' : ''
        line.text += space + item.text
        line.size = Math.max(line.size, item.size)
        line.width = Math.max(line.width, item.x + item.width - line.x)
      }
    }
  }
  return lines
}

/** Read across spanning headings, then down each column between them. */
function readingOrder(lines: Line[], width: number) {
  const ordered: Line[] = []
  let band: Line[] = []
  const sizes = lines.map(line => line.size).sort((a, b) => a - b)
  const bodySize = sizes[Math.floor(sizes.length / 2)] ?? 0
  function flush() {
    let right = -Infinity
    const columns: Line[][] = []
    for (const line of band.slice().sort((a, b) => a.x - b.x)) {
      if (line.x - right > width * 0.035) columns.push([])
      columns[columns.length - 1]!.push(line)
      right = Math.max(right, line.x + line.width)
    }
    const byBaseline = (a: Line, b: Line) => a.y - b.y || a.x - b.x
    for (const column of columns) column.sort(byBaseline)
    // An indented paragraph or centred caption below another block is not a column.
    const shareRows = columns.every((column, i) => i === 0 || (
      column[0]!.y <= columns[i - 1]!.at(-1)!.y && column.at(-1)!.y >= columns[i - 1]![0]!.y))
    for (const column of shareRows ? columns : [band]) {
      for (const line of column) ordered.push(line)
    }
    band = []
  }
  for (const line of lines) {
    if (line.width > width * 0.55 || line.size > bodySize * 1.3) { flush(); ordered.push(line) }
    else band.push(line)
  }
  flush()
  return ordered
}

/** The slide's name: the largest text near the top. A title slide keeps its title lower down, so when the top
 * holds only small labels (letter-spaced eyebrows, page numbers) or far smaller text, the largest text in the
 * upper three quarters of the page is used instead. */
function pageTitle(lines: Line[], height: number) {
  const real = (line: Line) => !line.tracked && line.text.trim().length > 3
  const largestOf = (pool: Line[]) => pool.reduce((size, line) => Math.max(size, line.size), 0)
  const above = (limit: number) => lines.filter(line => line.y >= 0 && line.y <= height * limit)
  const top = above(0.35), upper = above(0.75).filter(real)
  const pool = !top.some(real) || largestOf(upper) >= largestOf(top.filter(real)) * 1.5 ? upper
    : top.some(real) ? top.filter(real) : top
  const candidates = pool.length ? pool : top
  const largest = largestOf(candidates)
  // Lower on the page, only display-sized text that stands out from the rest counts as a title.
  const next = Math.max(0, ...lines.filter(real).map(line => line.size).filter(size => size < largest * 0.95))
  if (pool === upper && (largest < height * 0.04 || (next > 0 && largest < next * 1.2))) return ''
  const first = candidates.findIndex(line => line.size === largest)
  if (first < 0) return ''
  const title = [candidates[first]!.text]
  for (let i = first + 1; i < candidates.length; i++) {
    const line = candidates[i]!
    if (line.size < largest * 0.95 || line.y - candidates[i - 1]!.y > largest * 1.8 || line.y === candidates[i - 1]!.y) break
    title.push(line.text)
  }
  return Array.from(title.join(' ').trim().replace(/\s+/g, ' ')).slice(0, 80).join('')
}

/** The desktop writes each returned asset before asking for the next page. */
export function pdfDeckBuilder({ title, fileName, totalPages }: PdfInfo) {
  const metadata = title?.trim()
  const sensible = metadata && metadata.length <= 250 && !/[\x00-\x1f\ufffd]/.test(metadata) && !/^(untitled(?: document)?|none|null)$/i.test(metadata)
  const deck = emptyDeck(sensible ? metadata : fileName?.split(/[\\/]/).at(-1)?.replace(/\.pdf$/i, '').trim() || 'Imported PDF')
  deck.deckCss = css
  let count = 0
  const scans: number[] = []
  return {
    add(page: PdfPage) {
      if (![page.width, page.height].every(n => Number.isFinite(n) && n > 0)) throw new Error('Invalid PDF page size.')
      const number = ++count
      if (number === 1) deck.manifest.size = { width: 1920, height: Math.max(1, Math.round(1920 * page.height / page.width)) }
      const lines = linesOf(page)
      const title = pageTitle(lines, page.height) || 'Page ' + number
      const name = 'page-' + number + '.png'
      const words = readingOrder(lines, page.width).map(line => '<p>' + escape(line.text.trim()) + '</p>').join('\n')
      if (!words) scans.push(number)
      deck.slidesHtml += `<section class="slide pdf-page" data-id="page-${number}" data-title="${escape(title)}">
<img src="assets/${name}" alt="Page ${number} of ${escape(deck.manifest.title)}">
<div class="pdf-words">${words}</div>
</section>\n`
      return { name, bytes: page.png }
    },
    finish() {
      if (!count) throw new Error('The PDF contains no pages.')
      if (scans.length) deck.report.push({ message: (scans.length === 1 ? 'Page ' : 'Pages ') + scans.join(', ') + ': no text found; the page is a picture only.' })
      if (totalPages && count < totalPages) deck.report.push({ message: `Imported the first ${count} of ${totalPages} pages (page limit).` })
      return deck
    }
  }
}

export function importPdf(input: PdfInfo & { pages: PdfPage[] }) {
  const builder = pdfDeckBuilder(input)
  const assets: ImportAsset[] = input.pages.map(page => builder.add(page))
  return { ...builder.finish(), assets }
}
