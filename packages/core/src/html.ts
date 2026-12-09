import { parseFragment, type DefaultTreeAdapterTypes as Tree, type Token } from 'parse5'
import type { OpErrorCode, SourceRange } from './types.js'

export type Element = Tree.Element
export type Node = Tree.ChildNode
export type Edit = SourceRange & { text: string }

export class OpError extends Error {
  constructor(readonly code: OpErrorCode, message: string) {
    super(message)
    this.name = 'OpError'
  }
}

export function fragment(source: string): Tree.DocumentFragment {
  return parseFragment(source, { sourceCodeLocationInfo: true })
}

export function isElement(node: Node): node is Element {
  return 'tagName' in node
}

export function children(node: Tree.ParentNode): Element[] {
  return node.childNodes.filter(isElement)
}

export function content(node: Element): Tree.ParentNode {
  return 'content' in node ? (node as Tree.Template).content : node
}

export function* walk(root: Element, includeTemplates = false): Generator<Element> {
  yield root
  for (const child of children(includeTemplates ? content(root) : root)) yield* walk(child, includeTemplates)
}

export function attr(node: Element, name: string) {
  return node.attrs.find(a => (a.prefix ? a.prefix + ':' + a.name : a.name).toLowerCase() === name.toLowerCase())?.value
}

export function classes(node: Element) {
  return (attr(node, 'class') ?? '').split(/[\t\n\r\f ]+/).filter(Boolean)
}

export function isSlide(node: Element) {
  return node.tagName === 'section' && classes(node).includes('slide')
}

export function isNotes(node: Element) {
  return node.tagName === 'aside' && classes(node).includes('notes')
}

export function slice(source: string, r: SourceRange) {
  return source.slice(r.start, r.end)
}

export function range(node: Node): SourceRange {
  const loc = node.sourceCodeLocation
  if (loc) return { start: loc.startOffset, end: loc.endOffset }
  // HTML may supply a wrapper such as tbody. Its children still have source ranges.
  if (isElement(node) && node.childNodes.length) {
    return { start: range(node.childNodes[0]!).start, end: range(node.childNodes.at(-1)!).end }
  }
  throw new OpError('invalid-html', 'This parser-generated node has no source range')
}

export function inner(node: Element): SourceRange {
  const loc = node.sourceCodeLocation
  if (!loc?.startTag || voidElement(node)) {
    throw new OpError('invalid-html', `<${node.tagName}> has no editable inner range`)
  }
  return { start: loc.startTag.endOffset, end: loc.endTag?.startOffset ?? loc.endOffset }
}

const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '))
function voidElement(node: Element) {
  return node.namespaceURI === 'http://www.w3.org/1999/xhtml' && voidTags.has(node.tagName)
}

export function textContent(node: Node): string {
  if ('value' in node) return node.value
  return isElement(node) ? node.childNodes.map(textContent).join('') : ''
}

export function splice(source: string, edits: Edit[]): string {
  // Stable sort keeps multiple insertions at the same offset in caller order.
  const ordered = [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
  let at = 0
  const parts: string[] = []
  for (const edit of ordered) {
    if (edit.start < at || edit.end < edit.start) throw new OpError('invalid-html', 'Overlapping source ranges')
    parts.push(source.slice(at, edit.start), edit.text)
    at = edit.end
  }
  return parts.join('') + source.slice(at)
}

export function escapeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;')
}

export function escapeAttr(value: string, quote = '"') {
  let escaped = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;')
  if (!quote) return escaped.replace(/[\t\n\f "'=`]/g, c => `&#${c.charCodeAt(0)};`)
  escaped = quote === '"' ? escaped.replaceAll('"', '&quot;') : escaped.replaceAll("'", '&#39;')
  return escaped
}

// Map decoded attribute offsets back to their original spelling. parse5 handles
// named entities (including legacy names) in exactly the same attribute context.
export function rawBoundaries(raw: string, attribute = true): number[] {
  const offsets = [0]
  const special = /\r\n?|&(?:#(?:x[\da-f]+|\d+);?|[a-z][\da-z]*;?)/giy
  for (let i = 0; i < raw.length;) {
    special.lastIndex = i
    const token = special.exec(raw)?.[0]
    let length = 1
    let width = 1
    if (token?.startsWith('\r')) length = token.length
    else if (token) {
      const suffix = raw[i + token.length] === '=' ? '=' : ''
      const decoded = attribute
        ? children(parseFragment('<i a="' + token + suffix + '">'))[0]!.attrs[0]!.value
        : textContent(children(parseFragment('<i>' + token + suffix + '</i>'))[0]!)
      if (decoded !== token + suffix) {
        length = token.length
        width = decoded.length - suffix.length
      }
    }
    i += length
    for (let j = 0; j < width; j++) offsets.push(i)
  }
  return offsets
}

export function attrLocation(node: Element, name: string): Token.Location | undefined {
  return node.sourceCodeLocation?.attrs?.[name.toLowerCase()]
}

export function valueRange(source: string, loc: Token.Location) {
  const raw = source.slice(loc.startOffset, loc.endOffset)
  const prefix = /^[^\s=]+\s*=\s*/.exec(raw)
  if (!prefix) return undefined
  const first = raw[prefix[0].length]
  const quote = first === "'" || first === '"' ? first : ''
  return { start: loc.startOffset + prefix[0].length + quote.length, end: loc.endOffset - quote.length, quote }
}

export function editAttr(source: string, node: Element, name: string, value: string | null, boolean = false): Edit[] {
  if (!/^[^\u0000-\u0020\u007f"'<>/=`]+$/u.test(name)) throw new OpError('invalid-html', 'Invalid attribute name')
  const old = attr(node, name)
  if ((old ?? null) === value || (boolean && old !== undefined && value !== null)) return []
  const tag = node.sourceCodeLocation?.startTag
  if (!tag) throw new OpError('invalid-html', 'Cannot edit attributes on an implicit HTML element')
  const loc = attrLocation(node, name)
  if (!loc) {
    // Insert after the last attribute, before the tag's existing closing whitespace or slash.
    const raw = source.slice(tag.startOffset, tag.endOffset)
    const last = Math.max(tag.startOffset + /^<[^\s/>]+/.exec(raw)![0].length,
      ...Object.values(node.sourceCodeLocation?.attrs ?? {}).map(a => a.endOffset))
    const text = boolean ? ' ' + name : ` ${name}="${escapeAttr(value!)}"`
    return [{ start: last, end: last, text }]
  }
  if (value === null) {
    const start = loc.startOffset - (/[\t\f ]/.test(source[loc.startOffset - 1]!) ? 1 : 0)
    return [{ start, end: loc.endOffset, text: '' }]
  }
  const r = valueRange(source, loc)
  if (!r) return [{ start: loc.endOffset, end: loc.endOffset, text: '="' + escapeAttr(value) + '"' }]
  if (!r.quote && !value) return [{ ...r, text: '""' }]

  const raw = slice(source, r)
  const edit = encodedChange(raw, old!, value, true, s => escapeAttr(s, r.quote))
  if (raw.includes('&')) {
    // Appending letters or a semicolon can change a previously unterminated entity.
    const candidate = splice(raw, [edit])
    const probe = children(parseFragment('<i a=' + r.quote + candidate + r.quote + '>'))[0]
    if (probe?.attrs[0]?.value !== value) return [{ ...r, text: escapeAttr(value, r.quote) }]
  }
  return [{ start: r.start + edit.start, end: r.start + edit.end, text: edit.text }]
}

// Retain both edges of the decoded value, including their original entity spelling.
function encodedChange(raw: string, old: string, value: string, attribute: boolean, encode: (s: string) => string): Edit {
  const offsets = rawBoundaries(raw, attribute)
  if (offsets.length !== old.length + 1) return { start: 0, end: raw.length, text: encode(value) }
  let left = 0
  let right = 0
  while (left < old.length && old[left] === value[left]) left++
  while (right < old.length - left && right < value.length - left &&
    old[old.length - 1 - right] === value[value.length - 1 - right]) right++
  // Do not split a character reference that expands to multiple UTF-16 units.
  while (left > 0 && offsets[left] === offsets[left + 1]) left--
  while (right > 0 && offsets[old.length - right] === offsets[old.length - right + 1]) right--
  return { start: offsets[left]!, end: offsets[old.length - right]!, text: encode(value.slice(left, value.length - right)) }
}

export function editText(source: string, parent: Element, node: Tree.TextNode, text: string): Edit {
  const r = range(node)
  const raw = slice(source, r)
  const edit = encodedChange(raw, node.value, text, false, escapeText)
  const candidate = splice(raw, [edit])
  const parsed = parseFragment(parent, candidate, {})
  if (parsed.childNodes.some(isElement) || parsed.childNodes.map(textContent).join('') !== text) {
    return { ...r, text: escapeText(text) }
  }
  return { start: r.start + edit.start, end: r.start + edit.end, text: edit.text }
}

export const validId = /^[a-z][a-z0-9-]*$/
export const validKey = /^[a-zA-Z0-9-]+$/
export const effects = new Set(['fade', 'rise', 'zoom', 'none'])

export function stepNumber(value: string | undefined) {
  if (value === undefined || !/^\d+$/.test(value)) return undefined
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined
}

export function unique(base: string, used: Set<string>) {
  let value = base
  for (let n = 2; used.has(value); n++) value = base + '-' + n
  return value
}

export function lineAt(source: string, offset: number) {
  return source.slice(0, offset).split(/\r\n|\r|\n/).length
}

const rawTextTags = new Set('script style textarea title iframe xmp noembed noframes noscript plaintext'.split(' '))
const optionalEnd = new Set('li dt dd p rt rp optgroup option colgroup thead tbody tfoot tr td th'.split(' '))

/** Verify a proposed fragment by accounting for every input tag in the parsed layout.
 * Ignored end tags can even occur inside the location of two coalesced text nodes.
 */
export function validateContent(source: string, nodes: Node[], bounds: SourceRange, parent?: Element, allowImplicit = false) {
  let cursor = bounds.start
  for (const node of nodes) {
    const r = range(node)
    if (r.start !== cursor || r.end > bounds.end) throw invalidHtml()
    cursor = r.end
    if (!isElement(node)) {
      if ('value' in node && !(parent && rawTextTags.has(parent.tagName)) &&
          /<\/?[a-z]|<!doctype\b/i.test(slice(source, r))) throw invalidHtml()
      continue
    }
    const loc = node.sourceCodeLocation
    if (!loc?.startTag && allowImplicit) {
      validateContent(source, node.childNodes, r, node, true)
      continue
    }
    if (!loc?.startTag) throw invalidHtml()
    const selfClosed = node.namespaceURI !== 'http://www.w3.org/1999/xhtml' &&
      source.slice(loc.startTag.endOffset - 2, loc.startTag.endOffset) === '/>'
    if (voidElement(node) || selfClosed) continue
    if (!loc.endTag && !optionalEnd.has(node.tagName)) throw invalidHtml()
    validateContent(source, content(node).childNodes, inner(node), node, allowImplicit)
  }
  if (cursor !== bounds.end) throw invalidHtml()
}

export function invalidHtml() {
  return new OpError('invalid-html', 'HTML does not retain its structure in this context')
}
