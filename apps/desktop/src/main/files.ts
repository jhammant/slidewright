import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'

export function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

/** Check each existing component, including links used as intermediate directories. */
export async function confined(root: string, path: string): Promise<string> {
  if (isAbsolute(path) || path.includes('\\') || path.includes('\0') || /^[a-z]:/i.test(path) ||
      path.split('/').includes('..')) throw new Error('Invalid relative path')
  const base = await realpath(root)
  let current = base
  for (const part of path.split('/').filter(Boolean)) {
    current = join(current, part)
    const entry = await lstat(current).catch(error => { if (!missing(error)) throw error })
    if (entry?.isSymbolicLink()) current = await realpath(current)
    const rel = relative(base, current)
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('Path outside folder')
  }
  return current
}

export async function atomicWrite(root: string, path: string, content: string | Buffer) {
  const target = await confined(root, path)
  await mkdir(dirname(target), { recursive: true })
  const temp = join(dirname(target), '.slidewright-' + randomUUID() + '.tmp')
  try {
    const info = await lstat(target).catch(error => { if (!missing(error)) throw error })
    await writeFile(temp, content, { flag: 'wx', mode: info?.mode })
    await rename(temp, target)
  } finally {
    await rm(temp, { force: true })
  }
}
