import { children, fragment, inner, isElement, isSlide, range, slice, type Edit, type Element } from './html.js'
import type { SourceRange } from './types.js'

export function removeLine(source: string, r: SourceRange): Edit {
  const before = source.slice(0, r.start)
  const indent = /(?:^|[\r\n])([^\S\r\n]*)$/.exec(before)
  const after = /^[\t ]*(?:\r\n|\r|\n|$)/.exec(source.slice(r.end))
  return indent && after
    ? { start: r.start - indent[1]!.length, end: r.end + after[0].length, text: '' }
    : { ...r, text: '' }
}

function indentation(source: string, at: number) {
  return /(?:^|[\r\n])([\t ]*)$/.exec(source.slice(0, at))?.[1]
}

export function insertChild(source: string, parent: Element, index: number, html: string): Edit {
  const contents = inner(parent)
  const siblings = children(parent)
  const next = siblings[index]
  const newline = /\r\n|\n|\r/.exec(slice(source, contents))?.[0] ?? ''
  if (next) {
    const at = range(next).start
    const indent = indentation(source, at)
    return { start: at, end: at, text: html + (indent === undefined ? '' : newline + indent) }
  }

  const trailing = /(\r\n|\n|\r)[\t ]*$/.exec(slice(source, contents))
  if (trailing) {
    const at = contents.end - trailing[0].length
    const siblingIndent = siblings.map(n => indentation(source, range(n).start)).find(i => i !== undefined)
    const parentIndent = indentation(source, range(parent).start) ?? ''
    return { start: at, end: at, text: trailing[1] + (siblingIndent ?? parentIndent + '  ') + html }
  }
  return { start: contents.end, end: contents.end, text: html }
}

export function copyAfter(source: string, node: Element, copy: string): Edit {
  const { start, end } = range(node)
  const indent = indentation(source, start)
  const newline = /^[\t ]*(\r\n|\n|\r)/.exec(source.slice(end))?.[1]
  return { start: end, end, text: (indent !== undefined && newline ? newline + indent : '') + copy }
}

// A block spans a slide and any immediately preceding comment run. Check the raw
// gap so CRLF counts as one newline and ignored HTML tokens still break the run.
export function slideBlocks(source: string): Map<Element, SourceRange> {
  const blocks = new Map<Element, SourceRange>()
  let comments: SourceRange | undefined
  for (const node of fragment(source).childNodes) {
    if (node.nodeName === '#text') continue
    if (node.nodeName !== '#comment' && !(isElement(node) && isSlide(node))) {
      comments = undefined
      continue
    }
    const r = range(node)
    if (comments && !/^[\t\f ]*(?:\r\n|\n|\r)?[\t\f ]*$/.test(source.slice(comments.end, r.start))) {
      comments = undefined
    }
    const start = comments?.start ?? r.start
    if (node.nodeName === '#comment') {
      comments = { start, end: r.end }
      continue
    }
    if (isElement(node)) blocks.set(node, { start, end: r.end })
    comments = undefined
  }
  return blocks
}

// Reuse a whitespace separator between complete slide blocks.
export function slideSeparator(source: string, slides: SourceRange[], index: number) {
  for (const i of [index, index - 1, ...slides.keys()]) {
    if (i < 0 || i + 1 >= slides.length) continue
    const gap = source.slice(slides[i]!.end, slides[i + 1]!.start)
    if (/^\s*$/.test(gap)) return gap
  }
  return /\r\n|\r|\n/.exec(source)?.[0] ?? '\n'
}
