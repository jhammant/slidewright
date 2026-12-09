import { z } from 'zod'
import { onRoute, type SlideInfo } from '@slidewright/core'
import { defaultOptions, type ExportOptions } from '../../../shared/export'

export const optionSchema = z.object({
  route: z.string().optional(), format: z.enum(['pdf', 'html', 'png', 'pptx']), includeHidden: z.boolean(), builds: z.boolean(), notesPages: z.boolean(),
  speakerNotes: z.boolean().default(true), pageRange: z.string(), stripNotes: z.boolean(), present: z.boolean(), scale: z.union([z.literal(1), z.literal(2)])
})

export function savedOptions(value: unknown): ExportOptions {
  const saved = optionSchema.partial().safeParse(value)
  return saved.success ? { ...defaultOptions, ...saved.data } : { ...defaultOptions }
}

export interface ExportPage { id: string; step: number | null; notes: boolean }

function ranges(input: string, total: number) {
  if (!input.trim()) return [[1, total] as const]
  const parts = input.split(',').map(part => {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part.trim())
    const first = Number(match?.[1])
    const last = Number(match?.[2] ?? first)
    if (!match || first < 1 || first > last || last > total) {
      throw new Error(`Enter a page range between 1 and ${total}, such as 1-3, 5.`)
    }
    return [first, last] as const
  })
  // Print in deck order; overlapping ranges select a page only once.
  const merged: [number, number][] = []
  for (const [first, last] of parts.sort((a, b) => a[0] - b[0])) {
    const previous = merged.at(-1)
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last)
    else merged.push([first, last])
  }
  return merged
}

export function pagePlan(slides: Pick<SlideInfo, 'id' | 'hidden' | 'excludedRoutes' | 'stepCount'>[], options: ExportOptions): ExportPage[] {
  const pdf = options.format === 'pdf'
  const builds = (pdf || options.format === 'pptx') && options.builds
  const notes = pdf && options.notesPages
  const selected = slides.filter(slide => onRoute(slide, options.route) || (pdf && options.includeHidden && !options.route))
  if (!selected.length) throw new Error('There are no slides to export with these options.')
  const total = selected.reduce((sum, s) => sum + 1 + (builds ? s.stepCount : 0) + Number(notes), 0)
  if (builds && (!Number.isSafeInteger(total) || total > 10000)) {
    throw new Error('Too many build pages to render. Check the step numbers or export without builds.')
  }
  const pages: ExportPage[] = []
  for (const slide of selected) {
    if (builds) {
      for (let step = 0; step <= slide.stepCount; step++) pages.push({ id: slide.id, step, notes: false })
    } else pages.push({ id: slide.id, step: null, notes: false })
    if (notes) pages.push({ id: slide.id, step: null, notes: true })
  }
  return pages
}

export function selectPages(pages: ExportPage[], input: string) {
  const intervals = ranges(input, pages.length)
  return {
    pageRanges: input.trim() ? intervals.map(([a, b]) => a === b ? String(a) : a + '-' + b).join(',') : '',
    selected: intervals.flatMap(([first, last]) => pages.slice(first - 1, last))
  }
}

export function pngName(index: number, total: number, id: string) {
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error('Invalid slide ID for PNG export.')
  return String(index + 1).padStart(Math.max(2, String(total).length), '0') + '-' + id + '.png'
}

export function overflowWarnings(ids: string[], slides: Pick<SlideInfo, 'id' | 'title'>[]) {
  const affected = new Set(ids)
  return slides.filter(slide => affected.has(slide.id)).map(slide => `Content extends beyond the slide: ${slide.title} [${slide.id}]`)
}

export function verifyPdf(pdf: Buffer, expected: number) {
  const actual = pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length ?? 0
  if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) || actual !== expected) {
    throw new Error(`PDF verification failed. Expected ${expected} pages, found ${actual}.`)
  }
}
