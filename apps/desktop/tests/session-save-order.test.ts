import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeckSession } from '../src/main/session'
import { copySample } from '../../../examples/copy-sample'

// Each write of slides.html records whether the block script it references was on disk at that moment.
const seen = vi.hoisted(() => ({ dir: '', slidesWritten: [] as boolean[] }))
vi.mock('../src/main/files', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/main/files')>()
  return { ...actual, atomicWrite: async (...args: Parameters<typeof actual.atomicWrite>) => {
    if (args[1] === 'slides.html') seen.slidesWritten.push(existsSync(join(seen.dir, 'blocks/tally.js')))
    return actual.atomicWrite(...args)
  } }
})

const templates = resolve('../../packages/runtime/themes/default/templates.html')
const heading = '>A field guide to Slidewright</h1>'
const markup = '<div data-block="tally" data-k="tally">0</div>'

describe('DeckSession save order', () => {
  let session: DeckSession
  beforeEach(async () => {
    seen.dir = await mkdtemp(join(tmpdir(), 'sw-save-order-'))
    seen.slidesWritten = []
    await copySample(seen.dir)
    session = await DeckSession.open(seen.dir, { templates, debounce: 40 })
  })
  afterEach(async () => {
    await session.close()
    await rm(seen.dir, { recursive: true, force: true })
  })

  it('writes a new block script before the slides that use it, and removes it only after them', async () => {
    // Arrange
    const source = await readFile(join(seen.dir, 'slides.html'), 'utf8')
    const changes = new Map([['slides.html', Buffer.from(source.replace(heading, heading + markup))],
      ['blocks/tally.js', Buffer.from("deck.block('tally', () => {})\n")]])

    // Act
    await session.batch('Add a block', ['blocks/tally.js'], async () => ({ doc: session.doc, changes }))
    await session.flush()
    await session.travel(false)
    await session.flush()

    // Assert
    expect(seen.slidesWritten).toEqual([true, true])
    expect(existsSync(join(seen.dir, 'blocks/tally.js'))).toBe(false)
    expect(await readFile(join(seen.dir, 'slides.html'), 'utf8')).toBe(source)
  })
})
