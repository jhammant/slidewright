import { constants } from 'node:fs'
import { copyFile, lstat, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { missing } from '../../files'

async function existing(path: string) {
  const entry = await lstat(path).catch(error => { if (!missing(error)) throw error })
  if (entry && !entry.isFile()) throw new Error('Expected a regular image file at ' + path)
  return !!entry
}

export async function existingPngs(folder: string, names: string[]) {
  const present = await Promise.all(names.map(name => existing(join(folder, name))))
  return names.filter((_, index) => present[index])
}

export async function writePngs(folder: string, names: string[], replacements: string[],
  capture: (index: number) => Promise<Buffer>) {
  const stage = await mkdtemp(join(folder, '.slidewright-png-'))
  const backedUp: string[] = []
  const published: string[] = []
  let clean = true
  try {
    for (const [i, name] of names.entries()) await writeFile(join(stage, name), await capture(i))
    for (const name of names) {
      const path = join(folder, name)
      if (await existing(path)) {
        if (!replacements.includes(name)) throw new Error('A file appeared at the destination. Review the export again.')
        await rename(path, join(stage, name + '.backup'))
        backedUp.push(name)
      }
      await copyFile(join(stage, name), path, constants.COPYFILE_EXCL)
      published.push(name)
    }
  } catch (error) {
    try {
      for (const name of published) await rm(join(folder, name))
      for (const name of backedUp) await rename(join(stage, name + '.backup'), join(folder, name))
    } catch (recovery) {
      clean = false
      throw new Error('Could not restore every image. Backup files are in ' + stage, { cause: recovery })
    }
    throw error
  } finally {
    if (clean) await rm(stage, { recursive: true, force: true })
  }
}
