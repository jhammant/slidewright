import type { ElementInfo, Op } from '@slidewright/core'

/**
 * Choosing a device in the Format panel resizes the element. data-sw-unframed keeps the inline values it
 * replaced, as "name:value" pairs separated by semicolons (an empty value means there was none), so
 * choosing None puts the element back even after other edits.
 */
export const unframedAttr = 'data-sw-unframed'

/** @returns property name to its value before the frame, '' where there was none. */
export function unframedStyle(value: string | null | undefined): Record<string, string> {
  if (!value) return {}
  return Object.fromEntries(value.split(';').flatMap(pair => {
    const colon = pair.indexOf(':')
    const name = pair.slice(0, colon).trim()
    return colon > 0 && /^[a-z-]+$/.test(name) ? [[name, pair.slice(colon + 1).trim()]] : []
  }))
}

export interface FrameBox { frame: string; width: number; height: number; offset: { x: number; y: number } }

/** One edit that puts an element in a device frame at the measured size, a picture filling the screen. */
export function frameOps(el: ElementInfo, box: FrameBox, mode: 'translate' | 'left-top' = 'translate'): Op[] {
  const { ref } = el
  const position: Record<string, string> = mode === 'left-top'
    ? { left: Math.round(box.offset.x) + 'px', top: Math.round(box.offset.y) + 'px' }
    : { translate: box.offset.x + 'px ' + box.offset.y + 'px' }
  const props: Record<string, string> = { width: box.width + 'px', height: box.height + 'px', ...position,
    ...((el.tag === 'img' || el.tag === 'video') && { 'object-fit': 'cover' }) }
  const ops: Op[] = ref.k ? [] : [{ type: 'ensureKey', ref }]
  ops.push({ type: 'setAttr', ref, name: 'data-frame', value: box.frame })
  if (!Object.hasOwn(el.attrs, unframedAttr)) {
    ops.push({ type: 'setAttr', ref, name: unframedAttr, value: Object.keys(props).map(name => name + ':' + (el.style[name] ?? '')).join(';') })
  }
  // Frames go on pictures, video, blocks and embeds, never on text runs, so no inline box is involved.
  ops.push({ type: 'setStyle', ref, props })
  return ops
}

/** One edit that takes the frame off and, when the panel put it on, restores the size, fit and place from before. */
export function unframeOps(el: ElementInfo): Op[] {
  const { ref } = el
  const ops: Op[] = ref.k ? [] : [{ type: 'ensureKey', ref }]
  ops.push({ type: 'setAttr', ref, name: 'data-frame', value: null })
  const before = unframedStyle(el.attrs[unframedAttr])
  if (Object.keys(before).length) {
    ops.push({ type: 'setAttr', ref, name: unframedAttr, value: null })
    ops.push({ type: 'setStyle', ref, props: Object.fromEntries(Object.entries(before).map(([name, value]) => [name, value || null])) })
  }
  return ops
}
