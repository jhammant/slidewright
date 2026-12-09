import { movedSlides } from '../../slide-order'
import { createHash } from 'node:crypto'
import type { DeckDoc, Op, SlideInfo } from '@slidewright/core'
import type { VersionInfo, VersionSlide } from '../../../shared/history'

export interface SlideStamp { id: string; title: string; hash: string }
export function stampSlides(doc: DeckDoc, slides: SlideInfo[]): SlideStamp[] {
  return slides.map(({ id, title, notes }) => ({ id, title,
    hash: createHash('sha256').update(doc.slideHtml(id)).update('\0').update(notes).digest('hex') }))
}

/** Describe the changes from then to now. Inserting one slide does not change its neighbours. */
export function compareSlides(then: SlideStamp[], now: SlideStamp[]): VersionSlide[] {
  const current = new Map(now.map(s => [s.id, s]))
  const oldIds = new Set(then.map(s => s.id))
  const moved = movedSlides(then.map(s => s.id), now.map(s => s.id))
  const slides = then.map(({ id, title, hash }): VersionSlide => {
    const live = current.get(id)
    const status = !live ? 'removed' : moved.has(id) || live.hash !== hash ? 'changed' : 'unchanged'
    return { id, title, status }
  })
  return slides.concat(now.filter(s => !oldIds.has(s.id)).map(({ id, title }) => ({ id, title, status: 'added' })))
}
export function summary(slides: VersionSlide[]): VersionInfo['summary'] {
  const counts = { changed: 0, added: 0, removed: 0 }
  for (const slide of slides) if (slide.status !== 'unchanged') counts[slide.status]++
  return counts
}
export function restoreSlideOps(old: DeckDoc, live: DeckDoc, id: string): Op[] {
  const slide = old.slide(id)
  if (!slide) throw new Error('This slide is absent from the selected version.')
  const html = old.slideHtml(id)
  const current = live.slide(id)
  if (!current) return [{ type: 'insertSlide', html, atIndex: Math.min(slide.index, live.slides().length) }]
  const ops: Op[] = [{ type: 'replaceSlide', id, html }]
  const toIndex = Math.min(slide.index, live.slides().length - 1)
  if (current.index !== toIndex) ops.push({ type: 'moveSlide', id, toIndex })
  return ops
}
