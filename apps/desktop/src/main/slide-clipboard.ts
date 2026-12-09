import { blockFiles, blockNames, localAsset, renameBlocks, rewriteSlides, type DeckFiles } from '@slidewright/core'
import { mkdir, open, rm } from 'node:fs/promises'
import { basename, dirname, extname } from 'node:path'
import { confined } from './files'

export interface CopiedSlides {
  source?: string
  html: string[]
  assets: Map<string, Buffer>
}

function assetPath(url: string) {
  // Links may point outside a deck. Only bundle local, visible media files.
  try {
    const path = localAsset(url, '')?.path
    if (path && !path.split('/').some(part => part.startsWith('.')) &&
        (path.startsWith('assets/') || /\.(?:apng|avif|bmp|gif|ico|jpe?g|png|svg|webp|aac|flac|m4[av]|mov|mp[34]|og[agv]|wav|webm|vtt|woff2?|[ot]tf|pdf)$/i.test(path))) return path
  } catch { /* Leave links outside the folder alone. */ }
}

export async function copySlides(html: string[], files: DeckFiles): Promise<CopiedSlides> {
  const assets = new Map<string, Buffer>()
  for (const slide of html) await rewriteSlides(slide, async ({ url }) => {
    const path = assetPath(url)
    if (path && !assets.has(path) && await files.exists(path)) assets.set(path, Buffer.from(await files.readBytes(path)))
    return undefined
  }, { revealMedia: true })
  // Interactive blocks travel with their behaviour and styles.
  for (const name of blockNames(html.join('\n'))) {
    for (const path of Object.values(blockFiles(name))) {
      if (await files.exists(path)) assets.set(path, Buffer.from(await files.readBytes(path)))
    }
  }
  return { html, assets }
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
async function pasteBlocks(copy: CopiedSlides, dir: string, files: DeckFiles, created: Map<string, Buffer>) {
  const renames = new Map<string, string>()
  for (const name of blockNames(copy.html.join('\n'))) {
    const carried = Object.values(blockFiles(name)).map(path => copy.assets.get(path))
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
  return copy.html.map(html => renameBlocks(html, renames))
}

/** Reserve each new filename exclusively. The caller rolls these files back if the slide edit fails. */
export async function pasteAssets(copy: CopiedSlides, dir: string, files: DeckFiles, created: Map<string, Buffer>, sameDocument: boolean) {
  const destinations = new Map<string, string>()
  async function destination(source: string, bytes: Buffer) {
    if (sameDocument && await files.exists(source) && bytes.equals(await files.readBytes(source))) return source
    const folder = sameDocument && source.startsWith('assets/') ? dirname(source) : 'assets'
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
  // Materialize only assets referenced by this markup, even for clipboard data from another app.
  const html: string[] = []
  for (const slide of await pasteBlocks(copy, dir, files, created)) html.push(await rewriteSlides(slide, async ({ url }) => {
    const source = assetPath(url)
    if (!source) return
    const bytes = copy.assets.get(source)
    if (!bytes) return
    const path = destinations.get(source) ?? await destination(source, bytes)
    destinations.set(source, path)
    if (path !== source) {
      const encoded = path.split('/').map(part => encodeURIComponent(part).replace(/['()]/g,
        char => '%' + char.charCodeAt(0).toString(16).toUpperCase())).join('/')
      return encoded + (url.match(/[?#].*$/)?.[0] ?? '')
    }
  }, { revealMedia: true }))
  return html
}

export async function rollbackAssets(dir: string, created: Map<string, Buffer>) {
  for (const path of created.keys()) await rm(await confined(dir, path), { force: true })
}
