import { attr, children, content, editAttr, fragment, splice, walk, type Edit, type Element } from './html.js'
import type { DeckFiles } from './types.js'

/** Block names are slugs: they name the files blocks/<name>.js and blocks/<name>.css. */
export const blockName = /^[a-z][a-z0-9-]*$/

export function blockFiles(name: string) {
  return { script: 'blocks/' + name + '.js', style: 'blocks/' + name + '.css' }
}

/** Valid block names used in slides or copied elements, in source order, each listed once. */
export function blockNames(source: string) {
  const names = new Set<string>()
  for (const root of children(fragment(source))) {
    for (const el of walk(root)) {
      const name = attr(el, 'data-block')
      if (name !== undefined && blockName.test(name)) names.add(name)
    }
  }
  return [...names]
}

export function isEmbed(el: Element) {
  return el.tagName === 'iframe' && attr(el, 'data-embed') !== undefined
}

const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The origin a web embed may load from, or a reason it may not. Only https: pages, and http: on
 * this computer for live demos. Credentials, wildcards and other schemes are refused.
 */
export function embedOrigin(url: string): { origin: string } | { problem: string } {
  let parsed: URL
  try { parsed = new URL(url.trim()) } catch { return { problem: 'Enter a full https:// address.' } }
  const local = loopback.has(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    return { problem: parsed.protocol === 'http:' ? 'Use https:// (http:// is only for localhost).' : 'Only https:// pages can be embedded.' }
  }
  if (parsed.username || parsed.password) return { problem: 'Remove the user name or password from the address.' }
  if (!local && !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(parsed.hostname)) {
    return { problem: 'Enter one exact host name, without wildcards.' }
  }
  return { origin: parsed.origin }
}

/** A deck.json "embeds" entry must be exactly one allowed origin, with no path. */
export function validEmbedEntry(value: unknown) {
  if (typeof value !== 'string') return false
  const result = embedOrigin(value)
  return 'origin' in result && result.origin === value
}

/**
 * Give each web embed an empty srcdoc so the browser does not start loading the page while the
 * document parses. The player replaces it with a placeholder or removes it to play.
 */
export function holdEmbeds(source: string) {
  const edits: Edit[] = []
  for (const root of children(fragment(source))) {
    for (const el of walk(root)) if (isEmbed(el) && attr(el, 'srcdoc') === undefined) edits.push(...editAttr(source, el, 'srcdoc', ''))
  }
  return splice(source, edits)
}

/** Files under blocks/, or none when the folder does not exist. */
export async function blockFolder(files: DeckFiles) {
  try { return await files.list('blocks') } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as { code?: string }).code ?? '')) return []
    throw error
  }
}

/** Rename data-block values in pasted markup, changing only those attribute values. */
export function renameBlocks(html: string, names: Map<string, string>) {
  if (!names.size) return html
  const edits: Edit[] = []
  function visit(node: Element) {
    const name = attr(node, 'data-block')
    const renamed = name !== undefined ? names.get(name) : undefined
    if (renamed) edits.push(...editAttr(html, node, 'data-block', renamed))
    for (const child of children(content(node))) visit(child)
  }
  for (const node of children(fragment(html))) visit(node)
  return splice(html, edits)
}
