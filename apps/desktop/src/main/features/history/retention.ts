interface Entry {
  time: number
  name?: string
  files: Record<string, string>
}
const hour = 3_600_000
const day = 24 * hour

/** Return newest first. Shared blobs count only once against the byte budget. */
export function retain<T extends Entry>(entries: T[], sizes: ReadonlyMap<string, number>, now: number,
  maxCount = 300, maxBytes = 100 * 1024 * 1024): T[] {
  const buckets = new Set<string>()
  const kept = [...entries].sort((a, b) => b.time - a.time).filter(entry => {
    if (now - entry.time <= day) return true
    const unit = now - entry.time <= 7 * day ? hour : day
    const key = unit + '/' + Math.floor(entry.time / unit)
    const newest = !buckets.has(key)
    buckets.add(key)
    return newest || !!entry.name
  })
  const refs = new Map<string, number>()
  let bytes = 0
  for (const entry of kept) for (const hash of new Set(Object.values(entry.files))) {
    if (!refs.has(hash)) bytes += sizes.get(hash)!
    refs.set(hash, (refs.get(hash) ?? 0) + 1)
  }
  for (let i = kept.length - 1; i >= 0 && (kept.length > maxCount || bytes > maxBytes); i--) {
    const entry = kept[i]!
    if (entry.name) continue
    kept.splice(i, 1)
    for (const hash of new Set(Object.values(entry.files))) {
      const remaining = refs.get(hash)! - 1
      refs.set(hash, remaining)
      if (!remaining) bytes -= sizes.get(hash)!
    }
  }
  if (kept.length > maxCount || bytes > maxBytes) throw new Error('Version history is full. Delete a named version to make room.')
  return kept
}
