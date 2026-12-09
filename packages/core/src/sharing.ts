import { parse } from 'parse5'
import { attr, children, content, editAttr, fragment, isElement, isNotes, range, splice, type Edit, type Element, type Node } from './html.js'

/** Plain text for presenter displays, including paragraphs and list markers. */
export function readableNotes(html: string) {
  function visit(node: Node): string {
    if ('value' in node) return node.value
    if (!isElement(node) || ['script', 'style', 'template'].includes(node.tagName)) return ''
    const text = node.childNodes.map(visit).join('')
    if (node.tagName === 'br') return '\n'
    if (node.tagName === 'li') return '- ' + text.trim() + '\n'
    return ['p', 'div'].includes(node.tagName) ? text.trim() + '\n' : text
  }
  return fragment(html).childNodes.map(visit).filter(s => s.trim()).join('').trim()
}

/** Prepare an in-memory single-file export for a CSP-protected audience page. Camera elements stay still. */
export function audienceDocument(html: string, nonce: string, controls: string) {
  const doc = parse(html, { sourceCodeLocationInfo: true })
  const edits: Edit[] = []
  function visit(node: Element, insideSlide: boolean) {
    if (isNotes(node) || (node.tagName === 'section' &&
        (attr(node, 'data-hidden') !== undefined || attr(node, 'data-visibility') === 'hidden'))) {
      edits.push({ ...range(node), text: '' })
      return
    }
    if (node.tagName === 'script' && !insideSlide && (!attr(node, 'src') || attr(node, 'src')!.startsWith('data:'))) {
      edits.push(...editAttr(html, node, 'nonce', nonce))
    }
    // Audience phones show camera elements as their still shape, never the phone's own camera.
    if (node.tagName === 'html' && node.sourceCodeLocation?.startTag) edits.push(...editAttr(html, node, 'data-cameras', 'off'))
    if (node.tagName === 'body') {
      const end = node.sourceCodeLocation?.endTag?.startOffset ?? html.length
      edits.push({ start: end, end, text: controls })
    }
    for (const child of children(content(node))) visit(child, insideSlide || node.tagName === 'section')
  }
  for (const root of children(doc)) visit(root, false)
  return splice(html, edits)
}
