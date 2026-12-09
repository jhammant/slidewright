import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { importPdf, publishImportedDeck } from '../src/decks'
import { chartOnlyPptx, examplePptx, pixel } from './powerpoint-fixture'
import { copySample } from '../../../examples/copy-sample'

let root: string
let deck: string
const bin = fileURLToPath(new URL('../bin/slidewright.js', import.meta.url))
function cli(...args: string[]) {
  const result = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', cwd: root })
  if (result.error) throw result.error
  return result
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sw-cli-'))
  deck = join(root, 'example')
  await copySample(deck)
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('lints a sample copy as text and JSON, with a failing exit status on errors', async () => {
  const clean = cli('lint', deck, '--json')
  expect(clean.status).toBe(0)
  expect(JSON.parse(clean.stdout)).toEqual([])
  await rm(join(deck, 'assets/inlet.svg'))

  const broken = cli('lint', deck, '--json')
  const human = cli('lint', deck)

  expect(broken.status).toBe(1)
  expect(JSON.parse(broken.stdout)).toContainEqual(expect.objectContaining({
    severity: 'error', code: 'missing-asset', file: 'slides.html', slide: 'inlet', line: expect.any(Number)
  }))
  expect(human.stdout).toContain('[inlet] error Missing local asset assets/inlet.svg')
})

it('reports slide totals, steps and hidden slide IDs', () => {
  const result = cli('info', deck)
  expect(result.status).toBe(0)
  expect(result.stdout.trim().split('\n')).toEqual(['A field guide to Slidewright', 'Slides: 11', 'Steps: 6', 'Hidden slides: 1 (high-water)'])
})

it('builds one portable file with inline scripts, styles and images, and optionally keeps notes', async () => {
  const source = await readFile(join(deck, 'slides.html'), 'utf8')
  await writeFile(join(deck, 'deck.css'), 'p { background-image: url("assets/survey.svg") }')

  const result = cli('build', deck, '--out', 'field copy.html')
  const keep = cli('build', deck, '--out', 'with notes.html', '--keep-notes')

  expect([result.status, keep.status]).toEqual([0, 0])
  expect(result.stdout).toContain('File → Export… → PDF')
  const html = await readFile(join(root, 'field copy.html'), 'utf8')
  expect(html).toContain('data-mode="present"')
  expect(html).toContain('src="data:image/svg+xml;base64,')
  expect(html).toContain('url("data:image/svg+xml;base64,')
  expect(html).not.toMatch(/<(?:base|link)\b|<script[^>]*\bsrc=|(?:src|href)="(?!data:)|url\(["']?(?!data:)assets\//i)
  expect(html).not.toMatch(/<aside class="notes"|data-id="high-water"|assets\/(inlet|survey)\.svg/)
  expect(await readFile(join(root, 'with notes.html'), 'utf8')).toContain('<aside class="notes">')
  expect(await readFile(join(deck, 'slides.html'), 'utf8')).toBe(source)
})

it('keeps Morph boundaries when omitting a hidden slide from the portable file', async () => {
  const slide = (id: string, flags = '') => `<section class="slide" data-id="${id}"${flags}><p data-k="map">Inlet</p></section>`
  const source = [slide('one'), slide('two', ' data-morph'), slide('middle', ' data-hidden'), slide('three', ' data-morph')].join('\n')
  await writeFile(join(deck, 'slides.html'), source)

  const result = cli('build', deck, '--out', 'reader.html')

  expect(result.status).toBe(0)
  const html = await readFile(join(root, 'reader.html'), 'utf8')
  expect(html).toContain(slide('two', ' data-morph'))
  expect(html).toContain(slide('three'))
  expect(await readFile(join(deck, 'slides.html'), 'utf8')).toBe(source)
})

it('creates a valid starter and refuses to replace the existing sample', async () => {
  const source = await readFile(join(deck, 'slides.html'), 'utf8')
  const folder = join(root, 'starter')

  const result = cli('new', folder, '--title', 'River paths')
  const duplicate = cli('new', deck, '--title', 'Replacement')

  expect(result.status).toBe(0)
  expect(cli('info', folder).stdout).toContain('River paths\nSlides: 2')
  expect(cli('lint', folder).status).toBe(0)
  expect(duplicate.status).toBe(1)
  expect(await readFile(join(deck, 'slides.html'), 'utf8')).toBe(source)
})

it('reports warnings and creates output, then preserves that output if preflight fails', async () => {
  await writeFile(join(deck, 'slides.html'), '<section class="slide" data-id="warning"><p data-s="0">Start</p></section>')
  const output = join(root, 'result.html')

  const valid = cli('build', deck, '--out', output)
  const first = await readFile(output, 'utf8')
  await writeFile(join(deck, 'slides.html'), '<section class="slide">Missing ID</section>')
  const broken = cli('build', deck, '--out', output)

  expect(valid.status).toBe(0)
  expect(valid.stderr).toContain('warning Steps start at 1')
  expect(broken.status).toBe(1)
  expect(broken.stderr).toContain('missing data-id')
  expect(await readFile(output, 'utf8')).toBe(first)
})

it('rejects a missing output path, unsupported flags and writing over the deck source', () => {
  expect(cli('build', deck).status).toBe(1)
  expect(cli('info', deck, '--json').status).toBe(1)
  expect(cli('build', deck, '--out', join(deck, 'slides.html')).status).toBe(1)
})

it('imports a Markdown file and copies its local image into an existing empty folder', async () => {
  const out = join(root, 'outline')
  await mkdir(out)
  await writeFile(join(root, 'walk.markdown'), '# Harbour\n![map](map.png) ![sky](https://example.invalid/sky.jpg)\n## Route')
  await writeFile(join(root, 'map.png'), pixel())

  const result = cli('import', 'walk.markdown', '--out', out, '--title', 'Winter walk')

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('Slide 1: Skipped image')
  expect(cli('lint', out, '--json').stdout.trim()).toBe('[]')
  expect(cli('info', out).stdout).toContain('Winter walk\nSlides: 2')
  expect(await readFile(join(out, 'assets/image-1.png'))).toEqual(pixel())
})

it('reports missing and escaping images while publishing a lint-clean deck', async () => {
  const dir = join(root, 'outline')
  await mkdir(dir)
  await writeFile(join(dir, 'walk.md'), '# Cover\n![lost](lost.png) ![external](link.png)')
  await symlink(join(root, 'example/deck.json'), join(dir, 'link.png'))

  const result = cli('import', 'outline/walk.md', '--out', 'converted')

  expect(result.status).toBe(0)
  expect(result.stdout).toMatch(/lost.png[\s\S]*link.png/)
  expect(cli('lint', 'converted', '--json').stdout.trim()).toBe('[]')
  expect(await readdir(join(root, 'converted/assets'))).toEqual([])
})

it('imports PowerPoint with a report and preserves an occupied destination', async () => {
  const source = await readFile(join(deck, 'slides.html'), 'utf8')
  await writeFile(join(root, 'walk.pptx'), examplePptx())

  const imported = cli('import', 'walk.pptx', '--out', 'converted')
  const occupied = cli('import', 'walk.pptx', '--out', deck)

  expect(imported.status).toBe(0)
  expect(imported.stdout).toMatch(/Slide 1: Chart/)
  expect(cli('info', 'converted').stdout).toContain('Slides: 2')
  expect(cli('lint', 'converted', '--json').stdout.trim()).toBe('[]')
  expect(occupied.status).toBe(1)
  expect(await readFile(join(deck, 'slides.html'), 'utf8')).toBe(source)
})

it('fails clearly for a bad package without leaving a deck folder', async () => {
  await writeFile(join(root, 'broken.pptx'), 'not a presentation')

  const result = cli('import', 'broken.pptx', '--out', 'converted')

  expect(result.status).toBe(1)
  expect(result.stderr.trim()).toBe('This file is not a PowerPoint package.')
  expect(await readdir(root)).not.toContain('converted')
})


it('uses the source filename for a chart-only deck and prints one report line for both slides', async () => {
  await writeFile(join(root, 'Inlet study.pptx'), chartOnlyPptx())

  const result = cli('import', 'Inlet study.pptx', '--out', 'converted')

  expect(result.status).toBe(0)
  expect(result.stdout.trim().split('\n').slice(1)).toEqual(['Slides 1, 2: Chart shown as a placeholder.'])
  expect(cli('info', 'converted').stdout).toContain('Inlet study\nSlides: 2')
  expect(cli('lint', 'converted').status).toBe(0)
})

it('directs PDF imports to the app even without an output argument', () => {
  const file = 'field-notes.PDF'

  const result = cli('import', file)

  expect(result.status).toBe(1)
  expect(result.stderr.trim()).toBe('PDF import needs the Slidewright app (File > Import…).')
})

it('publishes a PDF conversion as an ordinary deck that passes the CLI linter', async () => {
  const folder = join(root, 'map')
  const pdf = importPdf({ title: 'Map', pages: [{ width: 600, height: 400, png: pixel(), items: [] }] })

  await publishImportedDeck(folder, async () => pdf)
  const checked = cli('lint', folder)

  expect(checked.status).toBe(0)
  expect(checked.stdout.trim()).toBe('No issues found.')
  expect(await readFile(join(folder, 'assets/page-1.png'))).toEqual(Buffer.from(pixel()))
})

it('cleans up streamed page assets when an import is cancelled before publication', async () => {
  const folder = join(root, 'map')
  const controller = new AbortController()
  const original = await readdir(root)

  const pending = publishImportedDeck(folder, async assetDir => {
    const deck = importPdf({ title: 'Map', pages: [{ width: 600, height: 400, png: pixel(), items: [] }] })
    await writeFile(join(assetDir, 'page-1.png'), pixel())
    controller.abort()
    return { ...deck, assets: [] }
  }, controller.signal)

  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(await readdir(root)).toEqual(original)
})

it('describes a cut and exports a portable deck opening on that cut', async () => {
  const out = join(root, 'short.html')
  const info = cli('info', deck, '--route', 'short-walk')
  const result = cli('export', deck, '--out', out, '--route', 'short-walk')

  expect([info.status, result.status]).toEqual([0, 0])
  expect(info.stdout).toContain('Slides: 6')
  const html = await readFile(out, 'utf8')
  expect(html).toContain('data-route="short-walk"')
  expect(html).toContain('data-id="folder"')
  expect(html).toContain('"full-walk"')
  expect(cli('info', deck, '--route', 'missing').stderr).toContain('Unknown route')
})

it('reports the same hidden slides across cuts and counts visible route exclusions separately', () => {
  const full = cli('info', deck)
  const cut = cli('info', deck, '--route', 'short-walk')

  expect(full.stdout).toContain('Hidden slides: 1 (high-water)')
  expect(cut.stdout).toContain('Hidden slides: 1 (high-water)')
  expect(cut.stdout).toContain('Left out of this route: 4')
})
