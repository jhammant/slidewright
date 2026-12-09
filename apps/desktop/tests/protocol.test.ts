import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { requestPath, resource, serveDeck } from '../src/main/protocol'
import { atomicWrite } from '../src/main/files'

it.each(['../private', '%2e%2e/private', 'assets%2f..%2fsecret', '%2fetc/passwd', '%5cwindows', '.slidewright/backup/file', '%00'])
  ('refuses an unsafe protocol path %s', path => {
    expect(() => requestPath('deck://session/' + path)).toThrow()
  })

it('decodes a deck-relative resource name without its query string', () => {
  expect(requestPath('deck://session/assets/hello%20world.png?v=test')).toBe('assets/hello world.png')
})

let root: string
let deck: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sw-protocol-'))
  deck = join(root, 'deck')
  await mkdir(deck)
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('confines reads and writes through symlinked directories', async () => {
  await writeFile(join(root, 'outside.txt'), 'private')
  await symlink(root, join(deck, 'link'))

  await expect(resource(deck, 'link/outside.txt')).rejects.toThrow('outside folder')
  await expect(atomicWrite(deck, 'link/outside.txt', 'oops')).rejects.toThrow('outside folder')
  expect(await readFile(join(root, 'outside.txt'), 'utf8')).toBe('private')
})

it('serves local assets with their media type', async () => {
  await writeFile(join(deck, 'theme.css'), '.slide {}')

  const response = await resource(deck, 'theme.css')

  expect(response.headers.get('Content-Type')).toBe('text/css')
  expect(await response.text()).toBe('.slide {}')
})

it('rejects a request with no matching session', async () => {
  const response = await serveDeck('deck://other/__page', undefined, root, 'app://editor')
  expect(response.status).toBe(404)
})
