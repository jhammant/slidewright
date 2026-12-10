import { assetDirectory, blockFiles, blockNames, localAsset, renameBlocks, rewriteCss, rewriteSlides, type DeckFiles } from '@slidewright/core'
import { mkdir, open, rm } from 'node:fs/promises'
import { basename, dirname, extname } from 'node:path'
import { confined } from './files'

export interface CopiedSlides {
  source?: string
  html: string[]
  assets: Map<string, Buffer>
}

const stylesheet = (path: string) => /\.css$/i.test(path)

function assetPath(url: string, directory = '') {
  // Links may point outside a deck. Only bundle local, visible media files and stylesheets.
  try {
    const path = localAsset(url, directory)?.path
    if (path && !path.split('/').some(part => part.startsWith('.')) &&
        (path.startsWith('assets/') || /\.(?:apng|avif|bmp|gif|ico|jpe?g|png|svg|webp|aac|flac|m4[av]|mov|mp[34]|og[agv]|wav|webm|vtt|woff2?|[ot]tf|pdf|css)$/i.test(path))) return path
  } catch { /* Leave links outside the folder alone. */ }
}

export async function copySlides(html: string[], files: DeckFiles): Promise<CopiedSlides> {
  const assets = new Map<string, Buffer>()
  async function carry(path: string) {
    if (assets.has(path) || !await files.exists(path)) return
    const bytes = Buffer.from(await files.readBytes(path))
    assets.set(path, bytes)
    // A stylesheet brings the fonts, images and stylesheets it pulls in.
    if (stylesheet(path)) await rewriteCss(bytes.toString('utf8'), async ({ url }) => {
      const used = assetPath(url, assetDirectory(path))
      if (used) await carry(used)
      return undefined
    })
  }
  for (const slide of html) await rewriteSlides(slide, async ({ url }) => {
    const path = assetPath(url)
    if (path) await carry(path)
    return undefined
  }, { revealMedia: true })
  // Interactive blocks travel with their behaviour and styles.
  for (const name of blockNames(html.join('\n'))) {
    for (const path of Object.values(blockFiles(name))) await carry(path)
  }
  return { html, assets }
}

/** A URL from a file in `folder` to the deck-relative `path`, escaped for HTML attributes and CSS. */
function link(folder: string, path: string) {
  const from = folder ? folder.split('/') : []
  const to = path.split('/')
  let shared = 0
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++
  return [...from.slice(shared).map(() => '..'), ...to.slice(shared)].map(part => encodeURIComponent(part)
    .replace(/['()]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())).join('/')
}

function pointsAt(url: string, folder: string, path: string) {
  try { return localAsset(url, folder)?.path === path } catch { return false }
}

async function reserve(dir: string, path: string, bytes: Buffer, created: Map<string, Buffer>) {
  const dest = await confined(dir, path)
  await mkdir(dirname(dest), { recursive: true })
  let handle
  try { handle = await open(dest, 'wx') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return false
  }
  created.set(path, bytes)
  try { await handle.writeFile(bytes) } finally { await handle.close() }
  return true
}

/** Keep a block's name when the receiving deck has no files of that name or the same bytes. Otherwise use name-2, name-3 … */
async function pasteBlocks(html: string[], carry: (path: string) => Promise<Buffer | undefined>, dir: string, files: DeckFiles,
  created: Map<string, Buffer>) {
  const renames = new Map<string, string>()
  for (const name of blockNames(html.join('\n'))) {
    const carried = await Promise.all(Object.values(blockFiles(name)).map(carry))
    if (!carried.some(Boolean)) continue
    for (let i = 1; ; i++) {
      const next = i === 1 ? name : name + '-' + i
      const targets = Object.values(blockFiles(next))
      const fits = await Promise.all(targets.map(async (path, index) => {
        const bytes = carried[index]
        if (!await files.exists(path)) return true
        return !!bytes && bytes.equals(Buffer.from(await files.readBytes(path)))
      }))
      if (!fits.every(Boolean)) continue
      let raced = false
      for (const [index, path] of targets.entries()) {
        const bytes = carried[index]
        if (bytes && !await files.exists(path) && !await reserve(dir, path, bytes, created)) raced = true
      }
      if (raced) continue
      if (next !== name) renames.set(name, next)
      break
    }
  }
  return html.map(slide => renameBlocks(slide, renames))
}

/** Reserve each new filename exclusively. The caller rolls these files back if the slide edit fails. */
export async function pasteAssets(copy: CopiedSlides, dir: string, files: DeckFiles, created: Map<string, Buffer>, sameDocument: boolean) {
  const destinations = new Map<string, Promise<string | undefined>>()
  async function destination(source: string, folder: string, bytes: Buffer) {
    if (sameDocument && await files.exists(source) && bytes.equals(await files.readBytes(source))) return source
    const ext = extname(source)
    const stem = basename(source, ext)
    for (let i = 1; ; i++) {
      const path = folder + '/' + stem + (i === 1 ? '' : '-' + i) + ext
      if (await files.exists(path)) {
        if (bytes.equals(await files.readBytes(path))) return path
        continue
      }
      if (await reserve(dir, path, bytes, created)) return path
    }
  }
  /** A carried stylesheet's bytes with its links pointing where its files land when it sits in `folder`. */
  async function carry(source: string, folder = assetDirectory(source), seen = new Set<string>()): Promise<Buffer | undefined> {
    const bytes = copy.assets.get(source)
    if (!bytes || !stylesheet(source)) return bytes
    const css = bytes.toString('utf8')
    const rebased = await rewriteCss(css, async ({ url }) => {
      const used = assetPath(url, assetDirectory(source))
      // A stylesheet that imports itself, directly or not, keeps that link.
      const path = used && !seen.has(used) && await place(used, new Set([...seen, source]))
      if (path && !pointsAt(url, folder, path)) return link(folder, path) + (url.match(/[?#].*$/)?.[0] ?? '')
    })
    return rebased === css ? bytes : Buffer.from(rebased)
  }
  function place(source: string, seen = new Set<string>()) {
    let path = destinations.get(source)
    if (!path) {
      const folder = sameDocument && source.startsWith('assets/') ? dirname(source) : 'assets'
      path = carry(source, folder, new Set([...seen, source])).then(bytes => bytes && destination(source, folder, bytes))
      destinations.set(source, path)
    }
    return path
  }
  // Materialize only files this markup uses, even for clipboard data from another app.
  const html: string[] = []
  for (const slide of await pasteBlocks(copy.html, path => carry(path), dir, files, created)) {
    html.push(await rewriteSlides(slide, async ({ url }) => {
      const source = assetPath(url)
      const path = source && await place(source)
      if (path && path !== source) return link('', path) + (url.match(/[?#].*$/)?.[0] ?? '')
    }, { revealMedia: true }))
  }
  return html
}

export async function rollbackAssets(dir: string, created: Map<string, Buffer>) {
  for (const path of created.keys()) await rm(await confined(dir, path), { force: true })
}
