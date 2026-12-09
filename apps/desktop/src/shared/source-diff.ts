interface Hunk { removed: string[]; added: string[] }

/** Keep exact line endings for comparison. Bound memory for large generated stylesheets
 * by displaying the entire affected range as a replacement when necessary. */
export function sourceDiff(before = '', after = ''): Hunk[] {
  if (before === after) return []
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const a = lines(before), b = lines(after)
  let start = 0, end = 0
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end)
  const n = left.length, m = right.length
  if (!n || !m || n * m > 1_000_000) return [{ removed: left, added: right }]

  const width = m + 1, lcs = new Uint32Array((n + 1) * width)
  const at = (i: number, j: number) => lcs[i * width + j]!
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] = left[i] === right[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
    }
  }
  const hunks: Hunk[] = []
  let hunk: Hunk | undefined
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && left[i] === right[j]) { i++; j++; hunk = undefined; continue }
    if (!hunk) { hunk = { removed: [], added: [] }; hunks.push(hunk) }
    if (j === m || (i < n && at(i + 1, j) >= at(i, j + 1))) hunk.removed.push(left[i++]!)
    else hunk.added.push(right[j++]!)
  }
  return hunks
}
