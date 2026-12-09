import { background, fill } from './colours'
import { escape } from './deck'
import { bounds, corners, effects, groupMapping, inheritedTransform, matchPlaceholder, num, outline, placeholder, px } from './geometry'
import { child, descendant, type Xml } from './package'
import type { Pictures } from './pictures'
import { tableHtml } from './tables'
import { bodyProperties, paragraphs, renderParagraph, type Paragraph, type TextContext } from './text'

const unsupported = new Map(Object.entries({
  chart: 'Chart', relIds: 'SmartArt', videoFile: 'Video', audioFile: 'Audio', wavAudioFile: 'Audio', oleObj: 'Embedded object'
}))
function contentType(node: Xml): string | undefined {
  if (unsupported.has(node.tag)) return unsupported.get(node.tag)
  for (const c of node.children) {
    const type = contentType(c)
    if (type) return type
  }
}
interface Candidate { paragraph: Paragraph; title: string; placeholder: boolean; size: number; y: number }
function selectTitle(candidates: Candidate[]) {
  const valid = candidates.filter(c => !/^(?:slide\s*)?\d+(?:\s*(?:\/|of)\s*\d+)?[.)]?$/i.test(c.title.trim()))
  const placeholder = valid.find(c => c.placeholder)
  if (placeholder) return placeholder
  const longer = valid.filter(c => /\S\s+\S/.test(c.title.trim()))
  return (longer.length ? longer : valid).sort((a, b) => b.size - a.size || a.y - b.y)[0]
}
interface Context extends TextContext {
  root: Xml; layout?: Xml; master?: Xml; path: string; number: number
  pictures: Pictures
}

export function renderShapes(tree: Xml, ctx: Context) {
  const { theme, scale, warn } = ctx
  const chunks: (string | Paragraph)[] = []
  const titles: Candidate[] = []
  function render(shape: Xml, originY = 0, scaleY = 1) {
    if (shape.tag === 'AlternateContent') {
      const choice = child(shape, 'Choice') ?? child(shape, 'Fallback')
      for (const c of choice?.children ?? []) render(c, originY, scaleY)
      return
    }
    if (['nvGrpSpPr','grpSpPr','extLst'].includes(shape.tag)) return
    const ph = placeholder(shape)
    const parent = matchPlaceholder(ctx.layout, ph)
    const ancestor = matchPlaceholder(ctx.master, placeholder(parent) ?? ph, true)
    const transform = inheritedTransform(shape, parent, ancestor), box = bounds(transform, scale)
    const y = originY + box.y * scaleY
    const props = child(shape, 'spPr') ?? child(shape, 'grpSpPr')
    const refs = child(shape, 'style'), effectRef = child(refs, 'effectRef')
    const paintRef = child(refs, 'fillRef')
    const paint = background(props, theme, theme.fills?.children[num(paintRef, 'idx') - 1], fill(paintRef, theme))
    const shadow = effects(props, theme.effects?.children[num(effectRef, 'idx') - 1], theme, scale, warn, fill(effectRef, theme))
    const styles = [box.css, paint, shadow, corners(props, box.width * scale, box.height * scale)]
    const style = () => styles.filter(Boolean).join(';')
    const frame = (extra = '') => `<div class="shape${extra}" style="${escape(style())}">`
    if (shape.tag === 'grpSp') {
      const map = groupMapping(transform, box, scale)
      chunks.push(frame(), '<div style="' + map.css + '">')
      for (const c of shape.children) render(c, y + map.y * map.sy * scaleY, scaleY * map.sy)
      chunks.push('</div></div>')
      return
    }
    const lost = contentType(shape)
    if (lost) {
      warn(lost + ' shown as a placeholder.')
      chunks.push(frame(' unsupported') + lost + '</div>')
      return
    }
    if (!transform) warn('Shape has no position. Used a default box.')
    const preset = child(props, 'prstGeom')?.attrs.prst
    const line = shape.tag === 'cxnSp' || preset === 'line' || preset === 'straightConnector1'
    const border = outline([shape, parent, ancestor], theme, scale, line)
    if (line) {
      const dx = box.width * scale, dy = box.height * scale
      // The outer box applies OOXML rotation and flips around its centre.
      const css = [`width:${px(Math.hypot(dx, dy))}`, 'height:0', border, 'transform-origin:0 0',
        `transform:rotate(${Math.atan2(dy, dx) * 180 / Math.PI}deg)`].filter(Boolean).join(';')
      chunks.push(frame() + '<div style="' + css + '"></div></div>')
      return
    }
    if (border) styles.push(border)
    if (shape.tag === 'pic') {
      const picture = ctx.pictures.render(shape, ctx.path, style(), warn)
      if (picture) chunks.push(picture)
      else warn('An unavailable picture was left out.')
      return
    }
    const table = descendant(shape, 'tbl')
    if (table) { chunks.push(frame() + tableHtml(table, ctx) + '</div>'); return }
    if (shape.tag !== 'sp') { warn('Unsupported ' + shape.tag + ' was left out.'); return }
    const body = child(shape, 'txBody')
    if (!body) { chunks.push(frame() + '</div>'); return }
    const type = ph?.attrs.type ?? placeholder(parent)?.attrs.type
    const isTitle = type === 'title' || type === 'ctrTitle'
    const bodies = [child(ancestor, 'txBody'), child(parent, 'txBody'), body]
    const fit = bodyProperties(bodies, scale, warn)
    const fontRef = child(refs, 'fontRef')
    const color = fill(fontRef, theme)
    if (color) styles.push('color:' + color)
    const defaultFace = (fontRef?.attrs.idx ?? (isTitle ? 'major' : 'minor')) === 'major' ? theme.major : theme.minor
    styles.push(fit.css)
    const defaults = child(child(ctx.master, 'txStyles'), isTitle ? 'titleStyle' : ph ? 'bodyStyle' : 'otherStyle')
    const levels = [child(ctx.root, 'defaultTextStyle'), defaults, ...bodies.slice(0, 2).map(b => child(b, 'lstStyle'))]
    const paras = paragraphs(body, { ...ctx, defaultFace }, levels, fit)
    const first = paras.find(p => p.text.trim())
    if (first && type !== 'sldNum') {
      const size = paras.reduce((max, p) => Math.max(max, p.size), 0) * Math.abs(scaleY)
      const lines = paras.map(p => p.text.trim()).filter(Boolean)
      const wrapped = lines.length <= 3 && lines.every(text => Array.from(text).length <= 80)
      const title = isTitle || wrapped ? lines.join(' ') : first.text
      titles.push({ paragraph: first, title, placeholder: isTitle, y, size })
    }
    chunks.push(frame())
    for (const p of paras) chunks.push(p)
    chunks.push('</div>')
  }
  for (const shape of tree.children) render(shape)
  const chosen = selectTitle(titles)
  const title = chosen && Array.from(chosen.title.trim().replace(/\s+/g, ' ')).slice(0, 80).join('').trimEnd()
  const heading = ctx.number === 1 ? 'h1' : 'h2'
  return { title, html: chunks.map(c => typeof c === 'string' ? c : renderParagraph(c, c === chosen?.paragraph ? heading : 'p')).join('') }
}
