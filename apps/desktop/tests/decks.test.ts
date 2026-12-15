import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DeckDoc, lintDeck, parseManifest } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { createFolder } from '../src/main/features/decks/create'
import { serveDeck } from '../src/main/protocol'
import { DeckSession } from '../src/main/session'

let root: string
let resources: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sw-decks-'))
  resources = join(root, 'resources')
  await mkdir(join(resources, 'runtime/themes'), { recursive: true })
  await cp(resolve('../../packages/runtime/themes/default'), join(resources, 'runtime/themes/default'), { recursive: true })
  await cp(resolve('../../examples/tour'), join(resources, 'tour'), { recursive: true })
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('creates a valid two-slide deck from the title and body templates', async () => {
  const dir = join(root, 'New field notes')

  await createFolder(dir, resources, false)

  const files = nodeFiles(dir)
  expect(await lintDeck(files)).toEqual([])
  expect(parseManifest(await files.read('deck.json')).title).toBe('New field notes')
  expect(DeckDoc.parse(await files.read('slides.html')).slides().map(s => s.id)).toEqual(['title-slide', 'body-slide'])
  expect(await files.read('deck.css')).toBe('')
  expect(await files.read('.gitignore')).toContain('.slidewright/')
  expect((await stat(join(dir, 'assets'))).isDirectory()).toBe(true)
})

it('copies the sample into a new folder and refuses an existing destination', async () => {
  const dir = join(root, 'Editable copy')
  const shipped = join(resources, 'tour/slides.html')
  const source = await readFile(shipped, 'utf8')

  await createFolder(dir, resources, true)
  await writeFile(join(dir, 'slides.html'), '<!-- edited -->')

  await expect(createFolder(dir, resources, true)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(join(dir, '.gitignore'), 'utf8')).toContain('.slidewright/')
  expect(await readFile(shipped, 'utf8')).toBe(source)
  expect(await readFile(join(dir, 'slides.html'), 'utf8')).toBe('<!-- edited -->')
})

it('serves unsaved edits in every page mode and installs the agent only for editing', async () => {
  const dir = join(root, 'Preview')
  await createFolder(dir, resources, false)
  const session = await DeckSession.open(dir, { templates: join(resources, 'runtime/themes/default/templates.html') })
  try {
    await session.apply({ type: 'setText', ref: { slide: 'body-slide', k: 'heading' }, text: 'New heading' }, 'Edit text')

    for (const mode of ['edit', 'present', 'print']) {
      const response = await serveDeck('deck://' + session.id + '/__page?mode=' + mode, session, resources, 'app://editor')
      const html = await response.text()

      expect(response.status).toBe(200)
      expect(html).toContain('New heading')
      expect(html).toContain('<script src="/__runtime/runtime.js"></script>')
      expect(html.includes('src="/__editor/agent.js"')).toBe(mode === 'edit')
    }
    const page = 'deck://' + session.id + '/__page?mode=present'
    expect(await (await serveDeck(page, session, resources, 'app://editor')).text()).not.toContain('/__present/control.js')
    const controlled = await (await serveDeck(page + '&control=stage', session, resources, 'app://editor')).text()
    expect(controlled).toContain('<script src="/__present/control.js" data-editor-origin="app://editor">')
    expect(controlled.indexOf('/__present/control.js')).toBeLessThan(controlled.indexOf('/__runtime/runtime.js'))
    const glance = await (await serveDeck(page + '&control=glance&blocks=static', session, resources, 'app://editor')).text()
    expect(glance).toContain('<script src="/__present/control.js" data-editor-origin="app://editor">')
    // Comparison pages ask for whole slides; only edit pages take the switch.
    const edit = 'deck://' + session.id + '/__page?mode=edit'
    expect(await (await serveDeck(edit + '&steps=all', session, resources, 'app://editor')).text()).toMatch(/<html data-steps="all"[\s>]/)
    expect(await (await serveDeck(edit, session, resources, 'app://editor')).text()).not.toContain('data-steps="all"')
    expect(await (await serveDeck(page + '&steps=all', session, resources, 'app://editor')).text()).not.toContain('data-steps="all"')
  } finally { await session.close() }
})

it('removes a partial sample folder on a copy failure so the same destination can be retried', async () => {
  const dir = join(root, 'Sample')
  await expect(createFolder(dir, join(root, 'missing'), true)).rejects.toMatchObject({ code: 'ENOENT' })
  await createFolder(dir, resources, true)
  expect(parseManifest(await readFile(join(dir, 'deck.json'), 'utf8')).title).toBe('A tour of Slidewright')
})
