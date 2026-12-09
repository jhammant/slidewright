import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceReview, suspendVoice } from '../src/main/features/voice/review'
import type { VoiceEvent, VoiceState } from '../src/shared/voice'

let dir: string
let reviews: VoiceReview[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sw-voice-'))
  await mkdir(join(dir, 'profile'))
  await helper()
})
afterEach(async () => {
  for (const review of reviews) await review.close()
  reviews = []
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

// A stand-in for slidewright-speech. FAKE_MODE picks the script; every command and exit goes to the log.
async function helper() {
  const path = join(dir, 'fake speech')
  await writeFile(path, `#!${process.execPath}
const fs = require('node:fs')
const log = line => fs.appendFileSync(${JSON.stringify(join(dir, 'helper.log'))}, line + '\\n')
const send = event => console.log(JSON.stringify(event))
const mode = process.env.FAKE_MODE || 'talk'
if (process.argv[2] === 'check') { send({ available: true }); process.exit(0) }
log('listen ' + process.argv.slice(3).join(' '))
process.on('exit', () => log('exit'))
if (mode.startsWith('error:')) { send({ type: 'error', code: mode.slice(6), message: 'refused' }); process.exit(1) }
send({ type: 'preparing', progress: 0.5 })
// A microphone that is not connected falls back to the system default, as the real helper does.
const device = process.argv.indexOf('--device')
send({ type: 'ready', locale: 'en-GB', device: process.argv[device + 1] === 'desk' && device > 0 ? 'Desk microphone' : 'Built-in microphone' })
send({ type: 'started', at: Date.now() - 1000 })
if (mode === 'crash') setTimeout(() => process.exit(3), 30)
if (mode === 'talk') setTimeout(() => send({ type: 'final', text: 'this heading', start: 0.2, end: 0.9,
  words: [{ text: 'this', start: 0.2, end: 0.5 }, { text: 'heading', start: 0.6, end: 0.9 }] }), 20)
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  log(line)
  if (line === 'stop') {
    send({ type: 'final', text: 'is too long', start: 1.2, end: 1.9, words: [] })
    send({ type: 'stopped' })
    process.exit(0)
  }
})
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  vi.stubEnv('SLIDEWRIGHT_SPEECH', path)
}

function open(name = 'deck') {
  const events: VoiceEvent[] = []
  const errors: unknown[] = []
  const review = new VoiceReview(join(dir, 'profile'), () => ({ id: name + '-id', dir: join(dir, name) }), e => events.push(e), e => errors.push(e), 5)
  reviews.push(review)
  const state = () => events.filter(e => 'state' in e).map(e => (e as { state: VoiceState | null }).state).at(-1)
  async function until(test: (state: VoiceState | null | undefined) => boolean) {
    await vi.waitFor(() => { if (!test(state())) throw new Error('Waiting for the review: ' + JSON.stringify(state())) }, { timeout: 4000, interval: 10 })
    return state()
  }
  return { review, r: review.requests, events, errors, state, until }
}
const log = async () => (await readFile(join(dir, 'helper.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean)
const target = { slide: 'intro', step: 0, ref: { slide: 'intro', path: [0], k: 'title' }, tag: 'h1', label: 'Heading “Hello”', point: { x: 10, y: 20 } }
const draftFiles = async () => readdir(join(dir, 'profile/voice-review')).catch(() => [])

describe('voice review lifecycle', () => {
  it('listens, records speech and clicks on one clock, and turns them into notes on Done', async () => {
    // Arrange
    const { r, until, events } = open()

    // Act
    await r.voiceStart({ slide: 'intro', step: 0 }, 'en-GB')
    await until(s => !!s?.session.utterances.length)
    await r.voicePin(target)
    await r.voiceStop()

    // Assert
    const state = await until(s => s?.phase === 'notes')
    expect(state!.session.saved.map(n => [n.slide, n.text])).toEqual([['intro', 'this heading [1] is too long']])
    expect(state!.session.saved[0]!.pins[0]).toMatchObject({ n: 1, label: 'Heading “Hello”', ref: target.ref })
    expect(events.some(e => 'state' in e && e.state?.progress === 0.5)).toBe(true)
    expect(await log()).toEqual(['listen --locale en-GB', 'pause', 'stop', 'exit'])
  })

  it('releases the microphone while paused and starts a fresh helper on resume, keeping one clock', async () => {
    // Arrange
    const { r, until } = open()
    await r.voiceStart({ slide: 'intro', step: 0 })
    await until(s => s?.session.utterances.length === 1)

    // Act
    await r.voicePause()
    const paused = await until(s => s?.phase === 'paused')
    await r.voicePin(target)
    await r.voiceResume()
    await until(s => s?.phase === 'listening' && s.session.utterances.length === 3)

    // Assert
    expect(await log()).toEqual(['listen ', 'pause', 'stop', 'exit', 'listen '])
    expect(paused!.session.utterances.map(u => u.text)).toEqual(['this heading', 'is too long'])
    const starts = (await until(() => true))!.session.utterances.map(u => u.start)
    expect(starts[2]!).toBeGreaterThan(starts[0]!)
    expect((await until(() => true))!.session.pins).toHaveLength(1)
  })

  it('listens with the chosen microphone and names the one in use, falling back to the system default', async () => {
    // Arrange
    const chosen = open('one'), missing = open('two')

    // Act
    await chosen.r.voiceStart({ slide: 'intro', step: 0 }, undefined, 'desk')
    const desk = await chosen.until(s => s?.phase === 'listening')
    await chosen.r.voiceStop()
    await missing.r.voiceStart({ slide: 'intro', step: 0 }, undefined, 'unplugged')
    const fallback = await missing.until(s => s?.phase === 'listening')

    // Assert
    expect(desk!.microphone).toBe('Desk microphone')
    expect(fallback!.microphone).toBe('Built-in microphone')
    expect((await log()).filter(line => line.startsWith('listen'))).toEqual(['listen --device desk', 'listen --device unplugged'])
  })

  it('switches microphone while listening without losing what was said or the clock', async () => {
    // Arrange
    const { r, until } = open()
    await r.voiceStart({ slide: 'intro', step: 0 })
    const before = await until(s => s?.phase === 'listening' && s.session.utterances.length === 1)

    // Act
    await r.voiceMicrophone('desk')
    const after = await until(s => s?.phase === 'listening' && s.microphone === 'Desk microphone' && s.session.utterances.length === 3)

    // Assert
    expect(before!.microphone).toBe('Built-in microphone')
    expect(await log()).toEqual(['listen ', 'pause', 'stop', 'exit', 'listen --device desk'])
    expect(after!.session.origin).toBe(before!.session.origin)
    expect(after!.session.utterances.map(u => u.text)).toEqual(['this heading', 'is too long', 'this heading'])
    expect(after!.session.utterances[2]!.start).toBeGreaterThan(after!.session.utterances[0]!.start)
  })

  it('remembers a microphone chosen while paused and uses it on resume', async () => {
    // Arrange
    const { r, until } = open()
    await r.voiceStart({ slide: 'intro', step: 0 }, undefined, 'desk')
    await until(s => s?.phase === 'listening')
    await r.voicePause()
    await until(s => s?.phase === 'paused')

    // Act
    await r.voiceMicrophone(null)
    const paused = await until(() => true)
    await r.voiceResume()
    const resumed = await until(s => s?.phase === 'listening' && s.microphone !== undefined)

    // Assert
    expect(paused!.phase).toBe('paused')
    expect(await log()).toEqual(['listen --device desk', 'pause', 'stop', 'exit', 'listen '])
    expect(resumed!.microphone).toBe('Built-in microphone')
    await expect(r.voiceMicrophone('')).rejects.toThrow()
  })

  it('carries on in typed mode when the helper crashes', async () => {
    // Arrange
    vi.stubEnv('FAKE_MODE', 'crash')
    const { r, until } = open()

    // Act
    await r.voiceStart({ slide: 'intro', step: 0 })
    await until(s => s?.problem === 'failed')
    await r.voiceType('make it blue', Date.now() - 500)
    await r.voiceStop()

    // Assert
    const state = await until(s => s?.phase === 'notes')
    expect(state!.session.saved.map(n => n.text)).toEqual(['make it blue'])
  })

  it.each(['unsupported-os', 'unsupported-device', 'microphone-denied', 'speech-denied', 'no-input', 'model-unavailable'])(
    'goes to typed mode when the helper reports %s', async code => {
      // Arrange
      vi.stubEnv('FAKE_MODE', 'error:' + code)
      const { r, until } = open()

      // Act
      await r.voiceStart({ slide: 'intro', step: 0 })

      // Assert
      const state = await until(s => s?.problem !== undefined)
      expect(state).toMatchObject({ phase: 'listening', problem: code === 'unsupported-device' ? 'failed' : code })
    })

  it('goes to typed mode without starting anything when the helper is missing', async () => {
    // Arrange
    vi.stubEnv('SLIDEWRIGHT_SPEECH', join(dir, 'nowhere'))
    const { r, until } = open()

    // Act
    await r.voiceStart({ slide: 'intro', step: 0 })
    await r.voicePin({ ...target, ref: undefined, tag: undefined, label: 'Empty area, centre' })

    // Assert
    const state = await until(s => s?.problem === 'missing' && s.session.pins.length === 1)
    expect(state!.phase).toBe('listening')
  })

  it('allows one review at a time across windows', async () => {
    // Arrange
    const first = open('one'), second = open('two')
    await first.r.voiceStart({ slide: 'intro', step: 0 })

    // Act
    const refused = second.r.voiceStart({ slide: 'intro', step: 0 })

    // Assert
    await expect(refused).rejects.toThrow('Finish the voice review in the other window first.')
    await first.r.voiceStop()
    await expect(second.r.voiceStart({ slide: 'intro', step: 0 })).resolves.toBeUndefined()
  })

  it('stops the helper and keeps the notes when the window closes', async () => {
    // Arrange
    const { review, r, until } = open()
    await r.voiceStart({ slide: 'intro', step: 0 })
    await until(s => s?.phase === 'listening')

    // Act
    await review.close()

    // Assert
    expect((await log()).at(-1)).toBe('exit')
    expect(await draftFiles()).toHaveLength(1)
    await expect(r.voiceStart({ slide: 'intro', step: 0 })).rejects.toThrow('This window is closing.')
  })

  it('stops listening when presenting starts', async () => {
    // Arrange
    const { r, until } = open()
    await r.voiceStart({ slide: 'intro', step: 0 })
    await until(s => s?.phase === 'listening')

    // Act
    await suspendVoice()

    // Assert
    expect((await until(s => s?.phase === 'notes'))!.session.saved.length).toBeGreaterThan(0)
    expect((await log()).at(-1)).toBe('exit')
  })

  it('records visits only while capturing and ignores repeats', async () => {
    // Arrange
    const { r, until } = open()
    await r.voiceVisit({ slide: 'intro', step: 1 })
    await r.voiceStart({ slide: 'intro', step: 0 })

    // Act
    await r.voiceVisit({ slide: 'intro', step: 0 })
    await r.voiceVisit({ slide: 'chart', step: 0 })

    // Assert
    expect((await until(() => true))!.session.visits.map(v => v.slide)).toEqual(['intro', 'chart'])
  })
})

describe('voice review drafts', () => {
  it('saves under the profile, never in the deck, and restores notes and pins as a draft', async () => {
    // Arrange
    vi.stubEnv('FAKE_MODE', 'error:no-input')
    const first = open()
    await first.r.voiceStart({ slide: 'intro', step: 0 })
    await first.r.voicePin(target)
    await new Promise(resolve => setTimeout(resolve, 20))
    await first.r.voiceType('shorter please', Date.now() - 10)
    await first.until(s => s?.session.utterances.length === 1)
    await vi.waitFor(async () => expect(await draftFiles()).toHaveLength(1))
    await first.review.close()

    // Act
    const reopened = open()
    const loaded = await reopened.r.voiceLoad()
    await reopened.r.voiceContinue()

    // Assert
    expect(loaded).toMatchObject({ phase: 'draft', session: { saved: [{ text: '[1] shorter please', pins: [{ n: 1, label: 'Heading “Hello”' }] }] } })
    expect((await reopened.until(s => s?.phase === 'notes'))!.session.nextPin).toBe(2)
    await expect(readdir(join(dir, 'deck'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('edits notes, then deletes the draft on discard', async () => {
    // Arrange
    vi.stubEnv('FAKE_MODE', 'error:no-input')
    const { r, until } = open()
    await r.voiceStart({ slide: 'intro', step: 0 })
    await r.voiceType('one')
    await r.voiceVisit({ slide: 'chart', step: 0 })
    await r.voicePin({ ...target, slide: 'chart', ref: { slide: 'chart', path: [1] } })
    await r.voiceType('two')
    await r.voiceStop()
    const notes = (await until(s => s?.phase === 'notes'))!.session.saved

    // Act
    await r.voiceEdit({ type: 'text', id: notes[0]!.id, text: 'one, edited' })
    await r.voiceUnpin(1)
    const edited = (await until(s => s?.session.saved[1]?.pins.length === 0))!.session.saved
    await r.voiceDiscard()

    // Assert
    expect(edited.map(n => n.text)).toEqual(['one, edited', 'two'])
    await until(s => s === null)
    expect(await draftFiles()).toEqual([])
    expect(await open().r.voiceLoad()).toBeNull()
  })

  it('ignores a draft it cannot read and says so', async () => {
    // Arrange
    const first = open()
    await first.r.voiceStart({ slide: 'intro', step: 0 })
    await first.review.close()
    const [file] = await draftFiles()
    await writeFile(join(dir, 'profile/voice-review', file!), '{"origin":"broken"}')

    // Act
    const reopened = open()
    const loaded = await reopened.r.voiceLoad()

    // Assert
    expect(loaded).toBeNull()
    expect(String(reopened.errors[0])).toContain('could not be read')
  })
})
