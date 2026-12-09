import type { DeckManifest } from '@slidewright/core'

export interface ImportIssue { slide?: number; message: string }
export type ImportAsset = { name: string; source: string } | { name: string; bytes: Uint8Array }
export interface ImportedDeck {
  manifest: DeckManifest
  slidesHtml: string
  deckCss: string
  assets: ImportAsset[]
  report: ImportIssue[]
}
export function emptyDeck(title: string): ImportedDeck {
  return { manifest: { format: 'slidewright/1', title, size: { width: 1920, height: 1080 }, theme: 'default' },
    slidesHtml: '', deckCss: '', assets: [], report: [] }
}
export function escape(value: string) {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')
}
export function section(number: number, title: string, body: string, notes: string, classes = '', attrs = '') {
  const aside = notes.trim() ? '\n<aside class="notes">' + notes.trim() + '</aside>' : ''
  return `<section class="slide${classes}" data-id="slide-${number}" data-title="${escape(title)}"${attrs}>\n${body.trim()}${aside}\n</section>\n`
}
export function imageExtension(path: string) {
  return /\.(png|jpe?g|gif|webp|bmp|tiff?|svg|avif)$/i.exec(path)?.[1]?.toLowerCase()
}

export function formatImportReport(issues: ImportIssue[]): string[] {
  const groups = new Map<string, Set<number>>()
  for (const { message, slide } of issues) {
    const slides = groups.get(message) ?? new Set<number>()
    if (slide !== undefined) slides.add(slide)
    groups.set(message, slides)
  }
  return Array.from(groups, ([message, slides]) => {
    if (!slides.size) return message
    return (slides.size === 1 ? 'Slide ' : 'Slides ') + [...slides].sort((a, b) => a - b).join(', ') + ': ' + message
  })
}
