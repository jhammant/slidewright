import type { PresenterCommand } from '../../../shared/presentation'

export interface SlideLink { label: string; command: PresenterCommand }

/** The slide links and route switches on one slide, as Presenter buttons, so the presenter need not reach for the Stage. */
export function slideLinks(html: string | undefined): SlideLink[] {
  if (!html) return []
  const doc = new DOMParser().parseFromString('<body>' + html, 'text/html')
  const links: SlideLink[] = []
  for (const a of doc.body.querySelectorAll<HTMLAnchorElement>('a[href^="#"], [data-route]')) {
    const label = (a.textContent ?? '').replace(/\s+/g, ' ').trim() || a.getAttribute('aria-label') || 'Link'
    const route = a.getAttribute('data-route')
    if (route !== null) { links.push({ label, command: { type: 'route', id: route } }); continue }
    const target = decodeURIComponent(a.getAttribute('href')!.slice(1))
    if (target === '@back') { links.push({ label, command: { type: 'back' } }); continue }
    const [id, step] = target.split('/')
    if (!id) continue
    const n = step === undefined ? undefined : Number(step)
    links.push({ label, command: { type: 'goto', id, ...(Number.isSafeInteger(n) ? { step: n } : {}) } })
  }
  return links
}
