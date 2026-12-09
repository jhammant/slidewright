import { escape } from './deck'
import { background, fill, fraction, type Theme } from './colours'
import { child, children, relationshipId, type Xml } from './package'
import { effects, num, px } from './geometry'

export interface TextContext {
  theme: Theme
  defaultFace?: string
  scale: number
  link(id: string): string | undefined
  warn(message: string): void
}
const weights: Record<string, number> = {
  thin: 100, hairline: 100, extralight: 200, ultralight: 200, light: 300,
  regular: 400, book: 400, normal: 400, medium: 500, semibold: 600, demibold: 600,
  bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900
}
const weightSuffix = /(?:extra[ -]?(?:light|bold)|ultra[ -]?(?:light|bold)|(?:semi|demi)[ -]?bold|hairline|thin|light|regular|book|normal|medium|bold|black|heavy)$/i

function splitFace(face: string) {
  const italic = /italic$/i.test(face)
  const stem = (italic ? face.slice(0, -6) : face).replace(/[ -]+$/, '')
  const match = weightSuffix.exec(stem)
  // A joined suffix starts a word in the face name (e.g. FamilyBold).
  // A family name such as Moonlight should keep its ordinary spelling.
  const suffix = match && (/[ -]/.test(stem[match.index - 1] ?? '') || /^[A-Z]/.test(match[0])) ? match : null
  const family = (suffix ? stem.slice(0, suffix.index) : stem).replace(/[ -]+$/, '') || face
  return { family, italic, weight: suffix && weights[suffix[0].replace(/[ -]/g, '').toLowerCase()] }
}
function faceStyle(faces: (string | undefined)[], bold?: string, italic?: string) {
  const families = new Set<string>()
  let primary: ReturnType<typeof splitFace> | undefined
  for (const face of faces) {
    if (!face || !/^[\p{L}\p{N} ._-]+$/u.test(face)) continue
    const parsed = splitFace(face)
    // The base family goes first: browsers match families and pick the face by weight, so bold on a
    // light face becomes the family's real bold. The exact face name stays as a fallback.
    families.add(parsed.family)
    families.add(face)
    primary ??= parsed
  }
  const style: string[] = []
  if (families.size) style.push('font-family:' + [...families].map(name => '"' + name + '"').join(', ') + ', sans-serif')
  const weight = primary?.weight
  const isBold = bold === '1' || bold === 'true'
  const isItalic = italic === '1' || italic === 'true'
  if (weight) style.push('font-weight:' + Math.max(weight, isBold ? 700 : 0))
  else if (bold) style.push('font-weight:' + (isBold ? 'bold' : 'normal'))
  if (primary?.italic || italic) style.push('font-style:' + (primary?.italic || isItalic ? 'italic' : 'normal'))
  return style
}
function font(face: string | undefined, theme: Theme) {
  if (face?.startsWith('+mj-')) return (face.endsWith('-ea') && theme.majorEast) || theme.major
  if (face?.startsWith('+mn-')) return (face.endsWith('-ea') && theme.minorEast) || theme.minor
  return face
}

export function bodyProperties(bodies: (Xml | undefined)[], scale: number, warn: (s: string) => void) {
  const props = bodies.map(b => child(b, 'bodyPr')).filter((p): p is Xml => !!p)
  const attrs = Object.assign({}, ...props.map(p => p.attrs)) as Record<string, string>
  const inset = (key: string, fallback: number) => px(num({ attrs }, key, fallback) * scale)
  const padding = [inset('tIns', 45720), inset('rIns', 91440), inset('bIns', 45720), inset('lIns', 91440)].join(' ')
  const align = attrs.anchor === 'ctr' ? 'center' : attrs.anchor === 'b' ? 'flex-end' : 'flex-start'
  if (attrs.vert && attrs.vert !== 'horz') warn('Vertical text was left horizontal.')
  const fit = props.flatMap(p => p.children).filter(c => ['normAutofit','noAutofit','spAutoFit'].includes(c.tag)).at(-1)
  return { fontScale: fraction(fit?.attrs.fontScale, 1), spacing: 1 - fraction(fit?.attrs.lnSpcReduction),
    css: `padding:${padding};display:flex;flex-direction:column;justify-content:${align};white-space:${attrs.wrap === 'none' ? 'pre' : 'pre-wrap'}` }
}
type Body = ReturnType<typeof bodyProperties>
function runFormat(props: (Xml | undefined)[], ctx: TextContext, fit: Body) {
  const attrs: Record<string, string> = Object.assign({}, ...props.map(p => p?.attrs))
  const style: string[] = []
  if (attrs.u || attrs.strike) {
    const lines = [attrs.u && attrs.u !== 'none' && 'underline', attrs.strike && attrs.strike !== 'noStrike' && 'line-through'].filter(Boolean)
    style.push('text-decoration:' + (lines.join(' ') || 'none'))
    if (attrs.strike === 'dblStrike') style.push('text-decoration-style:double')
  }
  const size = Number(attrs.sz) > 0 ? Number(attrs.sz) * 127 * ctx.scale : 40
  style.push('font-size:' + px(size * fit.fontScale))
  if (attrs.spc) style.push('letter-spacing:' + px(Number(attrs.spc) * 127 * ctx.scale))
  if (attrs.cap === 'all') style.push('text-transform:uppercase')
  if (attrs.cap === 'small') style.push('font-variant:small-caps')
  if (attrs.baseline) style.push('vertical-align:' + 100 * fraction(attrs.baseline) + '%')
  const reversed = props.slice().reverse()
  const paint = reversed.find(p => p?.children.some(c => c.tag.endsWith('Fill')))
  if (child(paint, 'gradFill')) {
    const gradient = background(paint, ctx.theme)
    if (gradient) style.push(gradient, 'background-clip:text', 'color:transparent')
  } else {
    const color = fill(paint, ctx.theme)
    if (color) style.push('color:' + color)
  }
  const effect = reversed.find(p => child(p, 'effectLst') || child(p, 'effectDag'))
  if (effect) {
    const shadow = effects(effect, undefined, ctx.theme, ctx.scale, ctx.warn)
    if (shadow) style.push(shadow)
  }
  const face = (type: string) => font(reversed.map(p => child(p, type)?.attrs.typeface).find(Boolean), ctx.theme)
  const faces = [face('latin'), face('ea')]
  if (!faces.some(Boolean)) faces.push(ctx.defaultFace)
  style.push(...faceStyle(faces, attrs.b, attrs.i))
  return { style: style.join(';'), size: size * fit.fontScale }
}

export interface Paragraph { html: string; style: string; text: string; size: number }
export function paragraphs(body: Xml | undefined, ctx: TextContext, inherited: (Xml | undefined)[] = [],
  fit: Body = { fontScale: 1, spacing: 1, css: '' }): Paragraph[] {
  return children(body, 'p').map(p => {
    const prop = child(p, 'pPr')
    const level = Math.min(8, Math.max(0, num(prop, 'lvl')))
    const lists = [...inherited, child(body, 'lstStyle')]
    const defaults = [...lists.flatMap(list => [child(list, 'defPPr'), child(list, 'lvl' + (level + 1) + 'pPr')]), prop]
    const attrs: Record<string, string> = Object.assign({}, ...defaults.map(d => d?.attrs))
    const last = (key: string) => defaults.map(d => child(d, key)).filter(Boolean).at(-1)
    const bullet = defaults.flatMap(node => node?.children ?? []).filter(n => ['buNone','buChar','buAutoNum'].includes(n.tag)).at(-1)
    const alignment: Record<string, string> = { l: 'left', ctr: 'center', r: 'right', just: 'justify', dist: 'justify' }
    const style: string[] = []
    if (attrs.algn && Object.hasOwn(alignment, attrs.algn)) style.push('text-align:' + alignment[attrs.algn])
    if (bullet && bullet.tag !== 'buNone') style.push('display:list-item', 'list-style-type:' + (bullet.tag === 'buAutoNum' ? 'decimal' : 'disc'), 'margin-left:' + (1.3 + level * 1.2) + 'em')
    else if (level) style.push('margin-left:' + level * 1.2 + 'em')
    if (attrs.marL) style.push('margin-left:' + px(Number(attrs.marL) * ctx.scale))
    if (attrs.indent) style.push('text-indent:' + px(Number(attrs.indent) * ctx.scale))
    const runDefaults = defaults.map(d => child(d, 'defRPr'))
    let size = 0
    const html = p.children.map(r => {
      if (r.tag === 'br') return '<br>'
      if (!['r','fld'].includes(r.tag)) return ''
      const props = child(r, 'rPr'), text = child(r, 't')?.value ?? ''
      const format = runFormat([...runDefaults, props], ctx, fit)
      if (text.trim()) size = Math.max(size, format.size)
      let run = escape(text)
      if (format.style) run = `<span style="${escape(format.style)}">${run}</span>`
      const click = child(props, 'hlinkClick')
      const url = click && ctx.link(relationshipId(click))
      return url ? `<a href="${escape(url)}">${run}</a>` : run
    }).join('')
    const lineSize = size || runFormat(runDefaults, ctx, fit).size
    if (size) style.push('font-size:' + px(size))
    for (const [key, css] of [['lnSpc','line-height'],['spcBef','margin-top'],['spcAft','margin-bottom']] as const) {
      const unit = last(key)?.children[0]
      const line = key === 'lnSpc'
      if (unit?.tag === 'spcPts') style.push(css + ':' + px(num(unit, 'val') * 127 * ctx.scale * (line ? fit.spacing : 1)))
      else if (unit?.tag === 'spcPct') {
        const ratio = fraction(unit.attrs.val)
        style.push(css + ':' + (line ? Number((ratio * fit.spacing).toFixed(5)) : px(ratio * lineSize)))
      } else if (line && fit.spacing !== 1) style.push('line-height:' + 1.15 * fit.spacing)
    }
    return { html: html || '<br>', style: style.join(';'), text: paragraphText(p), size }
  })
}
export function renderParagraph(p: Paragraph, tag = 'p') {
  return `<${tag}${p.style ? ' style="' + escape(p.style) + '"' : ''}>${p.html}</${tag}>`
}
function paragraphText(p: Xml) {
  return p.children.map(r => r.tag === 'br' ? '\n' : child(r, 't')?.value ?? '').join('')
}
export function plainParagraphs(body?: Xml) { return children(body, 'p').map(paragraphText) }
