import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onePerItem } from '../src/renderer/elements'
import { DeckSession } from '../src/main/session'
import { copySample } from '../../../examples/copy-sample'

const templates = resolve('../../packages/runtime/themes/default/templates.html')
describe('DeckSession with a real deck folder', () => {
  let dir: string
  let session: DeckSession
  let source: string
  let manifest: string
  const disk = (file = 'slides.html') => readFile(join(dir, file), 'utf8')
  const errors: Error[] = []
  beforeEach(async () => {
    errors.length = 0
    dir = await mkdtemp(join(tmpdir(), 'sw-session-'))
    await copySample(dir)
    source = await disk()
    manifest = await disk('deck.json')
    session = await DeckSession.open(dir, { templates, debounce: 40, error: error => errors.push(error) })
  })
  afterEach(async () => {
    await session?.close()
    await rm(dir, { recursive: true, force: true })
    expect(errors).toEqual([])
  })

  it('saves one text splice and restores exact bytes on undo and redo', async () => {
    const ref = { slide: 'welcome', k: 'title' }
    const changed = source.replace('>A field guide to Slidewright</h1>', '>A &amp; B</h1>')

    await session.apply({ type: 'setText', ref, text: 'A & B' }, 'Edit text')

    expect(Object.keys(session.state.patch.html)).toEqual(['welcome'])
    await vi.waitFor(async () => expect(await disk()).toBe(changed))
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(source)
    expect(session.state.redo).toBe('Edit text')
    await session.travel(true)
    await session.flush()
    expect(await disk()).toBe(changed)
  })

  it('turns deck-wide step focus on and off in deck.json as undoable edits', async () => {
    // Arrange
    const expected = manifest.trimEnd().replace(/\n}$/, ',\n  "focus": "step"\n}') + manifest.slice(manifest.trimEnd().length)

    // Act
    await session.setDeckFocus(true)
    await session.setDeckFocus(true)
    await session.flush()
    const on = await disk('deck.json')
    const label = session.state.undo
    await session.setDeckFocus(false)
    await session.flush()

    // Assert
    expect(on).toBe(expected)
    expect(label).toBe('Soften earlier steps')
    expect(session.state.manifest.focus).toBeUndefined()
    expect(await disk('deck.json')).toBe(manifest)
  })

  it('undoes the key and CSS from a gesture together and keeps later edits on the same key', async () => {
    const ref = { slide: 'folder', path: [2] }

    await session.commitGeometry({ type: 'moveCommit', ref, x: 21, y: -4 })
    await session.flush()

    expect(session.doc.element(ref)).toMatchObject({ k: 'ul', style: { translate: '21px -4px' } })
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(source)
    expect(session.state.undo).toBeNull()
  })

  it('moves a selection in one transaction and rejects a partially invalid batch', async () => {
    const moves = ['title', 'lede'].map((k, i) => ({
      type: 'moveCommit' as const, ref: { slide: 'welcome', k }, x: 20 + i * 10, y: 8
    }))

    await expect(session.commitGeometry([...moves, { ...moves[0]!, x: NaN }])).rejects.toThrow('Invalid position')
    expect(session.state.undo).toBeNull()
    await session.commitGeometry(moves, 'Move elements')
    await session.flush()

    expect(session.doc.element(moves[1]!.ref)?.style.translate).toBe('30px 8px')
    expect(await disk()).toContain('20px 8px')
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(source)
    expect(session.state.undo).toBeNull()
  })

  it('saves one validated slide source edit and rejects stale or malformed replacements without touching disk', async () => {
    const original = session.doc.slideHtml('welcome')
    const edited = original.replace('>A field guide to Slidewright</h1>', '>Into the inlet</h1>')

    await expect(session.applySlideSource('welcome', original, original.replace('</h1>', ''))).rejects.toThrow()
    expect(session.state.undo).toBeNull()
    await session.applySlideSource('welcome', original, edited)
    await expect(session.applySlideSource('welcome', original, original)).rejects.toThrow('slide changed')
    await session.flush()

    expect(await disk()).toBe(source.replace(original, edited))
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(source)
    expect(session.state.undo).toBeNull()
  })

  it('undoes all item steps in one entry', async () => {
    const list = session.doc.element({ slide: 'folder', path: [2] })!

    await session.apply(onePerItem(list, 0), 'One step per item')
    await session.flush()

    expect(session.doc.element(list.ref)!.children.map(el => el.step)).toEqual(list.children.map((_, i) => i + 1))
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(source)
    expect(session.state.undo).toBeNull()
  })

  it('imports an asset and its new reference as one undoable change across disk and the preview', async () => {
    const ref = { slide: 'welcome', k: 'map' }
    const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')

    await session.importAsset('welcome', ref, 'survey.svg', bytes)
    await session.flush()

    const path = 'assets/survey-2.svg'
    expect(session.doc.element(ref)!.attrs.src).toBe(path)
    expect(await session.files.readBytes(path)).toEqual(bytes)
    expect(await readFile(join(dir, path))).toEqual(bytes)
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(source)
    await expect(readFile(join(dir, path))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(session.state.undo).toBeNull()
    await session.travel(true)
    await session.flush()
    expect(await readFile(join(dir, path))).toEqual(bytes)
  })

  it('inserts into slide content before notes and rewrites CSS backgrounds on replacement', async () => {
    const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
    const inserted = await session.importAsset('welcome', null, 'walk.svg', bytes)
    const withImage = session.doc.source

    expect(session.doc.elements('welcome').at(-1)?.ref).toEqual(inserted)
    expect(session.doc.slideHtml('welcome')).toMatch(/walk\.svg"[^>]*>\s*<aside class="notes">/)
    const background = { slide: 'inlet', path: [1] }
    await session.importAsset('inlet', background, 'walk.svg', bytes)
    await session.flush()

    expect(session.doc.element(background)).toMatchObject({ k: 'div', style: { 'background-image': 'url(assets/walk-2.svg)' } })
    await session.travel(false)
    expect(session.doc.source).toBe(withImage)
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(source)
  })

  it('creates exactly one backup with the original manifest and slides', async () => {
    await session.rename('A different title')
    await session.apply({ type: 'deleteSlide', id: 'folder' }, 'Delete')
    await session.flush()

    const backup = '.slidewright/backup'
    const folders = await readdir(join(dir, backup))
    expect(folders).toHaveLength(1)
    expect(await disk(join(backup, folders[0]!, 'deck.json'))).toBe(manifest)
    expect(await disk(join(backup, folders[0]!, 'slides.html'))).toBe(source)
    expect(await disk('deck.json')).toBe(manifest.replace('A field guide to Slidewright', 'A different title'))
  })

  it('keeps a group atomic when a later operation fails', async () => {
    const pending = session.apply([{ type: 'duplicateSlide', id: 'welcome' },
      { type: 'deleteSlide', id: 'does-not-exist' }], 'Group')

    await expect(pending).rejects.toThrow('Unknown slide')
    expect(session.doc.source).toBe(source)
    expect(session.state.undo).toBeNull()
  })

  it('recognises an external edit, lints it, patches its slide and restores it on undo', async () => {
    const changed = source.replace('assets/survey.svg', 'assets/unavailable.svg')

    await writeFile(join(dir, 'slides.html'), changed)

    await vi.waitFor(() => expect(session.state.undo).toBe('Changed outside Slidewright'), { timeout: 4000 })
    expect(Object.keys(session.state.patch.html)).toEqual(['welcome'])
    expect(session.state.issues.some(i => i.code === 'missing-asset')).toBe(true)
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(source)
    expect(session.state.issues).toEqual([])
  })

  it('suppresses self writes by content, including a subsequent identical external write', async () => {
    await session.apply({ type: 'duplicateSlide', id: 'welcome' }, 'Duplicate')
    await session.flush()
    const revision = session.state.revision

    await writeFile(join(dir, 'slides.html'), session.doc.source)
    // Observe beyond chokidar's atomic rename coalescing interval.
    await new Promise(resolve => setTimeout(resolve, 350))

    expect(session.state.revision).toBe(revision)
    await session.travel(false)
    expect(session.state.undo).toBeNull()
  })

  it('preserves an unsaved local version in history when the disk changes before a flush', async () => {
    await session.apply({ type: 'deleteSlide', id: 'inlet' }, 'Delete')
    const local = session.doc.source
    const external = source + '<!-- external -->\n'

    await writeFile(join(dir, 'slides.html'), external)
    await session.flush()

    expect(await disk()).toBe(external)
    await session.travel(false)
    await session.flush()
    expect(await disk()).toBe(local)
  })

  it('reloads for external CSS and restores its original bytes on undo', async () => {
    const css = await disk('deck.css')
    const reload = session.state.reload

    await writeFile(join(dir, 'deck.css'), css + '\n/* change */')

    await vi.waitFor(() => expect(session.state.reload).toBeGreaterThan(reload), { timeout: 4000 })
    expect(session.state.undo).toBe('Changed outside Slidewright')
    await session.travel(false)
    await session.flush()
    expect(await disk('deck.css')).toBe(css)
  })

  it('restores exact binary asset bytes after an external change', async () => {
    const file = join(dir, 'assets/inlet.svg')
    const original = await readFile(file)

    await writeFile(file, Buffer.from([0, 255, 127, 128]))

    await vi.waitFor(() => expect(session.state.undo).toBe('Changed outside Slidewright'), { timeout: 4000 })
    await session.travel(false)
    await session.flush()
    expect(await readFile(file)).toEqual(original)
  })

  it('keeps invalid external JSON undoable and displays its lint issue with a usable preview', async () => {
    await writeFile(join(dir, 'deck.json'), '{"title":')

    await vi.waitFor(() => expect(session.state.issues.some(issue => issue.code === 'invalid-json')).toBe(true), { timeout: 4000 })
    expect(await session.previewFiles.read('deck.json')).toBe(manifest)
    await session.travel(false)
    await session.flush()
    expect(await disk('deck.json')).toBe(manifest)
  })

  it('changes the thumbnail version of following slides when a visible folio changes', async () => {
    const before = session.thumbnailKey('inlet')
    const unchanged = session.thumbnailKey('welcome')

    await session.apply({ type: 'setSlideHidden', id: 'folder', hidden: true }, 'Hide')
    expect(session.thumbnailKey('welcome')).toBe(unchanged)
    expect(session.thumbnailKey('inlet')).toBe(before)
    await session.apply({ type: 'setSlideHidden', id: 'welcome', hidden: true }, 'Hide')
    expect(session.thumbnailKey('inlet')).not.toBe(before)
  })

  it('inserts repeated templates and pastes slide HTML with unique ids', async () => {
    const [first] = await session.insertTemplate('title-slide', 1)
    const [second] = await session.insertTemplate('title-slide', 2)
    const [pasted] = await session.insert([session.doc.slideHtml('welcome')], 3, 'Paste')

    expect(session.state.patch.order.slice(0, 4)).toEqual(['welcome', first, second, pasted])
    expect(new Set(session.state.patch.order).size).toBe(session.doc.slides().length)
    expect(session.doc.slideHtml(pasted!)).toBe(session.doc.slideHtml('welcome').replace('data-id="welcome"', 'data-id="' + pasted + '"'))
  })
})
