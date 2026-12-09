import { membershipValue } from './routes.js'
import { slideLinkEdits } from './slide-link.js'
import { parseFragment } from 'parse5'
import type { ApplyResult, DeckDocLike, ElementInfo, ElementRef, Op, SlideInfo, SourceRange } from './types.js'
import { attr, children, classes, content, editAttr, editText, effects, escapeText, fragment, inner, invalidHtml, isElement,
  isNotes, isSlide, OpError, range, slice, splice, stepNumber, textContent, unique, validId, validKey,
  validateContent, walk, type Edit, type Element } from './html.js'
import { changeStyle, styleMap } from './css.js'
import { copyAfter, insertChild, removeLine, slideBlocks, slideSeparator } from './layout.js'

export { OpError }

function checkIndex(index: number, maximum: number) {
  if (!Number.isInteger(index) || index < 0 || index > maximum) {
    throw new OpError('out-of-range', `Index ${index} is outside 0..${maximum}`)
  }
}

function oneElement(html: string, parent?: Element) {
  const root = parent ? parseFragment(parent, html, { sourceCodeLocationInfo: true }) : fragment(html)
  const nodes = root.childNodes.filter(n => !('value' in n && /^\s*$/.test(n.value)))
  if (nodes.length !== 1 || !isElement(nodes[0]!)) throw invalidHtml()
  const node = nodes[0]
  if (parent) validateContent(html, root.childNodes, { start: 0, end: html.length }, parent)
  else {
    const r = range(node)
    if (html.slice(0, r.start).trim() || html.slice(r.end).trim() || !node.sourceCodeLocation?.endTag) throw invalidHtml()
  }
  return node
}

function checkKeys(nodes: Iterable<Element>, used = new Set<string>()) {
  for (const node of nodes) {
    const k = attr(node, 'data-k')
    if (k === undefined) continue
    if (!validKey.test(k)) throw new OpError('invalid-id', `Invalid element key "${k}"`)
    if (used.has(k)) throw new OpError('duplicate-key', `Duplicate element key "${k}"`)
    used.add(k)
  }
}

function keysOutside(slide: Element, subtree?: Element) {
  const omitted = new Set(subtree ? walk(subtree) : [])
  const keys = new Set<string>()
  for (const node of walk(slide)) {
    const key = attr(node, 'data-k')
    if (key !== undefined && !omitted.has(node)) keys.add(key)
  }
  return keys
}

function renumberKeys(source: string, root: Element, occupied: Set<string>, suffix = '') {
  const edits: Edit[] = []
  const nodes = [...walk(root)]
  const reserved = new Set([...occupied, ...nodes.flatMap(n => attr(n, 'data-k') ?? [])])
  let rootKey = attr(root, 'data-k')
  for (const node of nodes) {
    const k = attr(node, 'data-k')
    if (k === undefined) continue
    if (!occupied.has(k)) { occupied.add(k); continue }
    const fresh = unique(k + suffix, reserved)
    reserved.add(fresh)
    edits.push(...editAttr(source, node, 'data-k', fresh))
    if (node === root) rootKey = fresh
  }
  const r = range(root)
  const relative = edits.map(e => ({ ...e, start: e.start - r.start, end: e.end - r.start }))
  return { html: splice(slice(source, r), relative), rootKey }
}

function checkStep(step: number | null, end?: number | null, fx?: string | null) {
  if ((step !== null && (!Number.isSafeInteger(step) || step < 1)) ||
      (end != null && (step === null || !Number.isSafeInteger(end) || end <= step)) ||
      (fx != null && (step === null || !effects.has(fx)))) {
    throw new OpError('invalid-step', 'Expected a positive step, a later end step, and a supported effect')
  }
}

// Keep comments in a text leaf. Retain unmodified text nodes on either side of
// the edit, including their character references and original line endings.
function replaceLeafText(source: string, node: Element, text: string) {
  const r = inner(node)
  const nodes = content(node).childNodes.filter(n => 'value' in n)
  const old = nodes.map(n => n.value).join('')
  if (old === text) return slice(source, r)
  let first = 0
  let last = nodes.length
  let left = 0
  let right = text.length
  while (first < last && text.startsWith(nodes[first]!.value, left)) left += nodes[first++]!.value.length
  while (last > first && nodes[last - 1]!.value.length <= right - left && text.endsWith(nodes[last - 1]!.value, right)) {
    right -= nodes[--last]!.value.length
  }
  const replacement = text.slice(left, right)
  const edits: Edit[] = nodes.slice(first, last).map((n, index) =>
    editText(source, node, n, index === 0 ? replacement : ''))
  if (!edits.length) {
    const next = nodes[first]
    const previous = nodes[first - 1]
    if (next) edits.push(editText(source, node, next, replacement + next.value))
    else if (previous) edits.push(editText(source, node, previous, previous.value + replacement))
    else edits.push({ start: r.end, end: r.end, text: escapeText(replacement) })
  }
  return splice(slice(source, r), edits.map(e => ({ ...e, start: e.start - r.start, end: e.end - r.start })))
}

type DocResult = ApplyResult & { doc: DeckDoc }

export class DeckDoc implements DeckDocLike {
  private readonly sections: Element[]
  private readonly blocks: Map<Element, SourceRange>

  private constructor(readonly source: string) {
    this.blocks = slideBlocks(source)
    this.sections = [...this.blocks.keys()]
  }

  static parse(source: string) { return new DeckDoc(source) }

  private section(id: string) {
    const slide = this.sections.find(s => attr(s, 'data-id') === id)
    if (!slide) throw new OpError('unknown-slide', `Unknown slide "${id}"`)
    return slide
  }

  private info(node: Element, index: number): SlideInfo {
    const section = range(node)
    const start = this.blocks.get(node)!.start
    const id = attr(node, 'data-id') ?? ''
    const nodes = [...walk(node)]
    const heading = nodes.find(n => /^h[123]$/.test(n.tagName))
    const notes = children(node).find(isNotes)
    const stepCount = nodes.reduce((max, n) => Math.max(max, stepNumber(attr(n, 'data-s')) ?? 0,
      stepNumber(attr(n, 'data-s-end')) ?? 0), 0)
    const planned = attr(node, 'data-duration-seconds')
    const seconds = planned === undefined ? Number(attr(node, 'data-loop-seconds')) * (1 + stepCount) : Number(planned)
    return { ...(Number.isFinite(seconds) && seconds > 0 && { durationSeconds: seconds }), id, index, title: attr(node, 'data-title') || (heading && textContent(heading).trim()) || id,
      ...(attr(node, 'data-exclude-routes') && { excludedRoutes: attr(node, 'data-exclude-routes')!.split(/\s+/).filter(Boolean) }),
      classes: classes(node).filter(c => c !== 'slide'), hidden: attr(node, 'data-hidden') !== undefined,
      stepCount, notes: notes ? slice(this.source, inner(notes)).trim() : '', range: section,
      ...(start < section.start && { leading: { start, end: section.start } }),
      line: node.sourceCodeLocation!.startLine }
  }

  slides() { return this.sections.map((n, i) => this.info(n, i)) }

  slide(id: string) {
    const index = this.sections.findIndex(s => attr(s, 'data-id') === id)
    return index === -1 ? undefined : this.info(this.sections[index]!, index)
  }

  slideHtml(id: string) { return slice(this.source, range(this.section(id))) }

  private find(slide: Element, ref: ElementRef): Element | undefined {
    if (ref.k !== undefined) return [...walk(slide)].find(n => attr(n, 'data-k') === ref.k)
    if (!ref.path) return undefined
    let node: Element | undefined = slide
    for (const i of ref.path) node = node && children(node)[i]
    return node
  }

  private target(ref: ElementRef) {
    const node = this.find(this.section(ref.slide), ref)
    if (!node) throw new OpError('unknown-element', `Unknown element in slide "${ref.slide}"`)
    return node
  }

  private tree(node: Element, slide: string, path: number[]): ElementInfo {
    const k = attr(node, 'data-k')
    const nested = children(node)
    return {
      ref: k === undefined ? { slide, path } : { slide, path, k }, tag: node.tagName, k,
      step: stepNumber(attr(node, 'data-s')), stepEnd: stepNumber(attr(node, 'data-s-end')), fx: attr(node, 'data-fx'),
      attrs: Object.fromEntries(node.attrs.map(a => [a.prefix ? a.prefix + ':' + a.name : a.name, a.value])),
      style: styleMap(attr(node, 'style') ?? ''), text: textContent(node).replace(/\s+/g, ' ').trim().slice(0, 200),
      leaf: children(content(node)).length === 0, range: range(node),
      children: nested.flatMap((child, i) => !path.length && isNotes(child) ? [] : [this.tree(child, slide, [...path, i])])
    }
  }

  /** Prepare a clipboard fragment in its destination context, preserving authored markup and unique keys. */
  prepareElementPaste(html: string, parent: ElementRef) {
    const element = oneElement(html, this.target(parent))
    return renumberKeys(html, element, keysOutside(this.section(parent.slide)), '-copy').html
  }

  clearRouteLinks(route: string) {
    const edits: Edit[] = []
    for (const slide of this.sections) for (const node of walk(slide)) {
      if (node.tagName === 'a' && attr(node, 'data-route') === route) {
        edits.push(...editAttr(this.source, node, 'data-route', ''))
      }
    }
    return edits.length ? DeckDoc.parse(splice(this.source, edits)) : this
  }

  elements(slideId: string) { return this.tree(this.section(slideId), slideId, []).children }

  element(ref: ElementRef) {
    const slide = this.sections.find(s => attr(s, 'data-id') === ref.slide)
    const node = slide && this.find(slide, ref)
    if (!node) return undefined
    const path = []
    for (let n = node; n !== slide; n = n.parentNode as Element) path.unshift(children(n.parentNode!).indexOf(n))
    return this.tree(node, ref.slide, path)
  }

  private result(edits: Edit[], touched: string[], created?: ApplyResult['created']): DocResult {
    const source = splice(this.source, edits)
    return { doc: DeckDoc.parse(source), touched: source === this.source ? [] : [...new Set(touched)],
      ...(created && { created }) }
  }

  private checkId(id: string, except?: Element) {
    if (!validId.test(id)) throw new OpError('invalid-id', `Invalid slide id "${id}"`)
    if (this.sections.some(s => s !== except && attr(s, 'data-id') === id)) {
      throw new OpError('duplicate-id', `Duplicate slide id "${id}"`)
    }
  }

  private insertSlide(html: string, index: number, id: string) {
    checkIndex(index, this.sections.length)
    const next = this.sections[index]
    const previous = this.sections[index - 1]
    const separator = slideSeparator(this.source, [...this.blocks.values()], index - 1)
    const start = next ? this.blocks.get(next)!.start : previous ? range(previous).end : this.source.length
    const text = next ? html + separator : previous ? separator + html : html
    return this.result([{ start, end: start, text }], [id], { slideId: id })
  }

  private attribute(node: Element, id: string, name: string, value: string | null) {
    const slide = this.section(id)
    if (node === slide && name.toLowerCase() === 'data-id' && value !== id) {
      if (value !== null) this.checkId(value, slide)
      throw new OpError('invalid-id', 'A slide keeps its original id')
    }
    if (node === slide && name.toLowerCase() === 'class' && !value?.split(/[\t\n\r\f ]+/).includes('slide')) throw invalidHtml()
    if (name.toLowerCase() === 'data-k' && value !== null) {
      if (!validKey.test(value)) throw new OpError('invalid-id', `Invalid element key "${value}"`)
      if ([...walk(slide)].some(n => n !== node && attr(n, 'data-k') === value)) {
        throw new OpError('duplicate-key', `Duplicate element key "${value}"`)
      }
    }
    return this.result(editAttr(this.source, node, name, value), [id])
  }

  private checkInner(result: DocResult, ref: ElementRef, old: Element, html: string) {
    const updated = result.doc.find(result.doc.section(ref.slide), ref)
    if (!updated || updated.tagName !== old.tagName || range(updated).start !== range(old).start ||
        slice(result.doc.source, inner(updated)) !== html) throw invalidHtml()
    validateContent(result.doc.source, content(updated).childNodes, inner(updated), updated)
  }

  private putChild(parent: Element, id: string, index: number, html: string) {
    checkIndex(index, children(parent).length)
    const inserted = oneElement(html, parent)
    const content = slice(html, range(inserted))
    checkKeys(walk(inserted), keysOutside(this.section(id)))
    const edit = insertChild(this.source, parent, index, content)
    const result = this.result([edit], [id])
    const newParent = [...walk(result.doc.section(id))].find(n => range(n).start === range(parent).start && n.tagName === parent.tagName)
    const placed = newParent && children(newParent)[index]
    if (!placed || range(placed).start !== edit.start + edit.text.indexOf(content) ||
        slice(result.doc.source, range(placed)) !== content ||
        range(newParent!).end !== range(parent).end + edit.text.length) throw invalidHtml()
    return result
  }

  private moveElement(node: Element, id: string, destination: ElementRef, index: number): DocResult {
    const source = this.source
    const parent = this.target(destination)
    if ([...walk(node)].includes(parent)) throw new OpError('invalid-html', 'Cannot move an element inside itself')
    const siblings = children(parent)
    const previousIndex = siblings.indexOf(node)
    checkIndex(index, siblings.length - (previousIndex >= 0 ? 1 : 0))
    if (previousIndex === index) return this.result([], [])
    const dest = this.section(destination.slide)
    const { html } = renumberKeys(source, node, keysOutside(dest, node))
    const cut = removeLine(source, range(node))
    const removed = this.result([cut], [id]).doc
    const oldStart = range(parent).start
    const newStart = oldStart < cut.start ? oldStart : oldStart - (cut.end - cut.start)
    const receiver = [...walk(removed.section(destination.slide))].find(n => range(n).start === newStart && n.tagName === parent.tagName)
    if (!receiver) throw invalidHtml()
    const result = removed.putChild(receiver, destination.slide, index, html)
    return { doc: result.doc, touched: result.doc.source === source ? [] : [...new Set([id, destination.slide])] }
  }

  private reorderSteps(id: string, order: number[]): DocResult {
    const slide = this.section(id)
    const count = this.slide(id)!.stepCount
    const steps = new Map(order.map((old, i) => [old, i + 1]))
    if (order.length !== count || steps.size !== count || order.some(n => !Number.isInteger(n) || n < 1 || n > count)) {
      throw new OpError('invalid-step', 'Step order must be a permutation of all steps')
    }
    const edits: Edit[] = []
    const mapped = (node: Element, name: string) => {
      const raw = attr(node, name)
      if (raw === undefined) return null
      const old = stepNumber(raw)
      const next = old && steps.get(old)
      if (!next) throw new OpError('invalid-step', 'Cannot reorder malformed step')
      if (next !== old) edits.push(...editAttr(this.source, node, name, String(next)))
      return next
    }
    for (const node of walk(slide)) checkStep(mapped(node, 'data-s'), mapped(node, 'data-s-end'))
    return this.result(edits, [id])
  }

  apply(op: Op): DocResult {
    const source = this.source
    switch (op.type) {
      case 'insertSlide':
      case 'replaceSlide': {
        const node = oneElement(op.html)
        if (!isSlide(node)) throw invalidHtml()
        const old = op.type === 'replaceSlide' ? this.section(op.id) : undefined
        let id = attr(node, 'data-id')
        if (old && id !== undefined && id !== attr(old, 'data-id')) throw new OpError('invalid-id', 'Replacement must retain slide id')
        if (id === undefined) {
          if (old) id = attr(old, 'data-id')!
          else {
            let n = this.sections.length + 1
            while (this.sections.some(s => attr(s, 'data-id') === 'slide-' + n)) n++
            id = 'slide-' + n
          }
        }
        this.checkId(id, old)
        checkKeys(walk(node))
        const r = range(node)
        const html = splice(op.html, [{ start: 0, end: r.start, text: '' },
          ...editAttr(op.html, node, 'data-id', id), { start: r.end, end: op.html.length, text: '' }])
        if (op.type === 'insertSlide') return this.insertSlide(html, op.atIndex, id)
        return this.result([{ ...range(old!), text: html }], [id])
      }
      case 'deleteSlide':
        return this.result([removeLine(source, this.blocks.get(this.section(op.id))!)], [op.id])
      case 'duplicateSlide': {
        const node = this.section(op.id)
        const id = op.newId ?? unique(op.id + '-copy', new Set(this.sections.map(s => attr(s, 'data-id')!)))
        this.checkId(id)
        const html = this.slideHtml(op.id)
        const copy = splice(html, editAttr(html, children(fragment(html))[0]!, 'data-id', id))
        const index = this.sections.indexOf(node)
        const start = range(node).end
        return this.result([{ start, end: start, text: slideSeparator(source, [...this.blocks.values()], index) + copy }], [id], { slideId: id })
      }
      case 'moveSlide': {
        const node = this.section(op.id)
        checkIndex(op.toIndex, this.sections.length - 1)
        const from = this.sections.indexOf(node)
        if (from === op.toIndex) return this.result([], [])
        // Rotate the blocks through their existing positions. Each separator stays
        // in its original slot, including detached comments and uneven blank lines.
        const blocks = [...this.blocks.values()]
        const direction = from < op.toIndex ? 1 : -1
        const edits: Edit[] = []
        for (let i = from; i !== op.toIndex; i += direction) {
          edits.push({ ...blocks[i]!, text: slice(source, blocks[i + direction]!) })
        }
        edits.push({ ...blocks[op.toIndex]!, text: slice(source, blocks[from]!) })
        return this.result(edits, [op.id])
      }
      case 'setSlideHidden':
        return this.result(editAttr(source, this.section(op.id), 'data-hidden', op.hidden ? '' : null, true), [op.id])
      case 'setSlideClasses': {
        const tokens = op.classes.flatMap(c => c.split(/\s+/)).filter(Boolean)
        return this.attribute(this.section(op.id), op.id, 'class', [...new Set(['slide', ...tokens])].join(' '))
      }
      case 'setRouteExcluded': {
        if (!validId.test(op.route)) throw new OpError('invalid-id', 'Invalid route id')
        const slide = this.section(op.id), name = 'data-exclude-routes'
        const value = attr(slide, name)
        if (value === undefined && !op.exclude) return { doc: this, touched: [] }
        const next = membershipValue(value ?? '', op.route, op.exclude)
        return next === value ? { doc: this, touched: [] } : this.attribute(slide, op.id, name, next)
      }
      case 'setSlideAttr':
        return this.attribute(this.section(op.id), op.id, op.name, op.value)
      case 'setNotes': {
        const slide = this.section(op.id)
        const notes = children(slide).find(isNotes)
        if (!op.html.trim()) return this.result(notes ? [removeLine(source, range(notes))] : [], [op.id])
        if (!notes) return this.putChild(slide, op.id, children(slide).length, '<aside class="notes">' + op.html + '</aside>')
        return this.apply({ type: 'setInnerHtml', ref: { slide: op.id, path: [children(slide).indexOf(notes)] }, html: op.html })
      }
      case 'setSlideLink': {
        const node = this.target(op.ref)
        if (isSlide(node)) throw invalidHtml()
        if (op.target !== null) {
          if (!validId.test(op.target)) throw new OpError('invalid-id', 'Invalid link destination')
          this.section(op.target)
        }
        return this.result(slideLinkEdits(source, node, op.target, op.textRange), [op.ref.slide])
      }
      case 'setAttr': return this.attribute(this.target(op.ref), op.ref.slide, op.name, op.value)
      case 'setText':
      case 'setInnerHtml': {
        const node = this.target(op.ref)
        if (op.type === 'setText' && children(content(node)).length) throw new OpError('not-a-leaf', 'setText requires a leaf element')
        const r = inner(node)
        const html = op.type === 'setText' ? replaceLeafText(source, node, op.text) : op.html
        const result = this.result([{ ...r, text: html }], [op.ref.slide])
        this.checkInner(result, op.ref, node, html)
        if (op.type === 'setInnerHtml') checkKeys(walk(result.doc.section(op.ref.slide)))
        return result
      }
      case 'setStyle': {
        const props = Object.entries(op.props)
        if (!props.length) {
          this.target(op.ref)
          return this.result([], [])
        }
        let doc: DeckDoc = this
        for (const [property, value] of props) {
          const node = doc.target(op.ref)
          const css = changeStyle(attr(node, 'style') ?? '', property, value)
          doc = doc.attribute(node, op.ref.slide, 'style', /[^;\s]/.test(css) ? css : null).doc
        }
        return { doc, touched: doc.source === source ? [] : [op.ref.slide] }
      }
      case 'setStep': {
        checkStep(op.step, op.stepEnd, op.fx)
        const node = this.target(op.ref)
        const edits = [
          ...editAttr(source, node, 'data-s', op.step === null ? null : String(op.step)),
          ...editAttr(source, node, 'data-s-end', op.stepEnd == null ? null : String(op.stepEnd)),
          ...editAttr(source, node, 'data-fx', op.fx ?? null),
        ]
        return this.result(edits, [op.ref.slide])
      }
      case 'ensureKey': {
        const node = this.target(op.ref)
        const existing = attr(node, 'data-k')
        const k = existing ?? unique(node.tagName.replace(/[^a-zA-Z0-9-]/g, '-') || 'element', keysOutside(this.section(op.ref.slide)))
        return this.result(editAttr(source, node, 'data-k', k), [op.ref.slide], { k })
      }
      case 'insertElement':
        return this.putChild(this.target(op.parent), op.parent.slide, op.index, op.html)
      case 'removeElement':
      case 'duplicateElement':
      case 'moveElement': {
        const node = this.target(op.ref)
        const id = op.ref.slide
        if (node === this.section(id)) throw new OpError('invalid-html', 'Use a slide operation for the section itself')
        if (!node.sourceCodeLocation?.startTag) throw new OpError('invalid-html', 'The element has no tag in the source')
        if (op.type === 'removeElement') return this.result([removeLine(source, range(node))], [id])
        if (op.type === 'duplicateElement') {
          const { html, rootKey } = renumberKeys(source, node, keysOutside(this.section(id)))
          return this.result([copyAfter(source, node, html)], [id], rootKey === undefined ? undefined : { k: rootKey })
        }
        return this.moveElement(node, id, op.parent, op.index)
      }
      case 'reorderSteps': return this.reorderSteps(op.slide, op.order)
    }
  }
}
