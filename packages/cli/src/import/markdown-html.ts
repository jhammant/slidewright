import { Lexer } from 'marked'
import { escape } from './deck'

const elements = new Set(('a abbr b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em ' +
  'figcaption figure h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre q rp rt ruby s samp small span strong sub ' +
  'summary sup table tbody td tfoot th thead time tr u ul var wbr').split(' '))
const discardContents = new Set(['script', 'style', 'iframe', 'object', 'svg', 'math', 'template'])
const voidElements = new Set(['br', 'col', 'hr', 'img', 'input', 'wbr'])
const textStyles = new Set(('background-color color font-family font-size font-style font-weight letter-spacing line-height ' +
  'text-align text-decoration text-transform vertical-align white-space').split(' '))
const tagAttributes: Record<string, string[]> = {
  img: ['alt', 'width', 'height'], details: ['open'], input: ['type', 'disabled', 'checked'], ol: ['start', 'reversed', 'type'], li: ['value'],
  td: ['align', 'rowspan', 'colspan'], th: ['align', 'rowspan', 'colspan', 'scope'], col: ['span'], time: ['datetime']
}

function decodeAttribute(value: string) {
  const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: '\u00a0' }
  return value.replace(/&(amp|quot|apos|lt|gt|nbsp|#\d+|#x[\da-f]+);/gi, (entity, name: string) => {
    if (!name.startsWith('#')) return named[name.toLowerCase()] ?? entity
    const cp = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD'
  })
}

function safeStyle(value: string, report: (s: string) => void) {
  const kept = []
  for (const declaration of value.split(';').filter(s => s.trim())) {
    const colon = declaration.indexOf(':')
    const property = declaration.slice(0, colon).trim().toLowerCase(), val = declaration.slice(colon + 1).trim()
    if (colon > 0 && textStyles.has(property) && (/^[-\w\s.,#%'"]+$/.test(val) || /^(?:rgb|hsl)a?\([\d.,% /+-]+\)$/i.test(val))) {
      kept.push(property + ':' + val)
    } else report('Removed inline style ' + (colon > 0 ? property : 'declaration') + '.')
  }
  return kept.join(';')
}

type Resource = (href: string, picture: boolean) => string | undefined
type Report = (message: string) => void

function openingTag(tag: string, source: string, resource: Resource, report: Report) {
  const attributes = new Map<string, string>()
  for (const attr of source.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = attr[1]!.toLowerCase(), raw = attr[2] ?? attr[3] ?? attr[4] ?? ''
    if (attributes.has(key)) continue
    if (key === 'style') {
      const style = safeStyle(decodeAttribute(raw), report)
      if (style) attributes.set(key, escape(style))
    } else if ((key === 'src' && tag === 'img') || (key === 'href' && tag === 'a')) {
      const url = resource(decodeAttribute(raw), tag === 'img')
      if (url) attributes.set(key, escape(url))
    } else if (['id', 'class', 'title', 'lang', 'dir', 'role'].includes(key) || /^aria-[a-z-]+$/.test(key) ||
      tagAttributes[tag]?.includes(key)) {
      // Retain existing HTML entities in display attributes without changing their meaning.
      attributes.set(key, raw.replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'))
    } else report('Removed ' + key + ' attribute from ' + tag + '.')
  }
  if (tag === 'img' && !attributes.has('src')) return ''
  if (tag === 'input') {
    if (attributes.get('type') !== 'checkbox') { report('Removed input element.'); return '' }
    attributes.set('disabled', '')
  }
  return '<' + tag + Array.from(attributes, ([key, value]) => ' ' + key + '="' + value + '"').join('') + '>'
}

// Scan the complete fragment so inline and block HTML follow the same rules.
// Marked's tag grammar consumes quoted attributes, including embedded '>' characters.
export function sanitizeHtml(html: string, resource: Resource, report: Report) {
  const output: string[] = [], open: string[] = []
  let cursor = 0
  while (cursor < html.length) {
    const start = html.indexOf('<', cursor)
    if (start < 0) { output.push(html.slice(cursor)); break }
    output.push(html.slice(cursor, start))
    const token = Lexer.rules.inline.normal.tag.exec(html.slice(start))?.[0]
    if (!token) { output.push('&lt;'); cursor = start + 1; continue }
    cursor = start + token.length
    const match = /^<(\/?)([\w-]+)/.exec(token)
    if (!match) {
      if (/^<!--(?![>\-])(?:(?!--)[\s\S])*-->$/.test(token)) output.push(token)
      else report('Removed an HTML comment or declaration.')
      continue
    }
    const tag = match[2]!.toLowerCase()
    if (!elements.has(tag)) {
      if (!match[1]) {
        report('Removed ' + tag + ' element.')
        if (discardContents.has(tag) && !(/\/>$/.test(token) && (tag === 'svg' || tag === 'math'))) {
          const close = new RegExp('</' + tag + '\\s*>', 'ig')
          close.lastIndex = cursor
          cursor = close.exec(html) ? close.lastIndex : html.length
        }
      }
      continue
    }
    if (match[1]) {
      const index = open.lastIndexOf(tag)
      if (index >= 0) output.push(open.splice(index).reverse().map(t => '</' + t + '>').join(''))
      continue
    }
    output.push(openingTag(tag, token.slice(match[0].length), resource, report))
    if (!voidElements.has(tag)) open.push(tag)
  }
  return output.join('') + open.reverse().map(tag => '</' + tag + '>').join('')
}
