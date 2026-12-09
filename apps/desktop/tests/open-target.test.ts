import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { slidewright } from '../src/main/dialects/slidewright'
import { revealjs } from '../src/main/dialects/revealjs'
import { loadDialects } from '../src/main/dialects/loader'
import type { DeckFiles } from '@slidewright/core'
import { launchPaths, pathsFromArgs } from '../src/main/launch'
import { openTarget, slideFromSource } from '../src/main/open-target'
import { copySample } from '../../../examples/copy-sample'

let root: string
const builtins = async () => [slidewright(''), revealjs]
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'sw-open-'))) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('opens folders and their HTML by real path', async () => {
  const folder = join(root, 'deck')
  await copySample(folder)
  await symlink(join(folder, 'slides.html'), join(root, 'linked.html'))

  expect(await openTarget(folder, builtins)).toEqual({ kind: 'deck', folder })
  expect(await openTarget(join(root, 'linked.html'), builtins)).toEqual({ kind: 'deck', folder, html: 'slides.html' })
})

it('opens HTML recognized by an installed dialect', async () => {
  const profile = join(root, 'profile')
  const folder = join(root, 'deck')
  await cp('tests/fixtures/reload-plugin', join(profile, 'dialects/example'), { recursive: true })
  await mkdir(folder)
  const html = join(folder, 'content.html')
  await writeFile(html, '<section class="slide" data-id="one">One</section>')
  const registry = await loadDialects([], profile, [], folder)

  expect(await openTarget(html, async () => registry.dialects)).toEqual({ kind: 'deck', folder, html: 'content.html' })
})

it.each(['md', 'markdown', 'PPTX', 'pdf'])('imports a .%s file with its source already chosen', async ext => {
  const file = join(root, 'field notes.' + ext)
  await writeFile(file, '')

  expect(await openTarget(file, builtins)).toEqual({ kind: 'import', file })
})

it('directs loose HTML to File > Import and rejects unsupported or invalid targets', async () => {
  const html = join(root, 'page.HTM')
  const other = join(root, 'file.txt')
  await Promise.all([writeFile(html, '<h1>Hello</h1>'), writeFile(other, 'hello')])

  await expect(openTarget(html, builtins)).rejects.toThrow(/File > Import/)
  await expect(openTarget(other, builtins)).rejects.toThrow(/Choose a deck folder/)
  for (const path of ['relative.md', root + '\0.html']) await expect(openTarget(path, builtins)).rejects.toThrow(/absolute/)
  await expect(openTarget(join(root, 'missing.pdf'), builtins)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('selects an identifiable single slide and leaves multi-slide sources alone', () => {
  const ids = ['one', 'two']
  const section = (id: string) => '<section class="slide" data-id="' + id + '">Slide</section>'

  expect(slideFromSource('page.htm', section('two'), ids)).toBe('two')
  expect(slideFromSource('two.html', '<h1>Second</h1>', ids)).toBe('two')
  expect(slideFromSource('slides.html', section('one') + section('two'), ids)).toBeUndefined()
  expect(slideFromSource('unknown.html', section('other'), ids)).toBeUndefined()
})

it('keeps multiple file arguments in order, resolving each against the launching process', () => {
  const args = ['--user-data-dir', '/profile', '/editor', '--', 'deck/slides.html', 'two files.md']
  expect(pathsFromArgs(args, root, '/editor')).toEqual([join(root, 'deck/slides.html'), join(root, 'two files.md')])
})

it('finds the nearest detected ancestor and keeps the nested path used by the dialect watch list', async () => {
  const folder = join(root, 'book')
  const file = join(folder, 'slides/intro.html')
  await mkdir(join(folder, 'slides'), { recursive: true })
  await writeFile(file, '<h1>Intro</h1>')
  for (const dir of [root, folder]) await writeFile(join(dir, 'manifest.txt'), 'slides/intro.html')
  const dialect = { ...slidewright(''), detect: async (files: DeckFiles) => files.exists('manifest.txt') }

  const target = await openTarget(file, async () => [dialect])

  expect(target).toEqual({ kind: 'deck', folder, html: 'slides/intro.html' })
})

it('prefers the closest open deck over a newly detectable folder, even beyond the probe limit', async () => {
  const folder = join(root, 'book')
  const nested = join(folder, 'a/b/c/d/slides')
  await mkdir(nested, { recursive: true })
  const file = join(nested, 'intro.htm')
  await writeFile(file, 'Intro')
  const probes = vi.fn(builtins)

  const target = await openTarget(file, probes, [root, join(folder, 'a-neighbour'), folder])

  expect(target).toEqual({ kind: 'deck', folder, html: 'a/b/c/d/slides/intro.htm' })
  expect(probes).not.toHaveBeenCalled()
})

it('bounds HTML detection to four parent directories and stops before the home directory', async () => {
  const folder = join(root, 'a/b/c/d')
  await mkdir(folder, { recursive: true })
  const file = join(folder, 'intro.html')
  await writeFile(file, '')
  const probes = vi.fn(async (_folder: string) => [])

  await expect(openTarget(file, probes)).rejects.toThrow(/File > Import/)
  const byDepth = probes.mock.calls.flat()
  probes.mockClear()
  await expect(openTarget(file, probes, [], join(root, 'a/b'))).rejects.toThrow(/File > Import/)

  expect(byDepth).toEqual([folder, join(root, 'a/b/c'), join(root, 'a/b'), join(root, 'a')])
  expect(probes.mock.calls.flat()).toEqual([folder, join(root, 'a/b/c')])
})

it('resolves a cold-launch SLIDEWRIGHT_OPEN against the launch cwd before queuing it', () => {
  const cwd = join(root, 'project')
  const fromEnvironment = '../talks/Field notes.md'

  const targets = launchPaths(fromEnvironment, ['other.html'], cwd)

  expect(targets).toEqual([join(root, 'talks/Field notes.md')])
})

it('falls back to the filename for one unidentified slide and excludes ambiguous sources', () => {
  const ids = ['intro', 'index', 'slides']
  const anonymous = '<section class="slide">Intro</section>'
  const foreign = '<section class="slide" data-id="external">Intro</section>'

  const selected = [anonymous, foreign].map(source => slideFromSource('slides/intro.html', source, ids))
  const ambiguous = [slideFromSource('intro.html', anonymous + foreign, ids),
    ...['index', 'slides'].map(name => slideFromSource(name + '.html', foreign, ids))]

  expect(selected).toEqual(['intro', 'intro'])
  expect(ambiguous).toEqual([undefined, undefined, undefined])
})
