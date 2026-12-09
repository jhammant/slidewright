import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createStarter } from 'slidewright/decks'

export async function createFolder(path: string, resources: string, sample: boolean) {
  if (!sample) return createStarter(path, basename(path))
  await mkdir(path)
  const tour = join(resources, 'tour')
  try {
    for (const entry of await readdir(tour)) {
      await cp(join(tour, entry), join(path, entry), { recursive: true, force: false, errorOnExist: true })
    }
    await writeFile(join(path, '.gitignore'), '.slidewright/\n', { flag: 'a' })
  } catch (error) {
    await rm(path, { recursive: true, force: true })
    throw error
  }
}
