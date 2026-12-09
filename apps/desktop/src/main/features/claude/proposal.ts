import { movedSlides } from '../../slide-order'
import { createHash, randomUUID } from 'node:crypto'
import { DeckDoc, lintDeck, type Op } from '@slidewright/core'
import { memoryFiles } from '../../dialects/files'
import { sourceDiff } from '../../../shared/source-diff'
import type { Part, Review } from '../../../shared/claude'
import { snapshotFiles, type Workcopy } from './workcopy'

type Files = Map<string, Buffer>
const slides = (files: Files) => DeckDoc.parse(files.get('slides.html')?.toString() ?? '')
const order = (doc: DeckDoc) => doc.slides().map(s => s.id)
const html = (doc: DeckDoc, id: string) => doc.slide(id) ? doc.slideHtml(id) : undefined
const same = (a?: Buffer, b?: Buffer) => a === b || Boolean(a && b && a.equals(b))
const fingerprint = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

function lineCount(before?: Buffer, after?: Buffer) {
  return sourceDiff(before?.toString(), after?.toString())
    .reduce((count, hunk) => count + Math.max(hunk.added.length, hunk.removed.length), 0)
}

export class Proposal {
  readonly version = randomUUID()
  readonly base: DeckDoc
  readonly after: DeckDoc
  readonly moved: Set<string>
  readonly files: string[]
  /** A container whose script and slides both changed must be reviewed as one physical file. */
  private wholeFiles = false

  static async forDialect(work: Workcopy, next: Files) {
    if (!work.dialect || work.dialect.id === 'slidewright') return new Proposal(work, next)
    const projected = new Map(work.base)
    const base = await work.dialect.open(memoryFiles(projected), { path: work.dir })
    const after = await work.dialect.open(memoryFiles(next), { path: work.dir })
    const beforeDoc = DeckDoc.parse(await base.slides.read())
    const afterDoc = DeckDoc.parse(await after.slides.read())
    await base.slides.write(afterDoc.source)
    const mapped = [...projected.keys()].filter(p => !same(work.base.get(p), projected.get(p)))
    const proposal = new Proposal(work, next, beforeDoc, afterDoc, mapped.every(p => same(projected.get(p), next.get(p))) ? mapped : [])
    proposal.wholeFiles = mapped.some(p => !same(projected.get(p), next.get(p)))
    return proposal
  }

  constructor(readonly work: Workcopy, readonly next: Files, base = slides(work.base), after = slides(next), mapped = ['slides.html']) {
    this.base = base
    this.after = after
    this.moved = movedSlides(order(this.base), order(this.after))
    this.files = [...new Set([...work.base.keys(), ...next.keys()])].filter(path =>
      !mapped.includes(path) && !same(work.base.get(path), next.get(path)))
  }

  review(liveFiles: Files, live = slides(liveFiles)): Review {
    const baseOrder = order(this.base), nextOrder = order(this.after), liveOrder = order(live)
    const parts: Part[] = []
    const previews = new Set<string>()
    for (const id of new Set([...nextOrder, ...baseOrder])) {
      const base = html(this.base, id), after = html(this.after, id), before = html(live, id)
      const moved = this.moved.has(id)
      if (this.files.length || liveOrder.indexOf(id) !== nextOrder.indexOf(id)) previews.add(id)
      if (this.wholeFiles || (base === after && !moved)) continue
      previews.add(id)
      const description = !base ? 'Added' : !after ? 'Removed' : moved ? (base === after ? 'Moved' : 'Edited and moved') : 'Edited'
      const relativeOrder = (ids: string[]) => ids.filter(x => x !== id && liveOrder.includes(x) && baseOrder.includes(x))
      const anchors = (ids: string[]) => relativeOrder(ids.slice(0, ids.indexOf(id))).join(' ')
      const orderConflict = moved && before && anchors(liveOrder) !== anchors(baseOrder)
      const conflict = before !== base || orderConflict ? fingerprint(JSON.stringify([before, moved && anchors(liveOrder)])) : undefined
      parts.push({ key: 'slide/' + id, slide: id, title: this.after.slide(id)?.title ?? this.base.slide(id)!.title,
        description, before, after, conflict })
    }
    for (const path of this.files) {
      const base = this.work.base.get(path), after = this.next.get(path), before = liveFiles.get(path)
      const asset = path.startsWith('assets/') || !/\.(css|js|html|json)$/.test(path)
      const detail = asset ? (after ? after.length + ' bytes' : 'Removed') : lineCount(base, after) + ' lines changed'
      parts.push({ key: 'file/' + path, title: path, description: detail,
        before: asset ? undefined : before?.toString(), after: asset ? undefined : after?.toString(),
        conflict: same(before, base) ? undefined : (before ? fingerprint(before) : 'absent') })
    }
    return { id: this.work.id, version: this.version, parts, previews: [...previews] }
  }

  async plan(live: Files, keys: string[], overrides: Record<string, string>) {
    const foreign = this.work.dialect?.id !== 'slidewright' && this.work.dialect
    let doc = foreign ? DeckDoc.parse(await (await foreign.open(memoryFiles(live), { path: this.work.dir })).slides.read()) : slides(live)
    const review = this.review(live, doc)
    const selected = review.parts.filter(p => keys.includes(p.key))
    if (selected.some(p => p.conflict && overrides[p.key] !== p.conflict)) return { review }
    const apply = (op: Op) => { doc = doc.apply(op).doc }
    const changes = new Map<string, Buffer | undefined>()
    const position = new Set<string>()
    for (const part of selected) {
      const id = part.slide
      if (!id) { changes.set(part.title, this.next.get(part.title)); continue }
      if (!part.after) {
        if (doc.slide(id)) apply({ type: 'deleteSlide', id })
      } else {
        if (!doc.slide(id) || this.moved.has(id) || !this.base.slide(id)) position.add(id)
        if (doc.slide(id) && part.before !== part.after) apply({ type: 'replaceSlide', id, html: part.after })
      }
    }
    // Place from the end: the next surviving anchor is already at its final position.
    let anchor: string | undefined
    for (const id of order(this.after).reverse()) {
      if (position.has(id)) {
        const others = order(doc).filter(x => x !== id)
        const at = anchor ? others.indexOf(anchor) : others.length
        if (!doc.slide(id)) apply({ type: 'insertSlide', html: this.after.slideHtml(id), atIndex: at })
        else if (doc.slide(id)!.index !== at) apply({ type: 'moveSlide', id, toIndex: at })
      }
      if (doc.slide(id)) anchor = id
    }
    const merged = new Map(live)

    for (const [path, bytes] of changes) { if (bytes) merged.set(path, bytes); else merged.delete(path) }
    let issues
    if (foreign) {
      const adapter = await foreign.open(memoryFiles(merged), { path: this.work.dir })
      if (!this.wholeFiles && doc.source !== await adapter.slides.read()) await adapter.slides.write(doc.source)
      doc = DeckDoc.parse(await adapter.slides.read())
      issues = await adapter.lint?.(doc.source) ?? []
    } else {
      merged.set('slides.html', Buffer.from(doc.source))
      issues = await lintDeck(snapshotFiles(merged))
    }
    const errors = issues.filter(i => i.severity === 'error')
    if (errors.length) throw new Error('The selected changes need attention. ' + errors.map(i => i.message).join('. '))
    return { doc, changes }
  }
}
