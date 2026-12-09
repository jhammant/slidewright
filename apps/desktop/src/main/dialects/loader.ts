import { readdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nodeFiles } from '@slidewright/core/node'
import type { DeckFiles, DeckRoute } from '@slidewright/core'
import type { Dialect, DialectDeck } from '../../shared/dialect'
import { missing } from '../files'

export interface PluginInfo { path: string; names: string[]; error?: string }
const inside = (root: string, file: string) => {
  const rel = relative(root, file)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
function valid(value: Dialect) {
  return value && typeof value.id === 'string' && /^[a-z][a-z0-9-]*$/.test(value.id) && typeof value.name === 'string' &&
    value.name.trim() && typeof value.detect === 'function' && typeof value.open === 'function' &&
    (value.priority === undefined || Number.isFinite(value.priority))
}

/** Settings folders are individual installations. Only the profile's dialects directory is enumerated. */
export async function loadDialects(builtins: Dialect[], userData: string, folders: string[], deckPath?: string | string[]) {
  const dialects = [...builtins]
  const plugins: PluginInfo[] = []
  const root = join(await realpath(userData), 'dialects')
  const dirs = await readdir(root, { withFileTypes: true }).catch(error => {
    if (!missing(error)) plugins.push({ path: root, names: [], error: String(error) })
    return []
  })
  const roots = Array.isArray(deckPath) ? deckPath : deckPath ? [deckPath] : []
  const excluded = await Promise.all(roots.map(path => realpath(path).catch(() => resolve(path))))
  for (const dir of new Set([...dirs.filter(d => d.isDirectory()).map(d => join(root, d.name)).sort(), ...folders])) {
    const path = join(dir, 'index.mjs')
    const info: PluginInfo = { path, names: [] }
    try {
      const file = await realpath(path)
      if (!isAbsolute(dir) || file !== resolve(path) || excluded.some(root => inside(root, file))) throw new Error('Choose a trusted installation outside the deck.')
      for (let parent = dir; parent !== dirname(parent); parent = dirname(parent)) {
        const files = nodeFiles(parent)
        for (const dialect of dialects) {
          let recognized = false
          try { recognized = await dialect.detect(files, { path: parent }) }
          catch { /* A probe may require metadata absent in an installation's parent folders. */ }
          if (recognized) throw new Error('Install plug-ins outside deck folders.')
        }
      }
      const mod = await import(/* @vite-ignore */ pathToFileURL(path).href)
      const values: Dialect[] = Array.isArray(mod.default) ? mod.default : [mod.default]
      if (!values.length || !values.every(valid)) throw new Error('Expected a default Dialect or array of dialects.')
      const ids = [...dialects, ...values].map(d => d.id)
      if (new Set(ids).size !== ids.length) throw new Error('Duplicate dialect id.')
      info.names = values.map(d => d.name)
      dialects.push(...values)
    } catch (error) { info.error = String(error) }
    plugins.push(info)
  }
  return { dialects, plugins }
}

export function validateDeck(deck: DialectDeck) {
  if (!deck || typeof deck.title !== 'string' || ![deck.size?.width, deck.size?.height].every(n => Number.isFinite(n) && n > 0) ||
      typeof deck.slides?.read !== 'function' || typeof deck.slides.write !== 'function' ||
      !Array.isArray(deck.slides.watch) || !deck.slides.watch.every(p => typeof p === 'string' && p && !p.split('/').some(part => !part || part.startsWith('.'))) ||
      (deck.stylesheet !== undefined && (typeof deck.stylesheet !== 'string' || !deck.stylesheet.endsWith('.css') ||
        /[\\:\0]/.test(deck.stylesheet) || deck.stylesheet.split('/').some(part => !part || part.startsWith('.')))) ||
      typeof deck.page !== 'function' || !['patch','reload'].includes(deck.capabilities?.preview) ||
      !['translate','left-top'].includes(deck.capabilities.move) || !['attributes','readonly'].includes(deck.capabilities.steps) ||
      (deck.routes !== undefined && (typeof deck.routes?.read !== 'function' || typeof deck.routes.write !== 'function'))) {
    throw new Error('Invalid DialectDeck returned by open().')
  }
  return deck
}

/** Check a plug-in's route list against the deck.json rules: unique slide-style ids, titles and positive minutes. */
export function validateRoutes(routes: unknown): DeckRoute[] {
  if (!Array.isArray(routes)) throw new Error('Invalid routes returned by the dialect.')
  const ids = new Set<string>()
  for (const route of routes) {
    const minutes = route?.targetMinutes
    if (typeof route?.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(route.id) || ids.has(route.id) ||
        typeof route.title !== 'string' || !route.title.trim() ||
        (minutes !== undefined && !(typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0))) {
      throw new Error('Invalid routes returned by the dialect.')
    }
    ids.add(route.id)
  }
  return routes
}

export async function detectDialect(dialects: Dialect[], files: DeckFiles, path: string, report?: (e: Error) => void,
  initialize?: (dialect: Dialect, deck: DialectDeck) => Promise<void>) {
  let failure: Error | undefined
  for (const dialect of [...dialects].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))) {
    try {
      if (!await dialect.detect(files, { path })) continue
      const deck = validateDeck(await dialect.open(files, { path }))
      await initialize?.(dialect, deck)
      return { dialect, deck }
    } catch (error) {
      failure = new Error(dialect.name + ': ' + String(error))
      report?.(failure)
    }
  }
  throw failure ?? new Error('No installed dialect could open this deck.')
}
