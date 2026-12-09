import { attr, children, editAttr, fragment, isSlide, splice, walk, type Edit } from './html.js'
import type { Op, SlideInfo } from './types.js'

export function onRoute(slide: Pick<SlideInfo, 'hidden' | 'excludedRoutes'>, route?: string) {
  return !slide.hidden && !(route && slide.excludedRoutes?.includes(route))
}

export function excludeFromRoute(slide: Pick<SlideInfo, 'id'>, route: string, exclude: boolean): Op {
  return { type: 'setRouteExcluded', id: slide.id, route, exclude }
}

// Keep spacing between unrelated tokens. editAttr maps the changed characters
// back onto the original quoted or entity-encoded attribute.
export function membershipValue(value: string, route: string, exclude: boolean) {
  const token = [...value.matchAll(/\S+/g)].find(match => match[0] === route)
  if (!token) return exclude ? value + (value && !/\s$/.test(value) ? ' ' : '') + route : value
  if (exclude) return value
  const before = value.slice(0, token.index), after = value.slice(token.index + route.length)
  const result = after ? before + after.slice(1) : before.slice(0, -1)
  return result.trim() ? result : null
}

/** Retain only destination routes and point links within a pasted group at their new slide IDs. */
export function rewritePastedFragment(source: string, ids: ReadonlyMap<string, string>, routes?: ReadonlySet<string>) {
  const edits: Edit[] = []
  for (const root of children(fragment(source))) {
    if (isSlide(root)) {
      const id = attr(root, 'data-id')
      const next = id && ids.get(id)
      if (next && next !== id) edits.push(...editAttr(source, root, 'data-id', next))
      const excluded = attr(root, 'data-exclude-routes')
      if (routes && excluded) {
        let value: string | null = excluded
        for (const route of excluded.match(/\S+/g) ?? []) {
          if (!routes.has(route) && value) value = membershipValue(value, route, false)
        }
        edits.push(...editAttr(source, root, 'data-exclude-routes', value))
      }
    }
    if (!routes) continue
    for (const node of walk(root)) {
      if (node.tagName !== 'a') continue
      const route = attr(node, 'data-route')
      if (route && !routes.has(route)) edits.push(...editAttr(source, node, 'data-route', ''))
      const match = /^#([a-z][a-z0-9-]*)(\/\d+)?$/.exec(attr(node, 'href') ?? '')
      const id = match && ids.get(match[1]!)
      if (id && id !== match![1]) edits.push(...editAttr(source, node, 'href', '#' + id + (match![2] ?? '')))
    }
  }
  return splice(source, edits)
}
