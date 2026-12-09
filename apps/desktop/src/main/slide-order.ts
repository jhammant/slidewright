// The longest increasing subsequence of original positions is the set which can stay
// in place. Inserting or removing a neighbour does not make a slide a move.
export function movedSlides(before: string[], after: string[]) {
  const positions = new Map(before.map((id, i) => [id, i]))
  const common = after.filter(id => positions.has(id))
  const tails: number[] = []
  const parents: number[] = []
  const at = (i: number) => positions.get(common[i]!)!
  for (let i = 0; i < common.length; i++) {
    let lo = 0, hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (at(tails[mid]!) < at(i)) lo = mid + 1
      else hi = mid
    }
    parents[i] = tails[lo - 1] ?? -1
    tails[lo] = i
  }
  const moved = new Set(common)
  for (let i = tails.at(-1) ?? -1; i >= 0; i = parents[i]!) moved.delete(common[i]!)
  return moved
}
