import { assetDirectory, blockFiles, blockNames, localAsset, rewriteCss, rewriteSlides } from '@slidewright/core'
import { posix } from 'node:path'
import type { DeckSession } from './session'

/** One exact host name. Unlike a web embed, an asset can come from an office network's single-word host. */
const exactHost = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/

export function httpsOrigin(value: string) {
  let url: URL
  try { url = new URL(value.trim()) } catch { return undefined }
  return url.protocol === 'https:' && !url.username && !url.password && exactHost.test(url.hostname) ? url.origin : undefined
}

/** Discover static assets without loading them. Hyperlinks and web embeds grant no asset access. */
async function requestedOrigins(session: DeckSession) {
  const { deck, doc, previewFiles: files } = session
  if (session.dialect.id !== 'slidewright') return new Set((deck.resourceOrigins ?? []).filter(raw => httpsOrigin(raw) === raw))

  const origins = new Set<string>()
  const styles = new Set(['deck.css', ...blockNames(doc.source).map(name => blockFiles(name).style)])
  const theme = deck.manifest?.theme
  if (theme && theme !== 'default') styles.add(posix.join(theme, 'theme.css'))
  const collect = (dir: string) => async ({ url }: { url: string }) => {
    if (/^https:\/\//i.test(url.trim())) {
      const origin = httpsOrigin(url)
      if (origin) origins.add(origin)
    } else if (/\.css(?:[?#]|$)/i.test(url)) {
      // The linter reports invalid paths. Never follow them outside the confined deck files.
      try {
        const asset = localAsset(url, dir)
        if (asset) styles.add(asset.path)
      } catch { /* invalid reference */ }
    }
    return undefined
  }
  await rewriteSlides(doc.source, collect(''), { assetsOnly: true })
  // A Set also visits imports discovered during iteration, once each.
  for (const path of styles) {
    if (await files.exists(path)) await rewriteCss(await files.read(path), collect(assetDirectory(path)))
  }
  return origins
}

/** Grants live only for this open document, independently of saved frame permissions. */
export async function approveResources(session: DeckSession, ask: (origin: string) => Promise<'allow' | 'deny' | 'stop'>) {
  const approved: string[] = []
  for (const origin of await requestedOrigins(session)) {
    const answer = await ask(origin)
    if (answer === 'stop') break
    if (answer === 'allow') approved.push(origin)
  }
  return approved
}
