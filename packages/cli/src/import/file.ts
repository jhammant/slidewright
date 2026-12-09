import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { lintDeck } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import type { ImportedDeck } from './deck'
import { importMarkdown } from './markdown'
import { importPptx } from './pptx'
import { maxPackageBytes } from './package'

export async function importDeckFile(file: string, destination: string, title?: string) {
  const ext = extname(file).toLowerCase()
  if (!['.md','.markdown','.pptx'].includes(ext)) throw new Error('Choose a Markdown or PowerPoint file.')
  return publishImportedDeck(destination, async assetDir => {
    if ((await stat(file)).size > maxPackageBytes) throw new Error('Input file exceeds the import size limit.')
    const input = await readFile(file)
    const markdown = ext !== '.pptx'
    const source = markdown ? input.toString('utf8') : ''
    let deck = markdown ? importMarkdown(source, { title }) : importPptx(input, { fileName: basename(file) })
    const sourceDir = await realpath(dirname(resolve(file)))
    const unavailable = new Set<string>()
    const copies = new Map<string, string>()
    for (const asset of deck.assets) {
      if (!('source' in asset)) continue
      try {
        const path = await realpath(join(sourceDir, asset.source))
        const rel = relative(sourceDir, path)
        if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || !(await stat(path)).isFile()) throw new Error()
        copies.set(asset.source, path)
      } catch { unavailable.add(asset.source) }
    }
    if (unavailable.size) deck = importMarkdown(source, { title, unavailable })
    if (title?.trim()) deck.manifest.title = title.trim()
    for (const asset of deck.assets) {
      if ('source' in asset) await copyFile(copies.get(asset.source)!, join(assetDir, asset.name), constants.COPYFILE_EXCL)
    }
    return deck
  })
}

/** Prepare assets privately and publish the complete, linted deck with one rename. */
export async function publishImportedDeck(destination: string, prepare: (assetDir: string) => Promise<ImportedDeck>, signal?: AbortSignal) {
  const out = resolve(destination)
  const existing = await lstat(out).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing && (!existing.isDirectory() || (await readdir(out)).length)) throw new Error('Choose a new or empty deck folder.')
  await mkdir(dirname(out), { recursive: true })
  const stage = await mkdtemp(join(dirname(out), '.' + basename(out) + '-'))
  try {
    const assetDir = join(stage, 'assets')
    await mkdir(assetDir)
    const deck = await prepare(assetDir)
    for (const asset of deck.assets) {
      if ('bytes' in asset) await writeFile(join(assetDir, asset.name), asset.bytes, { flag: 'wx' })
    }
    await writeFile(join(stage, 'deck.json'), JSON.stringify(deck.manifest, null, 2) + '\n')
    await writeFile(join(stage, 'slides.html'), deck.slidesHtml)
    if (deck.deckCss) await writeFile(join(stage, 'deck.css'), deck.deckCss)
    const errors = (await lintDeck(nodeFiles(stage))).filter(issue => issue.severity === 'error')
    if (errors.length) throw new Error(errors.map(issue => issue.message).join('\n'))
    signal?.throwIfAborted()
    await rename(stage, out)
    return deck.report
  } finally { await rm(stage, { recursive: true, force: true }) }
}
