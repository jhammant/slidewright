import { DeckDoc, lintDeck } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { z } from 'zod'
import type { Scope, SlideView } from '../../../shared/claude'
import { atomicWrite, confined } from '../../files'
import type { DeckSession } from '../../session'
import { contactSheet, renderSlides } from './preview'
import type { Workcopy } from './workcopy'

export const slideId = z.string().regex(/^[a-z][a-z0-9-]*$/)
export const renderInput = z.strictObject({ ids: z.array(slideId).min(1) })
export type Rendered = { file: string; bytes: Buffer; overflow?: boolean }
export type Report = { slide?: string; message: string; severity: 'error' | 'warning' }

export async function scopeImages(deck: DeckSession, work: Workcopy, doc: DeckDoc, scope: Scope, signal: AbortSignal, view?: SlideView) {
  const ids = scope.kind === 'deck' ? doc.slides().map(s => s.id) : scope.kind === 'element' ? [scope.ref.slide] : scope.ids.slice(0, 8)
  const shots = await renderSlides(deck, work, ids.filter(id => slideId.safeParse(id).success), signal, view, scope.kind === 'deck')
  if (scope.kind === 'deck' && shots.length) return [await contactSheet(shots, signal)]
  return shots.map(s => ({ ...s, file: 'shots/' + s.file, html: doc.slideHtml(s.file.slice(0, -4)) }))
}

export async function inspectSlides(deck: DeckSession, work: Workcopy, ids: string[], signal: AbortSignal, includeLintSlides = false) {
  const files = nodeFiles(work.dir)
  // Keep partially edited native manifests lintable so the repair turn can fix them.
  const native = deck.dialect.id === 'slidewright'
  const adapter = native ? undefined : await deck.openCopy(files, work.dir)
  const source = adapter ? await adapter.slides.read() : await files.exists('slides.html') ? await files.read('slides.html') : ''
  const doc = DeckDoc.parse(source)
  const issues: Report[] = (adapter ? await adapter.lint?.(source) ?? [] : await lintDeck(files)).map(({ slide, severity, message }) => ({ slide, severity, message }))
  const lintIds = includeLintSlides ? issues.flatMap(i => i.slide && i.severity === 'error' ? [i.slide] : []) : []
  const available = [...new Set([...ids, ...lintIds])].filter(id => slideId.safeParse(id).success && doc.slide(id))
  for (const id of ids) if (!doc.slide(id)) issues.push({ slide: id, severity: 'error', message: 'Slide is missing or no longer parses.' })
  let images: Rendered[] = []
  try {
    images = await renderSlides(deck, work, available, signal)
    for (const img of images) if (img.overflow) issues.push({ slide: img.file.slice(0, -4), severity: 'error', message: 'Content overflows the slide.' })
  } catch (error) {
    signal.throwIfAborted()
    issues.push({ severity: 'error', message: 'Could not render slides. ' + (error as Error).message })
  }
  return { images, issues: issues.filter(issue => !issue.slide || ids.includes(issue.slide)), allIssues: issues }
}

// A completed request disappears only after all images and the report have been published.
export async function watchShots(dir: string, render: (ids: string[]) => Promise<{ images: Rendered[]; issues: Report[] }>) {
  const folder = await confined(dir, 'shots')
  await mkdir(folder, { recursive: true })
  const request = await confined(dir, 'shots/REQUEST')
  let pending = Promise.resolve()
  const handle = async () => {
    let ids: string[] = []
    try {
      const text = await readFile(await confined(dir, 'shots/REQUEST'), 'utf8')
      ids = renderInput.parse({ ids: text.trim().split(/\s+/) }).ids
      const { images, issues } = await render(ids)
      for (const img of images) await atomicWrite(dir, 'shots/' + img.file, img.bytes)
      await atomicWrite(dir, 'shots/report.json', JSON.stringify({ ids, issues }))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      await atomicWrite(dir, 'shots/report.json', JSON.stringify({ ids, error: (error as Error).message }))
    }
    await rm(request, { force: true })
  }
  // Poll one sentinel while the CLI is running. A new request can be created
  // immediately after acknowledgement, inside a filesystem watcher's debounce window.
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  let failure: unknown
  const poll = () => {
    if (stopped) return
    pending = handle().catch(error => { failure = error }).finally(() => {
      if (!stopped && !failure) timer = setTimeout(poll, 100)
    })
  }
  poll()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await pending
    if (failure) throw failure
    // A final Write tool call may finish just before the next poll.
    await handle()
  }
}
