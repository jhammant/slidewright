import { parseFragment } from 'parse5'
import { attr, isElement, isSlide, validateContent } from './html.js'
import { lintSlides } from './lint.js'
import type { LintIssue } from './types.js'

/** Validate an editor replacement before the HTML parser's error recovery can hide a mistake. */
export function lintSlideSource(source: string, id: string): LintIssue[] {
  const issues: LintIssue[] = []
  const error = (message: string, line = 1) => issues.push({ severity: 'error', code: 'slide-source', file: 'slides.html', slide: id, line, message })
  const root = parseFragment(source, { sourceCodeLocationInfo: true,
    onParseError: e => { error(e.code.replaceAll('-', ' '), e.startLine) } })
  const nodes = root.childNodes.filter(n => !('value' in n && !n.value.trim()))
  const slide = nodes[0]
  if (nodes.length !== 1 || !slide || !isElement(slide) || !isSlide(slide)) {
    error('Enter exactly one slide section.')
  } else {
    if (attr(slide, 'data-id') !== id) error('The slide must keep its data-id "' + id + '".')
    try {
      validateContent(source, root.childNodes, { start: 0, end: source.length }, undefined, true)
    } catch { error('Check for an unclosed, misplaced or unmatched HTML tag.') }
  }
  // Only the deck-wide lint pass knows which slide precedes this one.
  return [...issues, ...lintSlides(source).filter(issue => issue.code !== 'morph-no-shared-keys')]
}
