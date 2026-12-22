import { cssUrls, type UrlRef } from './css.js'
import { attrLocation, children, content, editAttr, escapeAttr, fragment, inner, isSlide, attr, lineAt, rawBoundaries,
  slice, splice, valueRange, type Edit, type Element } from './html.js'
import type { DeckFiles } from './types.js'

function srcsetUrls(srcset: string): UrlRef[] {
  const urls: UrlRef[] = []
  let at = 0
  while (at < srcset.length) {
    while (/[\s,]/.test(srcset[at] ?? '')) at++
    const start = at
    while (at < srcset.length && !/\s/.test(srcset[at]!)) at++
    let end = at
    while (end > start && srcset[end - 1] === ',') end--
    if (start !== end) urls.push({ start, end, url: srcset.slice(start, end) })
    if (end < at) continue
    // Descriptors end at the next comma outside a parenthesized expression.
    let depth = 0
    while (at < srcset.length) {
      const char = srcset[at++]
      if (char === '(') depth++
      if (char === ')' && depth) depth--
      if (char === ',' && !depth) break
    }
  }
  return urls
}

export function localAsset(url: string, directory: string) {
  const trimmed = url.trim()
  if (!trimmed || /^(?:[a-z][\w+.-]*:|\/\/|#|\?)/i.test(trimmed)) return undefined
  const pathname = trimmed.split(/[?#]/, 1)[0]!
  let decoded: string
  try { decoded = decodeURIComponent(pathname) } catch { throw new Error('Invalid URL encoding: ' + pathname) }
  if (decoded.startsWith('/') || /[\\\0]/.test(decoded)) throw new Error('Expected a deck-relative asset path: ' + url)
  const parts: string[] = []
  for (const part of (directory + '/' + decoded).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) throw new Error('Asset path leaves the deck: ' + url)
      parts.pop()
    } else parts.push(part)
  }
  return { path: parts.join('/'), hash: trimmed.includes('#') ? trimmed.slice(trimmed.indexOf('#')) : '' }
}

export interface AssetOccurrence { url: string; line: number; slide?: string }
type Resolve = (asset: AssetOccurrence) => Promise<string | undefined>

async function rewriteRefs(value: string, urls: UrlRef[], resolve: Resolve, location: (offset: number) => number, slide?: string) {
  const edits: Edit[] = []
  for (const ref of urls) {
    const replacement = await resolve({ url: ref.url, line: location(ref.start), slide })
    if (replacement !== undefined) edits.push({ ...ref, text: replacement })
  }
  return splice(value, edits)
}

export function rewriteCss(css: string, resolve: Resolve) {
  return rewriteRefs(css, cssUrls(css), resolve, at => lineAt(css, at))
}

export async function rewriteSlides(source: string, resolve: Resolve, options: { revealMedia?: boolean; assetsOnly?: boolean } = {}) {
  const edits: Edit[] = []
  async function visit(node: Element, slide?: string) {
    for (const a of node.attrs) {
      const name = a.prefix ? a.prefix + ':' + a.name : a.name
      // Resource permission prompts must not treat links, embedded pages or scripts as media.
      if (options.assetsOnly && name !== 'style' && ['a', 'area', 'iframe', 'script'].includes(node.tagName)) continue
      let refs: UrlRef[]
      switch (name.toLowerCase()) {
        case 'style': refs = cssUrls(a.value); break
        case 'srcset': refs = srcsetUrls(a.value); break
        case 'data-background-video':
          if (!options.revealMedia) continue
          refs = []
          for (const match of a.value.matchAll(/[^,]+/g)) {
            const url = match[0].trim()
            const start = match.index + match[0].indexOf(url)
            if (url) refs.push({ start, end: start + url.length, url })
          }
          break
        case 'data-src': case 'data-background-image':
          if (!options.revealMedia) continue
          refs = [{ start: 0, end: a.value.length, url: a.value }]; break
        case 'src': case 'href': case 'poster': case 'xlink:href':
          refs = [{ start: 0, end: a.value.length, url: a.value }]; break
        default: continue
      }
      if (!refs.length) continue
      const loc = attrLocation(node, name)
      if (!loc) continue
      const r = valueRange(source, loc)
      if (!r) continue
      const offsets = rawBoundaries(slice(source, r))
      for (const ref of refs) {
        const start = r.start + offsets[ref.start]!, end = r.start + offsets[ref.end]!
        const replacement = await resolve({ url: ref.url, line: lineAt(source, start), slide })
        if (replacement === undefined) continue
        const value = a.value.slice(0, ref.start) + replacement + a.value.slice(ref.end)
        const changes = editAttr(source, node, name, value)
        // Keep source between URLs verbatim, including character references in separators.
        if (refs.length === 1 || changes.every(edit => edit.start >= start && edit.end <= end)) edits.push(...changes)
        else edits.push({ start, end, text: escapeAttr(replacement, r.quote) })
      }
    }
    if (node.tagName === 'style') {
      const r = inner(node)
      const css = slice(source, r)
      const value = await rewriteRefs(css, cssUrls(css), resolve, at => lineAt(source, r.start + at), slide)
      if (css !== value) edits.push({ ...r, text: value })
    }
    for (const child of children(content(node))) await visit(child, slide)
  }
  for (const node of children(fragment(source))) await visit(node, isSlide(node) ? attr(node, 'data-id') : undefined)
  return splice(source, edits)
}

const mime: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp', apng: 'image/apng',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', vtt: 'text/vtt',
  html: 'text/html', htm: 'text/html', txt: 'text/plain', css: 'text/css', js: 'text/javascript',
  mjs: 'text/javascript', pdf: 'application/pdf', json: 'application/json', xml: 'application/xml',
}

export function assetDirectory(path: string) {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

function dataUri(bytes: Uint8Array, type: string) {
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)))
  return 'data:' + type + ';base64,' + btoa(chunks.join(''))
}

export function inlineAssets(files: DeckFiles) {
  const cache = new Map<string, string>()
  function resolver(directory: string, ancestors = new Set<string>()): Resolve {
    return async ({ url }) => {
      const asset = localAsset(url, directory)
      if (!asset) return undefined
      let uri = cache.get(asset.path)
      if (!uri) {
        if (!await files.exists(asset.path)) throw new Error('Missing asset: ' + asset.path)
        const ext = asset.path.split('.').at(-1)!.toLowerCase()
        if (ext === 'css') {
          if (ancestors.has(asset.path)) throw new Error('Circular stylesheet reference: ' + asset.path)
          const next = resolver(assetDirectory(asset.path), new Set([...ancestors, asset.path]))
          const css = await rewriteCss(await files.read(asset.path), next)
          uri = dataUri(new TextEncoder().encode(css), 'text/css')
        } else {
          const type = Object.hasOwn(mime, ext) ? mime[ext]! : 'application/octet-stream'
          uri = dataUri(await files.readBytes(asset.path), type)
        }
        cache.set(asset.path, uri)
      }
      return uri + asset.hash
    }
  }
  return resolver
}
