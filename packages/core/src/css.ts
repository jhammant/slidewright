import { OpError } from './html.js'

// Skip complete strings, comments and balanced functions when finding declaration separators.
function stringEnd(css: string, at: number) {
  const quote = css[at++]
  while (at < css.length) {
    const c = css[at++]
    if (c === '\\') at++
    else if (c === quote) break
  }
  return Math.min(at, css.length)
}

function commentEnd(css: string, at: number) {
  const close = css.indexOf('*/', at + 2)
  return close === -1 ? css.length : close + 2
}

function declarations(css: string) {
  const result: { name: string; start: number; valueStart: number; valueEnd: number; end: number }[] = []
  let start = 0
  let depth = 0
  for (let i = 0; i <= css.length; i++) {
    const c = css[i]
    if (c === '"' || c === "'") i = stringEnd(css, i) - 1
    else if (css.startsWith('/*', i)) i = commentEnd(css, i) - 1
    else if (c === '\\') i++
    else if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1)
    else if ((c === ';' && !depth) || i === css.length) {
      const part = css.slice(start, i)
      const prefix = /^((?:\s|\/\*[\s\S]*?\*\/)*)((?:--|[-_a-z])[-\w]*)\s*:\s*/i.exec(part)
      if (prefix) {
        const name = prefix[2]!
        const valueStart = start + prefix[0].length
        result.push({ name: name.startsWith('--') ? name : name.toLowerCase(), start: start + prefix[1]!.length,
          valueStart, valueEnd: Math.max(valueStart, start + part.trimEnd().length), end: i })
      }
      start = i + 1
    }
  }
  return result
}

export function styleMap(css: string) {
  return Object.fromEntries(declarations(css).map(d => [d.name, css.slice(d.valueStart, d.valueEnd)]))
}

export function changeStyle(css: string, property: string, value: string | null) {
  if (!/^(?:--|[-_a-z])[-\w]*$/i.test(property)) throw new OpError('invalid-html', 'Invalid CSS property name')
  const name = property.startsWith('--') ? property : property.toLowerCase()
  const existing = declarations(css).filter(d => d.name === name)
  const d = existing.at(-1)
  if (value !== null) {
    if (d) return css.slice(0, d.valueStart) + value + css.slice(d.valueEnd)
    const trimmed = css.trimEnd()
    const terminated = trimmed.endsWith(';')
    const separator = !trimmed ? '' : terminated ? ' ' : '; '
    return trimmed + separator + property + ': ' + value + (terminated ? ';' : '') + css.slice(trimmed.length)
  }
  for (const match of existing.reverse()) {
    let start = match.start
    let end = match.end
    while (start > 0 && /\s/.test(css[start - 1]!)) start--
    if (css[end] === ';') end++
    else {
      // The last unterminated property owns the separator immediately before it.
      if (css[start - 1] === ';') start--
      end = match.valueEnd
    }
    css = css.slice(0, start) + css.slice(end)
  }
  return css
}

export interface UrlRef { start: number; end: number; url: string }

function unescapeCss(s: string) {
  return s.replace(/\\([\da-f]{1,6}[\t\n\f\r ]?|\r\n|[\s\S])/gi, (_, value: string) => {
    if (/^[\da-f]/i.test(value)) {
      const n = parseInt(value, 16)
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD'
    }
    return /^[\r\n\f]/.test(value) ? '' : value
  })
}

export function cssUrls(css: string): UrlRef[] {
  const refs: UrlRef[] = []
  for (let i = 0; i < css.length;) {
    if (css.startsWith('/*', i)) { i = commentEnd(css, i); continue }
    const importToken = css[i] === '@' && /^@import\s*/i.exec(css.slice(i))
    if (importToken) {
      const at = i + importToken[0].length
      if (css[at] === '"' || css[at] === "'") {
        i = stringEnd(css, at)
        refs.push({ start: at + 1, end: i - 1, url: unescapeCss(css.slice(at + 1, i - 1)) })
        continue
      }
    }
    if (css[i] === '"' || css[i] === "'") { i = stringEnd(css, i); continue }
    if (css.slice(i, i + 4).toLowerCase() !== 'url(' || (i > 0 && /[\w-]/.test(css[i - 1]!))) { i++; continue }
    i += 4
    while (/\s/.test(css[i] ?? '')) i++
    let start = i
    let end: number
    if (css[i] === '"' || css[i] === "'") {
      start++
      i = stringEnd(css, i)
      end = i - 1
      while (/\s/.test(css[i] ?? '')) i++
    } else {
      while (i < css.length && css[i] !== ')') i += css[i] === '\\' ? 2 : 1
      end = start + css.slice(start, i).trimEnd().length
    }
    if (css[i] === ')') {
      refs.push({ start, end, url: unescapeCss(css.slice(start, end)) })
      i++
    }
  }
  return refs
}
