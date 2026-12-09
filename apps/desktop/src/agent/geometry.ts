export interface Point { x: number; y: number }
export interface Rect extends Point { width: number; height: number }
export const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type Handle = typeof handles[number]

export function designRect(rect: Rect, stage: Rect, scale: number): Rect {
  return { x: (rect.x - stage.x) / scale, y: (rect.y - stage.y) / scale,
    width: rect.width / scale, height: rect.height / scale }
}

function anchors(start: number, size: number) { return [start, start + size / 2, start + size] }

function snapAxis(start: number, size: number, delta: number, targets: number[], threshold: number) {
  let best = Infinity
  let guide: number | undefined
  for (const anchor of anchors(start + delta, size)) {
    for (const target of targets) {
      const distance = target - anchor
      if (Math.abs(distance) <= threshold && Math.abs(distance) < Math.abs(best)) {
        best = distance
        guide = target
      }
    }
  }
  return { delta: guide === undefined ? delta : delta + best, guide }
}

export function snapMove(rect: Rect, delta: Point, targets: Rect[], constrain: boolean, scale = 1, suspended = false) {
  const lockX = constrain && Math.abs(delta.y) > Math.abs(delta.x)
  const lockY = constrain && !lockX
  const x = lockX ? { delta: 0, guide: undefined } :
    snapAxis(rect.x, rect.width, delta.x, targets.flatMap(r => anchors(r.x, r.width)), suspended ? -1 : 6 / scale)
  const y = lockY ? { delta: 0, guide: undefined } :
    snapAxis(rect.y, rect.height, delta.y, targets.flatMap(r => anchors(r.y, r.height)), suspended ? -1 : 6 / scale)
  return { x: x.delta, y: y.delta, guideX: x.guide, guideY: y.guide }
}

export function resizeRect(rect: Rect, handle: Handle, delta: Point, keepAspect: boolean): Rect {
  const west = handle.includes('w'), north = handle.includes('n')
  const horizontal = west || handle.includes('e'), vertical = north || handle.includes('s')
  let width = Math.max(1, rect.width + (horizontal ? delta.x * (west ? -1 : 1) : 0))
  let height = Math.max(1, rect.height + (vertical ? delta.y * (north ? -1 : 1) : 0))
  if (keepAspect && rect.width > 0 && rect.height > 0) {
    const ratio = rect.width / rect.height
    if (horizontal && (!vertical || Math.abs(width - rect.width) >= Math.abs(height - rect.height) * ratio)) {
      width = Math.max(width, ratio)
      height = width / ratio
    } else {
      height = Math.max(height, 1 / ratio)
      width = height * ratio
    }
  }
  return { width, height, x: rect.x + (west ? rect.width - width : 0),
    y: rect.y + (north ? rect.height - height : 0) }
}

export function bounds(rects: Rect[]): Rect {
  const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y))
  return { x, y, width: Math.max(...rects.map(r => r.x + r.width)) - x,
    height: Math.max(...rects.map(r => r.y + r.height)) - y }
}

export function touches(a: Rect, b: Rect) {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
}

/** Only moving anchors participate. A centre travels half as far as the dragged edge. */
export function snapResize(original: Rect, handle: Handle, delta: Point, targets: Rect[], aspect: boolean, scale: number, suspended: boolean) {
  const raw = resizeRect(original, handle, delta, aspect)
  const candidates: { rect: Rect; axis: 'x' | 'y'; guide: number; distance: number }[] = []
  for (const axis of ['x', 'y'] as const) {
    const horizontal = axis === 'x'
    const backward = handle.includes(horizontal ? 'w' : 'n')
    if (suspended || (!backward && !handle.includes(horizontal ? 'e' : 's'))) continue
    const size = horizontal ? 'width' : 'height'
    for (const fraction of [0.5, backward ? 0 : 1]) {
      const pos = raw[axis] + raw[size] * fraction
      for (const target of targets.flatMap(t => anchors(t[axis], t[size]))) {
        const distance = Math.abs(pos - target)
        if (distance * scale > 6) continue
        const dim = raw[size] + (target - pos) / (fraction - Number(backward))
        if (dim < 1) continue
        const adjusted = (dim - original[size]) * (backward ? -1 : 1)
        const edge = (horizontal ? backward ? 'w' : 'e' : backward ? 'n' : 's')
        const next = resizeRect(original, edge, { x: adjusted, y: adjusted }, aspect)
        const rect = { width: next.width, height: next.height,
          x: original.x + (handle.includes('w') ? original.width - next.width : 0),
          y: original.y + (handle.includes('n') ? original.height - next.height : 0) }
        candidates.push({ rect, axis, guide: target, distance })
      }
    }
  }
  candidates.sort((a, b) => a.distance - b.distance)
  const result = { rect: { ...raw }, guideX: undefined as number | undefined, guideY: undefined as number | undefined }
  if (aspect && candidates[0]) result.rect = candidates[0].rect
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'width' : 'height'
    const match = candidates.find(c => c.axis === axis && (!aspect || Math.abs(c.rect[size] - result.rect[size]) < .001))
    if (!match) continue
    result.rect[axis] = match.rect[axis]
    result.rect[size] = match.rect[size]
    result[axis === 'x' ? 'guideX' : 'guideY'] = match.guide
  }
  return result
}

export const alignments = ['left', 'centre', 'right', 'top', 'middle', 'bottom', 'horizontal', 'vertical'] as const
export type Alignment = typeof alignments[number]

/** Return displacements in input order. Distribution equalises the gaps between boxes. */
export function arrange(rects: Rect[], slide: Rect, alignment: Alignment): Point[] {
  const horizontal = ['left', 'centre', 'right', 'horizontal'].includes(alignment)
  const axis = horizontal ? 'x' : 'y', size = horizontal ? 'width' : 'height'
  const frame = rects.length === 1 ? slide : bounds(rects)
  const shifts = rects.map(() => ({ x: 0, y: 0 }))
  if (alignment === 'vertical' || alignment === 'horizontal') {
    if (rects.length < 3) return shifts
    const order = rects.map((rect, index) => ({ rect, index })).sort((a, b) => a.rect[axis] - b.rect[axis])
    const first = order[0]!.rect, last = order.at(-1)!.rect
    const gap = (last[axis] + last[size] - first[axis] - rects.reduce((sum, r) => sum + r[size], 0)) / (rects.length - 1)
    let pos = first[axis]
    for (const { rect, index } of order) {
      shifts[index]![axis] = pos - rect[axis]
      pos += rect[size] + gap
    }
  } else {
    const fraction = ['right', 'bottom'].includes(alignment) ? 1 : ['centre', 'middle'].includes(alignment) ? .5 : 0
    rects.forEach((r, i) => { shifts[i]![axis] = frame[axis] - r[axis] + (frame[size] - r[size]) * fraction })
  }
  return shifts
}
