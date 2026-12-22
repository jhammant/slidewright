import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { nodeFiles } from '@slidewright/core/node'
import type { Workcopy } from './features/claude/workcopy'

import type { DeckSession } from './session'
import { confined, missing } from './files'
import { httpsOrigin } from './resource-permissions'

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.mjs': 'text/javascript'
}

export function requestPath(url: string) {
  // Validate the original path before URL parsing can collapse dot segments.
  const raw = /^[a-z]+:\/\/[^/?#]+(\/[^?#]*)?/i.exec(url)?.[1] ?? '/'
  const path = decodeURIComponent(raw.slice(1))
  if (path.startsWith('/') || /[\\\0]/.test(path) || path.split('/').some(p => p.startsWith('.'))) {
    throw new Error('Invalid resource path')
  }
  return path
}

export async function resource(root: string, path: string, headers: Record<string, string> = {}) {
  const file = await confined(root, path)
  return fileResponse(path, await readFile(file), headers)
}

function fileResponse(path: string, bytes: Uint8Array, headers: Record<string, string>) {
  return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': mime[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff', ...headers } })
}

/** `embeds` returns the origins this computer allows for the deck, out of those it declares. */
export async function serveDeck(url: string, session: DeckSession | undefined, resources: string, editorOrigin: string, work?: Workcopy,
  thumbnail?: (session: DeckSession, version: string, slide: string) => Promise<Buffer> | undefined,
  embeds: (declared: string[]) => string[] = () => [], approvedResources: string[] = []) {
  const parsed = new URL(url)
  if (!session || parsed.host !== session.id || parsed.protocol !== 'deck:') return new Response(null, { status: 404 })
  try {
    let path = requestPath(url)
    let files = session.previewFiles
    let adapter = session.deck
    let base = '/'
    const policy = { 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'; frame-ancestors " + editorOrigin,
      'Cache-Control': 'no-store' }
    if (path.startsWith('__history/')) {
      const [, id, ...parts] = path.split('/')
      base = '/__history/' + id + '/'
      path = parts.join('/')
      if (id !== 'current') {
        const view = await session.versions.previewFor(id!)
        if (!view) return new Response(null, { status: 404 })
        const thumb = /^__thumb\/([a-z][a-z0-9-]*)\.png$/.exec(path)
        if (thumb) {
          const bytes = await thumbnail?.(session, id!, thumb[1]!)
          return bytes ? fileResponse('slide.png', bytes, policy) : new Response(null, { status: 404 })
        }
        files = view.files
        adapter = view.adapter
      }
      if (path.startsWith('__') && path !== '__page') return new Response(null, { status: 404 })
    } else if (path.startsWith('__ai/')) {
      if (!work || !path.startsWith('__ai/' + work.id + '/')) return new Response(null, { status: 404 })
      base = '/__ai/' + work.id + '/'
      path = path.slice(base.length - 1)
      if (/^__thumb\/[a-z][a-z0-9-]*\.png$/.test(path)) return await resource(work.root, 'previews/' + path.slice(8), policy)
      files = nodeFiles(work.dir)
      adapter = await session.openCopy(files, work.dir)
    }
    if (path === '__page') {
      const mode = parsed.searchParams.get('mode') || 'present'
      if (mode !== 'present' && mode !== 'edit' && mode !== 'print' && !(mode === 'scroll' && session.dialect.id === 'slidewright')) return new Response(null, { status: 400 })
      const native = session.dialect.id === 'slidewright'
      // Older versions and Claude's working copy use what was approved for the open deck, and nothing more.
      const origins = approvedResources.filter(origin => httpsOrigin(origin) === origin &&
        (native || adapter.resourceOrigins?.includes(origin)))
      if (!native) policy['Content-Security-Policy'] = policy['Content-Security-Policy'].replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
      if (origins.length) {
        const directives = ['style', 'font', 'img', 'media']
        if (!native) directives.push('script')
        for (const kind of directives) {
          const directive = kind + "-src 'self'"
          policy['Content-Security-Policy'] = policy['Content-Security-Policy'].replace(directive, directive + ' ' + origins.join(' '))
        }
      }
      const declared = session.dialect.id === 'slidewright' ? adapter.manifest?.embeds ?? [] : []
      const frames = declared.length ? embeds(declared).filter(origin => declared.includes(origin)) : []
      if (frames.length) policy['Content-Security-Policy'] = policy['Content-Security-Policy'].replace("frame-src 'none'", 'frame-src ' + frames.join(' '))
      const source = base === '/' ? session.doc.source : await adapter.slides.read()
      let html = await adapter.page(mode, { source, baseUrl: base, runtimeUrl: '/__runtime/' })
      // Comparison pages show slides whole, as the editor and the thumbnails do.
      if (mode === 'edit' && parsed.searchParams.get('steps') === 'all') html = html.replace(/<html\b/i, '<html data-steps="all"')
      const control = parsed.searchParams.get('control')
      const controlled = ((mode === 'present' || mode === 'scroll') && (control === 'stage' || control === 'preview' || control === 'glance')) ||
        (mode === 'present' && control === 'map')
      if ((mode === 'edit' || controlled) && base === '/') {
        const script = controlled ? '/__present/control.js' : '/__editor/agent.js'
        const caps = session.dialect.id === 'slidewright' ? '' : ' data-capabilities="' + encodeURIComponent(JSON.stringify(adapter.capabilities)) + '"'
        const agent = '<script src="' + script + '"' + caps + ' data-editor-origin="' + editorOrigin + '"></script>'
        let at = html.lastIndexOf('<script src="/__runtime/runtime.js"></script>')
        if (at < 0) at = html.toLowerCase().lastIndexOf('</body>')
        if (at < 0) at = html.length
        html = html.slice(0, at) + agent + '\n' + html.slice(at)
      }
      return new Response(html, { headers: { ...policy, 'Content-Type': 'text/html; charset=utf-8' } })
    }
    if (path.startsWith('__runtime/')) return await resource(resources + '/runtime', path.slice(10), policy)
    if (path === '__present/control.js') return await resource(resources + '/present', 'control.js', policy)
    if (path === '__editor/agent.js') return await resource(resources + '/editor', 'agent.js', policy)
    if (path.startsWith('__thumb/')) {
      const id = path.slice(8)
      const key = parsed.searchParams.get('v') ?? ''
      if (!/^[a-z][a-z0-9-]*$/.test(id) || !/^[0-9a-f]{64}$/.test(key)) throw new Error('Invalid thumbnail')
      return await resource(session.dir, '.slidewright/thumbs/' + id + '.' + key + '.png', policy)
    }
    if (await files.exists(path)) return fileResponse(path, await files.readBytes(path), policy)
    const value = await adapter.resolve?.(path)
    if (!value) return new Response(null, { status: 404 })
    if ('file' in value) return fileResponse(value.file, await readFile(value.file), policy)
    return new Response(typeof value.body === 'string' ? value.body : new Uint8Array(value.body), {
      headers: { ...policy, 'Content-Type': value.type, 'X-Content-Type-Options': 'nosniff' } })
  } catch (error) {
    return new Response(null, { status: missing(error) ? 404 : 403 })
  }
}
