import { basename, isAbsolute } from 'node:path'
import type { RecentDeck } from '../shared/shell'

export function readRecent(raw: unknown): RecentDeck[] {
  if (!Array.isArray(raw)) return []
  const result: RecentDeck[] = []
  for (const item of raw) {
    const path = typeof item === 'string' ? item : item?.path
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || result.some(d => d.path === path)) continue
    result.push({ path, title: typeof item.title === 'string' ? item.title : basename(path),
      opened: Number.isSafeInteger(item.opened) && item.opened > 0 && item.opened <= 8.64e15 ? item.opened : 0,
      thumbnail: typeof item.thumbnail === 'string' && /^[a-z][a-z0-9-]*\.[a-f0-9]{64}\.png$/.test(item.thumbnail) ? item.thumbnail : undefined })
    if (result.length === 12) break
  }
  return result
}
export function remember(recent: RecentDeck[], path: string, title: string, opened = Date.now()) {
  return [{ ...recent.find(d => d.path === path), path, title, opened }, ...recent.filter(d => d.path !== path)].slice(0, 12)
}
