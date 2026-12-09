import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { nodeFiles } from '../src/node.js'

let temp: string
let root: string
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'slidewright-'))
  root = join(temp, 'deck')
  await mkdir(join(root, 'assets'), { recursive: true })
  await writeFile(join(temp, 'outside'), 'outside')
})
afterEach(async () => { await rm(temp, { recursive: true, force: true }) })

it('reads, writes and recursively lists deck-relative files', async () => {
  const files = nodeFiles(root)
  await files.write('slides.html', '<!-- text -->')
  await files.write('assets/img.svg', '<svg/>')
  expect(await files.read('slides.html')).toBe('<!-- text -->')
  expect([...await files.readBytes('assets/img.svg')]).toEqual([...new TextEncoder().encode('<svg/>')])
  expect(await files.exists('./assets/img.svg')).toBe(true)
  expect(await files.exists('absent')).toBe(false)
  expect(await files.list('.')).toEqual(['assets/img.svg', 'slides.html'])
  expect(await files.list('assets')).toEqual(['assets/img.svg'])
})

it('refuses traversal, absolute paths, escaping symlinks and writes through dangling links', async () => {
  const files = nodeFiles(root)
  await symlink(temp, join(root, 'outside-dir'))
  await symlink(join(temp, 'missing'), join(root, 'dangling'))
  for (const path of ['../outside', join(temp, 'outside'), 'assets/../../outside', 'outside-dir/outside']) {
    await expect(files.read(path)).rejects.toThrow()
    await expect(files.readBytes(path)).rejects.toThrow()
    await expect(files.write(path, 'changed')).rejects.toThrow()
    await expect(files.exists(path)).rejects.toThrow()
  }
  await expect(files.write('dangling', 'changed')).rejects.toThrow()
  await expect(files.list('.')).rejects.toThrow()
  expect(await readFile(join(temp, 'outside'), 'utf8')).toBe('outside')
  await expect(readFile(join(temp, 'missing'))).rejects.toThrow()
})

it('lists a deck-internal alias under its requested name and terminates on directory cycles', async () => {
  const files = nodeFiles(root)
  await files.write('assets/a.txt', 'a')
  await symlink(join(root, 'assets'), join(root, 'media'))
  await symlink(join(root, 'assets'), join(root, 'assets', 'loop'))
  expect(await files.list('media')).toEqual(['media/a.txt'])
  expect(await files.list('')).toEqual(['assets/a.txt', 'media/a.txt'])
})
