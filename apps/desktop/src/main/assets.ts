import { basename, extname, dirname } from 'node:path'
import { mkdir, open, rm } from 'node:fs/promises'
import { confined } from './files'

export const images = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg']
export const videos = ['mp4', 'webm']

export async function copyAsset(dir: string, filename: string, bytes: Buffer, video: boolean,
  reserved?: ReadonlyMap<string, Buffer>) {
  const name = basename(filename.replaceAll('\\', '/'))
  const ext = extname(name).slice(1).toLowerCase()
  if (!(video ? videos : images).includes(ext)) throw new Error('Choose a supported ' + (video ? 'video' : 'image') + ' file')
  const stem = basename(name, extname(name)).normalize('NFKD').replace(/[^a-z0-9-]+/gi, '-')
    .replace(/^-+|-+$/g, '').slice(0, 80) || 'media'
  for (let i = 1; ; i++) {
    const path = 'assets/' + stem + (i === 1 ? '' : '-' + i) + '.' + ext
    if (reserved?.has(path)) continue
    const dest = await confined(dir, path)
    await mkdir(dirname(dest), { recursive: true })
    let handle
    try { handle = await open(dest, 'wx') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    try {
      await handle.writeFile(bytes)
      await handle.close()
      return path
    } catch (error) {
      await handle.close()
      await rm(dest, { force: true })
      throw error
    }
  }
}
