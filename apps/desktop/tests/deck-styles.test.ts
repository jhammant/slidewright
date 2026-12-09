import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DeckSession } from '../src/main/session'
import { validateDeckStyles } from '../src/shared/deck-styles'
import { catalog } from '../src/shared/commands'

it.each([
  ['.slide { color: red', /opening brace/],
  ['} .slide {', /closing brace/],
  ['@import "https://example.invalid/a.css";', /local file/],
  ['@IMPORT /* note */ url(//example.invalid/a.css);', /local file/],
  [String.raw`@\69mport u\72l("h\74tps://example.invalid/a.css");`, /local file/],
  ['é'.repeat(262145), /512 KiB/]
] as const)('rejects invalid CSS (%#)', (css, message) => {
  const problem = validateDeckStyles(css)

  expect(problem).toMatch(message)
})

it('accepts nested rules, local imports and literal braces in CSS strings, escapes and comments', () => {
  const css = String.raw`@import url("assets/local.css"); /* } */ @media screen { .a\{::before { content: "} @import 'https://example.invalid'"; } }`

  expect(validateDeckStyles(css)).toBeUndefined()
})

let dir: string
let deck: DeckSession
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'sw-styles-')) })
afterEach(async () => { await deck?.close(); await rm(dir, { recursive: true, force: true }) })
async function openNative() {
  await writeFile(join(dir, 'slides.html'), '<section class="slide" data-id="one"></section>')
  await writeFile(join(dir, 'deck.json'), '{"format":"slidewright/1","title":"Field guide"}')
  deck = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html') })
}

it('creates the stylesheet on first apply, refreshes previews, saves a version and undoes creation in one step', async () => {
  await openNative()
  const css = '.slide { color: olive; }\n'
  const initialKey = deck.thumbnailKey('one')
  const reload = deck.state.reload
  const disk = () => readFile(join(dir, 'deck.css'), 'utf8')

  await expect(deck.applyDeckStyles('deck.css', null, '.slide {')).rejects.toThrow(/brace/)
  await expect(disk()).rejects.toMatchObject({ code: 'ENOENT' })
  expect(deck.state.undo).toBeNull()
  await deck.applyDeckStyles('deck.css', null, css)
  await deck.flush()

  expect(await disk()).toBe(css)
  expect(deck.state.reload).toBeGreaterThan(reload)
  expect(deck.thumbnailKey('one')).not.toBe(initialKey)
  const [version] = await deck.versions.list()
  expect(version?.reason).toBe('styles')
  expect((await deck.versions.store.read(version!.id)).bytes.get('deck.css')?.toString()).toBe(css)
  expect(await deck.travel(false)).toBe('Edit deck styles')
  await deck.flush()
  await expect(disk()).rejects.toMatchObject({ code: 'ENOENT' })
  expect(deck.state.undo).toBeNull()
  expect(deck.thumbnailKey('one')).toBe(initialKey)
  await deck.travel(true)
  await deck.flush()
  expect(await disk()).toBe(css)
})

it('protects a stylesheet created outside the editor while a draft is open', async () => {
  await openNative()
  await writeFile(join(dir, 'deck.css'), '/* From another editor */')

  await expect(deck.applyDeckStyles('deck.css', null, '.slide {}')).rejects.toThrow(/changed/)

  expect(deck.state.stylesheet?.source).toBe('/* From another editor */')
})

it('refuses file creation if the manifest no longer describes a valid deck', async () => {
  await openNative()
  await writeFile(join(dir, 'deck.json'), '{')

  await expect(deck.applyDeckStyles('deck.css', null, '.slide {}')).rejects.toThrow()

  await expect(readFile(join(dir, 'deck.css'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(deck.state.stylesheet).toBeUndefined()
})

it('omits Deck Styles for a dialect without a stylesheet and rejects direct requests', async () => {
  await writeFile(join(dir, 'index.html'), await readFile(resolve('tests/fixtures/reveal-flat/index.html')))
  deck = await DeckSession.open(dir, { templates: '' })

  const commands = catalog({ deck: deck.state, active: null, selected: [] })

  expect(deck.dialect.id).toBe('revealjs')
  expect(commands.some(c => c.id === 'deckStyles')).toBe(false)
  await expect(deck.applyDeckStyles('deck.css', null, '.slide {}')).rejects.toThrow(/no editable stylesheet/)
})
