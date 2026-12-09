import { validEmbedEntry } from './blocks.js'
import { lineAt, validId } from './html.js'
import type { DeckRoute, DeckManifest, LintIssue } from './types.js'

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// JSON.parse validates the grammar. These offsets let an update retain unknown
// values verbatim, including numeric literals beyond JavaScript's precision.
function fields(text: string) {
  const members: { key: string; keyStart: number; start: number; end: number }[] = []
  let depth = 0
  let keyStart = -1
  let key = ''
  let start = 0
  for (const token of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]/g)) {
    const char = token[0][0]
    const at = token.index
    if (depth === 1) {
      if (char === '"' && keyStart < 0) {
        key = JSON.parse(token[0]) as string
        keyStart = at
      } else if (char === ':') {
        start = at + 1
        while (/\s/.test(text[start] ?? '')) start++
      } else if ((char === ',' || char === '}') && keyStart >= 0) {
        let end = at
        while (/\s/.test(text[end - 1]!)) end--
        members.push({ key, keyStart, start, end })
        keyStart = -1
      }
    }
    if (char === '{' || char === '[') depth++
    if (char === '}' || char === ']') depth--
  }
  return members
}

export function themeStylesheet(theme: string) {
  if (!theme.trim() || /^(?:\/|[a-z][\w+.-]*:)|[\\\0]/i.test(theme)) return undefined
  const parts: string[] = []
  for (const part of theme.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return undefined
      parts.pop()
    } else parts.push(part)
  }
  return [...parts, 'theme.css'].join('/')
}

function inspect(text: string) {
  const issues: LintIssue[] = []
  const issue = (code: string, message: string, field?: string) => {
    const index = field ? fields(text).filter(m => m.key === field).at(-1)?.keyStart ?? 0 : 0
    issues.push({ severity: 'error', code, message, file: 'deck.json', line: lineAt(text, Math.max(0, index)) })
  }
  let parsed
  try { parsed = JSON.parse(text) as unknown } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid JSON'
    const offset = /position (\d+)/.exec(message)?.[1]
    issues.push({ severity: 'error', code: 'invalid-json', message, file: 'deck.json',
      line: lineAt(text, Number(offset ?? text.length)) })
  }
  if (!issues.length) {
    if (!object(parsed)) issue('invalid-manifest', 'deck.json must contain a JSON object')
    else {
      if (parsed.format !== 'slidewright/1') issue('invalid-format', 'format must be "slidewright/1"', 'format')
      if (typeof parsed.title !== 'string' || !parsed.title.trim()) issue('invalid-title', 'A non-empty title is required', 'title')
      const { size, theme, lang, vars, loop, loopSeconds } = parsed
      if (parsed.routes !== undefined) {
        if (!Array.isArray(parsed.routes)) issue('invalid-routes', 'routes must be a list', 'routes')
        else {
          const ids = new Set<string>()
          for (const route of parsed.routes) {
            if (!object(route) || typeof route.id !== 'string' || !validId.test(route.id) ||
                typeof route.title !== 'string' || !route.title.trim() ||
                (route.targetMinutes !== undefined && !(typeof route.targetMinutes === 'number' && Number.isFinite(route.targetMinutes) && route.targetMinutes > 0))) {
              issue('invalid-route', 'A route needs a slide-style id, title and optional positive targetMinutes', 'routes')
              continue
            }
            if (ids.has(route.id)) issue('duplicate-route-id', 'Duplicate route id ' + route.id, 'routes')
            ids.add(route.id)
          }
        }
      }
      if (parsed.embeds !== undefined && (!Array.isArray(parsed.embeds) || !parsed.embeds.every(validEmbedEntry))) {
        issue('invalid-embeds', 'embeds must list exact origins such as "https://demo.example.com" (http only for localhost)', 'embeds')
      }
      if (parsed.focus !== undefined && parsed.focus !== 'step' && parsed.focus !== 'none') {
        issue('invalid-focus', 'focus must be "step" or "none"', 'focus')
      }
      if (loop !== undefined && typeof loop !== 'boolean') issue('invalid-loop', 'loop must be true or false', 'loop')
      if (parsed.travel !== undefined && parsed.travel !== 'cut' && parsed.travel !== 'fly') {
        issue('invalid-travel', 'travel must be "cut" or "fly"', 'travel')
      }
      if (loopSeconds !== undefined && (typeof loopSeconds !== 'number' || !Number.isFinite(loopSeconds) || loopSeconds <= 0)) {
        issue('invalid-loop-seconds', 'loopSeconds must be a positive number', 'loopSeconds')
      }
      if (size !== undefined && (!object(size) || ![size.width, size.height].every(
        n => typeof n === 'number' && Number.isFinite(n) && n > 0))) {
        issue('invalid-size', 'size requires positive numeric width and height', 'size')
      }
      if (theme !== undefined && (typeof theme !== 'string' || !themeStylesheet(theme))) {
        issue('invalid-theme', 'theme must name a folder inside the deck or the default theme', 'theme')
      }
      if (lang !== undefined && (typeof lang !== 'string' || !lang.trim())) issue('invalid-lang', 'lang must be a language code', 'lang')
      if (vars !== undefined && (!object(vars) || Object.values(vars).some(v => typeof v !== 'string'))) {
        issue('invalid-vars', 'vars must be a map of text values', 'vars')
      }
    }
  }
  return { parsed, issues }
}

export function lintManifest(text: string): LintIssue[] { return inspect(text).issues }

export function parseManifest(text: string): DeckManifest {
  const { parsed, issues } = inspect(text)
  if (issues.length) throw new Error('Invalid deck.json: ' + issues.map(i => i.message).join('. '))
  return { size: { width: 1920, height: 1080 }, theme: 'default', lang: 'en', vars: {}, ...parsed as DeckManifest }
}

// Both a valid manifest and a route object have at least two required fields.
function patchObject(text: string, patch: Record<string, unknown>): string {
  const members = fields(text)
  const first = members[0]!
  const last = members.at(-1)!
  const indent = /(?:\r\n|\r|\n)([ \t]*)$/.exec(text.slice(0, first.keyStart))?.[1]
  const newline = /\r\n|\r|\n/.exec(text)?.[0] ?? '\n'
  const separator = text.slice(first.end, members[1]!.keyStart)
  const remaining = new Map(Object.entries(patch))
  const parts: string[] = []
  const format = (value: unknown) => JSON.stringify(value, null, indent).replaceAll('\n', newline + (indent ?? ''))
  for (const [index, member] of members.entries()) {
    let raw = text.slice(member.keyStart, member.end)
    if (Object.hasOwn(patch, member.key)) {
      remaining.delete(member.key)
      const value = patch[member.key]
      if (value === undefined) continue
      if (JSON.parse(text.slice(member.start, member.end)) !== value) raw = text.slice(member.keyStart, member.start) + format(value)
    }
    if (parts.length) parts.push(text.slice(members[index - 1]!.end, member.keyStart))
    parts.push(raw)
  }
  for (const [key, value] of remaining) {
    if (value === undefined) continue
    if (parts.length) parts.push(separator)
    parts.push(JSON.stringify(key) + (indent === undefined ? ':' : ': ') + format(value))
  }
  return text.slice(0, first.keyStart) + parts.join('') + text.slice(last.end)
}

export function updateManifest(text: string, patch: Partial<DeckManifest>): string {
  parseManifest(text)
  const output = patchObject(text, patch)
  parseManifest(output)
  return output
}

/** Change one route definition, retaining other entries and unfamiliar properties verbatim. */
export function updateRoute(text: string, id: string, route: DeckRoute | null, copyFrom?: string) {
  const routes = parseManifest(text).routes ?? []
  const field = fields(text).filter(member => member.key === 'routes').at(-1)
  if (!field || !routes.length) return updateManifest(text, { routes: route ? [route] : [] })
  const spans: { start: number; end: number }[] = []
  let depth = 0, start = 0
  for (const token of text.slice(field.start, field.end).matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}]/g)) {
    if (token[0] === '{' && ++depth === 1) start = field.start + token.index
    if (token[0] === '}' && --depth === 0) spans.push({ start, end: field.start + token.index + 1 })
  }
  const index = routes.findIndex(r => r.id === id)
  const span = spans[index]
  let from: number, to: number, replacement: string
  if (route) {
    const original = span ?? spans[routes.findIndex(r => r.id === copyFrom)]
    const definition = original ? patchObject(text.slice(original.start, original.end), {
      id: route.id, title: route.title, targetMinutes: route.targetMinutes
    }) : JSON.stringify(route)
    const last = spans.at(-1)!
    from = span?.start ?? last.end
    to = span?.end ?? last.end
    const separator = spans.length > 1 ? text.slice(spans[0]!.end, spans[1]!.start) : ',' + text.slice(field.start + 1, spans[0]!.start)
    replacement = span ? definition : separator + definition
  } else {
    if (!span) return text
    from = index > 0 ? spans[index - 1]!.end : span.start
    to = index === 0 && spans[1] ? spans[1].start : span.end
    replacement = ''
  }
  const output = text.slice(0, from) + replacement + text.slice(to)
  parseManifest(output)
  return output
}
