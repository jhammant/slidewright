// CSS escapes may spell at-rule names, URL schemes and punctuation. Tokenize before
// decoding so an escaped brace or quote never becomes a structural delimiter.
const escape = /\\(?:[\da-f]{1,6}(?:\r\n|[\t\n\f\r ])?|\r\n|[\s\S])/gi
function decoded(value: string) {
  return value.replace(escape, token => {
    const body = token.slice(1)
    if (/^[\da-f]/i.test(body)) {
      const code = parseInt(body, 16)
      return code && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd'
    }
    return /^[\r\n\f]/.test(body) ? '' : body
  })
}
// A complete quoted token consumes escapes (including line continuations). An
// unmatched quote falls through to the single-character token and is reported below.
const tokens = new RegExp([
  String.raw`/\*[\s\S]*?(?:\*/|$)`, String.raw`"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n\f])*"`,
  String.raw`'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n\f])*'`, '@?(?:' + escape.source + '|[\\w-])+', '\\s+', '.'
].join('|'), 'gisu')

function remote(value: string) {
  // Resolve relative to the working deck. URL parsing also handles tabs and
  // newlines within a scheme, and CSS escapes were decoded by the tokenizer.
  try {
    const target = new URL(value, 'https://deck.invalid/')
    return target.origin !== 'https://deck.invalid' || /^(?:[a-z][\w+.-]*:|[/\\]{2})/i.test(value.trim())
  } catch { return true }
}

const limit = 512 * 1024
export function validateDeckStyles(css: string): string | undefined {
  if (typeof css !== 'string' || css.length > limit || new TextEncoder().encode(css).length > limit)
    return 'Use at most 512 KiB for the stylesheet.'
  if (css.includes('\0')) return 'Remove the null character from the stylesheet.'
  let depth = 0
  let importState: 'target' | 'paren' | 'url' | undefined
  let url = ''
  for (const [raw] of css.matchAll(tokens)) {
    if (raw.startsWith('/*')) {
      if (!raw.endsWith('*/')) return 'Close the stylesheet comment.'
      continue
    }
    const quoted = raw[0] === '"' || raw[0] === "'"
    if (quoted && raw.length === 1) return 'Close the quoted text in the stylesheet.'
    const value = decoded(quoted ? raw.slice(1, -1) : raw)
    if (importState === 'url') {
      if (raw === ')') {
        if (remote(url)) return 'Import styles only from a local file.'
        importState = undefined
      } else url += value
      continue
    }
    if (!raw.trim()) continue
    if (importState === 'target') {
      if (!quoted && ['url', 'src'].includes(value.toLowerCase())) { importState = 'paren'; continue }
      if (!quoted || remote(value)) return 'Import styles only from a local file.'
      importState = undefined
    } else if (importState === 'paren') {
      if (raw !== '(') return 'Use a local file in the import.'
      url = ''
      importState = 'url'
    } else if (!quoted && raw.startsWith('@') && value.toLowerCase() === '@import') importState = 'target'
    else if (raw === '{') depth++
    else if (raw === '}' && --depth < 0) return 'The stylesheet has an unmatched closing brace.'
  }
  if (importState) return 'Finish the stylesheet import.'
  if (depth) return 'The stylesheet has an unmatched opening brace.'
}
