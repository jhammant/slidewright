import { parseFragment } from 'parse5'
import { attr, editAttr, inner, isElement, OpError, range, rawBoundaries, slice, walk, type Edit, type Element, type Node } from './html.js'
import type { SlideTextRange } from './types.js'

// Match the controls that intercept clicks in the player.
const controls = new Set(['a', 'button', 'select', 'textarea', 'input', 'label', 'summary', 'video', 'audio'])
function isControl(node: Element) {
  const editable = attr(node, 'contenteditable')
  return controls.has(node.tagName) || (editable !== undefined && editable.toLowerCase() !== 'false') ||
    ['button', 'link'].includes(attr(node, 'role') ?? '')
}
function ancestors(node: Element) {
  const elements: Element[] = []
  for (let parent: Element | undefined = node; parent; ) {
    elements.push(parent)
    parent = parent.parentNode && 'tagName' in parent.parentNode ? parent.parentNode : undefined
  }
  return elements
}

// Split only the formatting crossed by a selection boundary. Fully selected inline
// elements move inside the link with their original tags, attributes and bytes.
function edge(source: string, offset: number, parents: Element[], common: Element, opening: boolean) {
  let close = '', reopen = ''
  for (const el of parents) {
    if (el === common) break
    const body = inner(el), outer = range(el)
    if (!close && offset === (opening ? body.start : body.end)) {
      offset = opening ? outer.start : outer.end
      continue
    }
    if (!/^(?:span|b|i|strong|em|u|s|small|code|sub|sup|mark)$/.test(el.tagName) ||
        el.attrs.some(a => ['id', 'data-k', 'data-var'].includes(a.name))) {
      throw new OpError('invalid-html', 'Select the whole keyed element or words within it.')
    }
    close += source.slice(body.end, outer.end)
    reopen = source.slice(outer.start, body.start) + reopen
  }
  return { offset, close, reopen }
}

function wrapWords(source: string, node: Element, selected: SlideTextRange, open: string): Edit[] {
  const runs: { text: string; start: number; raw: { start: number; end: number }; parent: Element }[] = []
  let text = ''
  function collect(child: Node, parent: Element) {
    if (isElement(child)) child.childNodes.forEach(n => collect(n, child))
    else if ('value' in child) {
      runs.push({ text: child.value, start: text.length, raw: range(child), parent })
      text += child.value
    }
  }
  node.childNodes.forEach(n => collect(n, node))
  const { start, end } = selected
  const first = runs.find(n => n.start <= start && start < n.start + n.text.length)
  const last = runs.find(n => n.start < end && end <= n.start + n.text.length)
  if (!first || !last || !Number.isInteger(start) || !Number.isInteger(end) || end <= start || text.slice(start, end) !== selected.text) {
    throw new OpError('invalid-html', 'Select the text again. It has changed.')
  }
  function offset(run: typeof runs[number], index: number) {
    const boundaries = rawBoundaries(slice(source, run.raw), false)
    const at = index - run.start
    if (boundaries.length !== run.text.length + 1 || boundaries[at] === boundaries[at + 1]) {
      throw new OpError('invalid-html', 'Select a complete character.')
    }
    return run.raw.start + boundaries[at]!
  }
  // A substituted variable renders as one value. Lift a boundary to its outer
  // tag only when it includes the entire start or end of the fallback text.
  function boundary(run: typeof runs[number], index: number, opening: boolean) {
    const parents = ancestors(run.parent)
    const variable = parents.filter(el => attr(el, 'data-var') !== undefined).at(-1)
    if (!variable) return { parents, offset: offset(run, index) }
    const fields = runs.filter(r => ancestors(r.parent).includes(variable))
    const limit = opening ? fields[0]!.start : fields.at(-1)!.start + fields.at(-1)!.text.length
    if (index !== limit) throw new OpError('invalid-html', 'Select the entire variable to link its displayed value.')
    return { parents: parents.slice(parents.indexOf(variable) + 1), offset: opening ? range(variable).start : range(variable).end }
  }
  const startEdge = boundary(first, start, true), endEdge = boundary(last, end, false)
  const left = startEdge.parents, right = endEdge.parents
  const common = left.find(el => right.includes(el))!
  const a = edge(source, startEdge.offset, left, common, true)
  const b = edge(source, endEdge.offset, right, common, false)
  for (const el of walk(node)) if (isControl(el)) {
    const span = range(el)
    if (span.start < b.offset && span.end > a.offset) throw new OpError('invalid-html', 'Select the existing control separately.')
  }
  return [{ start: a.offset, end: a.offset, text: a.close + open + a.reopen },
    { start: b.offset, end: b.offset, text: b.close + '</a>' + b.reopen }]
}

export function slideLinkEdits(source: string, node: Element, target: string | null, selection?: SlideTextRange): Edit[] {
  const anchor = ancestors(node).find(el => el.tagName === 'a')
  if (target && ancestors(node).some(el => el !== anchor && isControl(el))) {
    throw new OpError('invalid-html', 'A link cannot go inside another interactive control.')
  }
  if (anchor) {
    const attributes = [...editAttr(source, anchor, 'href', target && '#' + target), ...editAttr(source, anchor, 'data-route', null)]
    if (target) return attributes
    const { startTag, endTag } = anchor.sourceCodeLocation!
    if (!startTag) throw new OpError('invalid-html', 'The link has no editable start tag.')
    if (anchor.attrs.some(a => a.name !== 'href' && a.name !== 'data-route')) {
      const text = anchor.namespaceURI === 'http://www.w3.org/2000/svg' ? 'g' : 'span'
      const start = startTag.startOffset + 1
      const edits = [...attributes, { start, end: start + 1, text }]
      if (endTag) edits.push({ start: endTag.startOffset + 2, end: endTag.startOffset + 3, text })
      return edits
    }
    return [startTag, ...(endTag ? [endTag] : [])].map(tag => ({ start: tag.startOffset, end: tag.endOffset, text: '' }))
  }
  if (!target) return []
  const open = '<a href="#' + target + '">'
  if (ancestors(node).slice(1).some(el => attr(el, 'data-var') !== undefined)) {
    throw new OpError('invalid-html', 'Select the entire variable to link its displayed value.')
  }
  if (selection) return wrapWords(source, node, selection, open)
  if ([...walk(node)].some(isControl)) throw new OpError('invalid-html', 'Select one link or a noninteractive element.')
  const inside = attr(node, 'data-var') === undefined && /^(?:h[1-6]|p|li|figcaption|span|td|th|blockquote|div)$/.test(node.tagName)
  const r = inside ? inner(node) : range(node)
  if (!inside) {
    const parent = node.parentNode
    if (!parent || !('tagName' in parent)) throw new OpError('invalid-html', 'Select an element inside the slide.')
    const wrapped = open + slice(source, r) + '</a>'
    const parsed = parseFragment(parent, wrapped, {}).childNodes
    const link = parsed[0]
    if (parsed.length !== 1 || !link || !isElement(link) || link.tagName !== 'a' ||
        link.childNodes.length !== 1 || !isElement(link.childNodes[0]!) || link.childNodes[0].tagName !== node.tagName ||
        /^(?:ul|ol|dl|table|thead|tbody|tfoot|tr|colgroup|select|optgroup|picture)$/.test(parent.tagName)) {
      throw new OpError('invalid-html', 'This element cannot be wrapped in a link here. Select its content instead.')
    }
  }
  return [{ start: r.start, end: r.start, text: open }, { start: r.end, end: r.end, text: '</a>' }]
}
