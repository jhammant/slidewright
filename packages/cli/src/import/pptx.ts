import { background, fill, themeFrom } from './colours'
import { emptyDeck, escape, section } from './deck'
import { effects, num, placeholder, tree } from './geometry'
import { child, children, PresentationPackage, relationshipId } from './package'
import { Pictures } from './pictures'
import { renderShapes } from './shapes'
import { plainParagraphs } from './text'

const css = `/* PowerPoint coordinates are scaled to a 1920-pixel canvas. Each direct shape
   keeps its editable bounds. A group's inner canvas maps its child coordinates. */
.deck .slide.pptx { display: block; padding: 0; background: white; color: black; font: 40px/1.15 sans-serif }
.deck .slide.pptx::after { content: none }
.pptx .shape { position: absolute; box-sizing: border-box }
.pptx .shape :is(p, h1, h2) { margin: 0; max-width: none; white-space: inherit; flex: none }
.pptx .shape :is(h1, h2) { font: inherit; color: inherit; letter-spacing: inherit; text-wrap: inherit }
.pptx img.shape { object-fit: fill }
.pptx table { border-collapse: collapse; width: 100%; height: 100%; font: inherit }
.pptx td { border: 1px solid currentColor; padding: .12em }
.pptx .unsupported { border: 2px dashed currentColor; padding: .3em; background: #ededed; color: #333 }
`

export function importPptx(bytes: Uint8Array, options: { fileName?: string } = {}) {
  const filename = options.fileName?.split(/[\\/]/).at(-1)?.replace(/\.pptx$/i, '').trim()
  const deck = emptyDeck(filename || 'Imported presentation')
  deck.deckCss = css
  const pkg = new PresentationPackage(bytes, deck.report)
  const { path, root } = pkg.presentation()
  const props = pkg.related('', 'core-properties') || (pkg.has('docProps/core.xml') ? 'docProps/core.xml' : '')
  const documentTitle = child(pkg.xml(props), 'title')?.value.trim()
  if (documentTitle) deck.manifest.title = documentTitle
  const size = child(root, 'sldSz')
  let width = num(size, 'cx'), height = num(size, 'cy')
  if (!(width > 0 && height > 0 && Number.isSafeInteger(width) && Number.isSafeInteger(height))) {
    width = 12192000; height = 6858000
    deck.report.push({ message: 'Slide size is missing or invalid. Used widescreen.' })
  }
  const scale = 1920 / width
  deck.manifest.size = { width: 1920, height: Math.max(1, Math.round(height * scale)) }
  const pictures = new Pictures(pkg, deck.assets)
  const ids = children(child(root, 'sldIdLst'), 'sldId')
  for (const [index, id] of ids.entries()) {
    const number = index + 1
    const messages = new Set<string>()
    const warn = (message: string) => {
      if (!messages.has(message)) deck.report.push({ slide: number, message })
      messages.add(message)
    }
    const slidePath = pkg.rels(path).get(relationshipId(id))?.path ?? ''
    const slide = pkg.xml(slidePath, number)
    const shapes = tree(slide)
    if (slide?.tag !== 'sld' || !shapes) { warn('Skipped damaged slide.'); continue }
    const layoutPath = pkg.related(slidePath, 'slideLayout', number)
    const layout = pkg.xml(layoutPath, number)
    const masterPath = layoutPath && pkg.related(layoutPath, 'slideMaster', number)
    const master = pkg.xml(masterPath, number)
    const themePath = (masterPath && pkg.related(masterPath, 'theme', number)) || pkg.related(path, 'theme', number)
    const theme = themeFrom(pkg.xml(themePath, number),
      child(child(slide, 'clrMapOvr'), 'overrideClrMapping') ?? child(child(layout, 'clrMapOvr'), 'overrideClrMapping') ?? child(master, 'clrMap'))
    const { title, html } = renderShapes(shapes, { root, theme, scale, layout, master, pictures, number, path: slidePath, warn,
      link: id => pkg.hyperlink(slidePath, id) })
    const bg = [slide, layout, master].map(root => child(child(root, 'cSld'), 'bg')).find(Boolean)
    const bgRef = child(bg, 'bgRef'), bgProps = child(bg, 'bgPr')
    const bgStyle = theme.backgrounds?.children[num(bgRef, 'idx') - 1001]
    const style = [background(bgProps, theme, bgStyle, fill(bgRef, theme)), effects(bgProps, undefined, theme, scale, warn)].filter(Boolean).join(';')
    const notesPath = pkg.related(slidePath, 'notesSlide', number)
    const lines = children(tree(pkg.xml(notesPath, number)), 'sp').filter(s => placeholder(s)?.attrs.type === 'body')
      .flatMap(s => plainParagraphs(child(s, 'txBody')))
    const notes = lines.some(p => p.trim()) ? lines.map(p => '<p>' + escape(p).replaceAll('\n', '<br>') + '</p>').join('') : ''
    const attrs = (['0','false'].includes(slide.attrs.show ?? '') ? ' data-hidden' : '') +
      (style ? ` style="${escape(style)}"` : '')
    if (!index && title && !documentTitle) deck.manifest.title = title
    deck.slidesHtml += section(number, title || 'Slide ' + number, html, notes, ' pptx', attrs)
  }
  if (!deck.slidesHtml) deck.report.push({ message: 'No readable slides in the presentation.' })
  return deck
}
