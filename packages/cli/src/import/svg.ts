import { escape } from './deck'
import { xmlRoot, type Ordered } from './package'

const elements = new Set(('svg g defs symbol use path rect circle ellipse line polyline polygon text tspan title desc ' +
  'linearGradient radialGradient stop pattern clipPath mask marker image').split(' '))
const dimensions = new Set(('viewBox preserveAspectRatio width height x y x1 x2 y1 y2 dx dy cx cy r rx ry fx fy d points ' +
  'gradientUnits gradientTransform spreadMethod offset transform clipPathUnits maskUnits maskContentUnits patternUnits ' +
  'patternContentUnits patternTransform markerWidth markerHeight refX refY orient markerUnits textLength lengthAdjust').split(' '))
const presentation = new Set(('fill stroke color opacity fill-opacity stroke-opacity fill-rule clip-rule stroke-width stroke-linecap ' +
  'stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit stop-color stop-opacity font-family font-size font-weight ' +
  'font-style text-anchor dominant-baseline clip-path mask marker-start marker-mid marker-end display visibility vector-effect').split(' '))

function safeValue(value: string) {
  // Only local paint servers and simple colour, font and length values survive.
  return /^url\(\s*['"]?#[\w.:-]+['"]?\s*\)$/.test(value) ||
    /^[-\w\s.,#%'"]+$/.test(value) || /^(?:rgb|hsl)a?\([\d\s.,%/+\-]+\)$/i.test(value)
}
function declarations(source: string) {
  return source.split(';').flatMap(entry => {
    const colon = entry.indexOf(':')
    const key = entry.slice(0, colon).trim(), value = entry.slice(colon + 1).trim()
    return presentation.has(key) && safeValue(value) ? [key + ':' + value] : []
  }).join(';')
}
function element(record: Ordered, root = false): string {
  if (Object.hasOwn(record, '#text')) return escape(record['#text'] ?? '')
  const name = Object.keys(record).find(key => key !== ':@')!
  const tag = name.split(':').at(-1)!
  const nodes = record[name] as Ordered[]
  if (tag === 'a') return '<g>' + nodes.map(n => element(n)).join('') + '</g>'
  if (tag === 'style') {
    // Keep class-based artwork. Rebuild simple rules so imports, escapes,
    // arbitrary functions and nested at-rules cannot request resources.
    const css = nodes.map(n => n['#text'] ?? '').join('')
    const rules = css.split('}').flatMap(rule => {
      const open = rule.indexOf('{')
      const selector = rule.slice(0, open)
      const style = declarations(rule.slice(open + 1))
      return open > 0 && /^[\w\s.#,>+~-]+$/.test(selector) && style ? [selector + '{' + style + '}'] : []
    })
    return rules.length ? '<style>' + escape(rules.join('\n')) + '</style>' : ''
  }
  if (!elements.has(tag)) return ''
  const attrs = new Map<string, string>()
  if (root) attrs.set('xmlns', 'http://www.w3.org/2000/svg')
  for (const [key, raw] of Object.entries(record[':@'] ?? {})) {
    let value = raw.trim()
    let attr = key
    if (key === 'href' || key === 'xlink:href') {
      if (!/^#[\w.:-]+$/.test(value) && !(tag === 'image' && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=\s]+$/i.test(value))) continue
      attr = 'href'
    } else if (key === 'style') {
      value = declarations(value)
      if (!value) continue
    } else if (presentation.has(key)) {
      if (!safeValue(value)) continue
    } else if (!dimensions.has(key) && !['id','class'].includes(key)) continue
    attrs.set(attr, value)
  }
  const attributes = Array.from(attrs, ([key, value]) => ' ' + key + '="' + escape(value) + '"').join('')
  return '<' + tag + attributes + '>' + nodes.map(n => element(n)).join('') + '</' + tag + '>'
}
export function sanitizeSvg(bytes: Uint8Array) {
  try {
    const root = xmlRoot(bytes)
    if (!Object.keys(root).some(key => key.split(':').at(-1) === 'svg')) return
    return new TextEncoder().encode(element(root, true))
  } catch { return }
}
