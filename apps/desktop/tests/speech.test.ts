import { execFile } from 'node:child_process'
import { access, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseSpeechEvent, speechAvailability, speechBinary, speechDevices, speechLocales, startListening, type SpeechEvent } from '../src/main/features/voice/speech'

const exec = promisify(execFile)
const catalog = { supported: ['en-GB', 'en-US'], installed: ['en-GB'], default: 'en-GB' }
const microphones = { devices: [{ id: 'BuiltInMicrophoneDevice', name: 'Built-in microphone' }, { id: 'usb-0x1234', name: 'Desk microphone' }], default: 'BuiltInMicrophoneDevice' }
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'sw-speech-')) })
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

async function helper(script: string) {
  const path = join(dir, 'fake speech')
  const prefix = `#!${process.execPath}\nconst send = event => console.log(JSON.stringify(event));\n`
  await writeFile(path, prefix + script, { mode: 0o755 })
  vi.stubEnv('SLIDEWRIGHT_SPEECH', path)
}

it('skips an optional compile failure and fails a required build with the compiler diagnostics', async () => {
  const script = join(dir, 'scripts/build-speech.mjs')
  const destination = join(dir, 'out/resources/speech/slidewright-speech')
  await mkdir(join(dir, 'scripts'))
  await mkdir(join(dir, 'native/speech'), { recursive: true })
  await mkdir(join(dir, 'out/resources/speech'), { recursive: true })
  await writeFile(destination, 'outdated helper')
  await writeFile(join(dir, 'native/speech/main.swift'), '')
  await copyFile(new URL('../scripts/build-speech.mjs', import.meta.url), script)
  await writeFile(join(dir, 'xcrun'), `#!/bin/sh
    case "$1" in
      --find) exit 0 ;;
      swiftc) echo "compiler note" >&2
              echo "main.swift:1: error: cannot find SpeechAnalyzer" >&2
              echo "second error: more details" >&2 ;;
    esac
    exit 1
  `, { mode: 0o755 })
  const env = { ...process.env, PATH: dir }

  const optional = await exec(process.execPath, [script], { env })

  expect(optional.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^Speech helper skipped:.*main.swift:1: error: cannot find SpeechAnalyzer$/)])
  await expect(access(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(exec(process.execPath, [script, '--require'], { env })).rejects.toMatchObject({
    code: 1, stderr: expect.stringContaining('second error: more details')
  })
})

describe('speech event protocol', () => {
  const final = { type: 'final', text: 'Hello world', start: 1, end: 2,
    words: [{ text: 'Hello', start: 1, end: 1.4 }, { text: 'world', start: 1.5, end: 2 }] }
  it('accepts every event and its typed payload', () => {
    const events = [final, { type: 'preparing', progress: 0 }, { type: 'ready', locale: 'en-GB' },
      { type: 'ready', locale: 'en-GB', device: 'Desk microphone' },
      { type: 'started', at: 1765272000123 }, { type: 'level', rms: 1 },
      { type: 'partial', text: 'Hello', start: 1, end: 1.5 }, { type: 'paused' }, { type: 'resumed' },
      { type: 'stopped' }, { type: 'error', code: 'speech-denied', message: 'Access denied.' }]
    expect(events.map(event => parseSpeechEvent(JSON.stringify(event)))).toEqual(events)
  })

  it('rejects malformed JSON, invalid numbers, unknown fields, codes and nested word shapes', () => {
    const malformed = ['', 'null', '[]', '{"type":"level","rms":1e999}', ...[
      { type: 'unknown' }, { type: 'paused', extra: 1 }, { type: 'preparing', progress: 1.1 },
      { type: 'ready', locale: 'en_GB' }, { type: 'ready', locale: 'en-GB', device: 5 }, { type: 'started', at: 1.2 }, { type: 'level', rms: -1 },
      { type: 'partial', text: 'word', start: 2, end: 1 }, { type: 'partial', text: 42, start: 0, end: 1 }, { ...final, end: 0 }, { ...final, words: {} },
      { ...final, words: [null] }, { ...final, words: [{ text: 'x', start: 2, end: 1 }] },
      { ...final, words: [...final.words].reverse() }, { type: 'error', code: 'unknown', message: 'x' }
    ].map(event => JSON.stringify(event))]
    for (const line of malformed) expect(parseSpeechEvent(line)).toBeNull()
  })
})

describe('speech child process', () => {
  it('reads check and locales, including the missing-binary fallback for both', async () => {
    await helper(`send(process.argv[2] === 'check' ? { available: true } : ${JSON.stringify(catalog)})`)
    expect(await speechAvailability()).toEqual({ available: true })
    expect(await speechLocales()).toEqual(catalog)

    await helper("send({ available: false, reason: 'unsupported-device' })")
    expect(await speechAvailability()).toEqual({ available: false, reason: 'unsupported-device' })

    vi.stubEnv('SLIDEWRIGHT_SPEECH', join(dir, 'missing'))
    expect(await speechAvailability()).toEqual({ available: false, reason: 'missing' })
    expect(await speechLocales()).toEqual({ available: false, reason: 'missing' })
  })

  it('reads the microphones and rejects a list that does not match the protocol', async () => {
    // Arrange
    await helper(`if (process.argv[2] !== 'devices') process.exit(2); send(${JSON.stringify(microphones)})`)

    // Act
    const read = await speechDevices()

    // Assert
    expect(read).toEqual(microphones)
    for (const junk of [{ ...microphones, extra: 1 }, { devices: microphones.devices }, { devices: [{ id: '', name: 'x' }], default: '' },
      { devices: [{ id: 'a', name: 'x', kind: 'usb' }], default: 'a' }, { devices: [{ id: 'a' }], default: 'a' }]) {
      await helper(`send(${JSON.stringify(junk)})`)
      expect(await speechDevices()).toEqual({ available: false, reason: 'failed' })
    }
    vi.stubEnv('SLIDEWRIGHT_SPEECH', join(dir, 'missing'))
    expect(await speechDevices()).toEqual({ available: false, reason: 'missing' })
  })

  it('passes the chosen microphone and reports the one in use', async () => {
    // Arrange
    await helper(`
      const args = process.argv.slice(2)
      send({ type: 'ready', locale: 'en-GB', device: args[0] === 'listen' && args[1] === '--device' ? 'Desk microphone ' + args[2] : 'wrong' })
      require('node:readline').createInterface({input: process.stdin}).on('line', line => {
        if (line === 'stop') { send({ type: 'stopped' }); process.exit(0) }
      })
    `)
    const events: SpeechEvent[] = []

    // Act
    const session = startListening({ device: 'usb-0x1234', onEvent: event => events.push(event) })
    try { await vi.waitFor(() => expect(events).toHaveLength(1)) } finally { await session.stop() }

    // Assert
    expect(events).toEqual([{ type: 'ready', locale: 'en-GB', device: 'Desk microphone usb-0x1234' }, { type: 'stopped' }])
  })

  it('reassembles UTF-8 across chunks and drains finals after the last stdin command', async () => {
    await helper(`
      if (JSON.stringify(process.argv.slice(2)) !== '["listen","--locale","en-GB"]') process.exit(2)
      const partial = Buffer.from(JSON.stringify({ type: 'partial', text: 'café', start: 0.125 }) + '\\n')
      const split = partial.indexOf(Buffer.from('é')) + 1
      process.stdout.write('malformed\\n' + '{"type":"level","rms":2}\\n')
      process.stdout.write(partial.subarray(0, split))
      setTimeout(() => process.stdout.write(partial.subarray(split)), 10)
      require('node:readline').createInterface({input: process.stdin}).on('line', line => {
        if (line === 'pause') send({ type: 'paused' })
        if (line === 'resume') send({ type: 'resumed' })
        if (line === 'stop') {
          send({ type: 'final', text: 'café', start: 0, end: 1, words: [{text: 'café', start: 0, end: 1}] })
          send({ type: 'stopped' })
        }
      })
    `)
    const events: SpeechEvent[] = []
    const session = startListening({ locale: 'en-GB', onEvent(event) {
      events.push(event)
      if (event.type === 'partial') { session.pause(); session.resume() }
      if (event.type === 'resumed') void session.stop()
    } })
    try {
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe('stopped'))
      await session.stop()
      expect(events.map(e => e.type)).toEqual(['partial', 'paused', 'resumed', 'final', 'stopped'])
      expect(events[0]).toEqual({ type: 'partial', text: 'café', start: 0.125 })
    } finally { await session.stop() }
  })

  it('force kills a stuck child three seconds after stop and resolves all stop callers', async () => {
    await helper("send({ type: 'ready', locale: 'en-US' }); setInterval(() => {}, 1000)")
    const events: SpeechEvent[] = []
    const session = startListening({ onEvent: event => events.push(event) })
    try {
      await vi.waitFor(() => expect(events[0]?.type).toBe('ready'))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const closed = session.stop()
      expect(session.stop()).toBe(closed)
      vi.advanceTimersByTime(2999)
      expect(events).toHaveLength(1)
      vi.advanceTimersByTime(1)
      await closed
      expect(events[1]).toMatchObject({ type: 'error', code: 'failed', message: expect.stringContaining('SIGKILL') })
    } finally {
      vi.useRealTimers()
      await session.stop()
    }
  })

  it('synthesizes a failure on premature exit and preserves an explicit terminal error', async () => {
    for (const explicit of [false, true]) {
      await helper(explicit ? "send({ type: 'error', code: 'no-input', message: 'No microphone.' }); process.exitCode = 1" : 'process.exit(0)')
      const events: SpeechEvent[] = []
      const session = startListening({ onEvent: event => events.push(event) })

      await session.stop()

      expect(events).toEqual([{ type: 'error', code: explicit ? 'no-input' : 'failed', message: expect.any(String) }])
    }
  })
})

it.skipIf(process.env.SLIDEWRIGHT_SPEECH_REAL !== '1')('transcribes a spoken file on device with ordered word times', async () => {
  const path = join(dir, 'sample.aiff')
  await exec('/usr/bin/say', ['-v', 'Samantha', '-o', path, 'This heading is too long. [[slnc 1500]] Now move the picture.'])

  const { stdout } = await exec(speechBinary(), ['file', path, '--locale', 'en-US'], { timeout: 170_000, killSignal: 'SIGKILL' })
  const events = stdout.trimEnd().split('\n').map(parseSpeechEvent)

  expect(events).not.toContain(null)
  expect(events[0]?.type === 'preparing' || events[0]?.type === 'ready').toBe(true)
  const session = events.filter(e => e?.type !== 'preparing')
  expect(session[0]).toEqual({ type: 'ready', locale: 'en-US' })
  expect(session[1]).toMatchObject({ type: 'started', at: expect.any(Number) })
  expect(session.some(e => e?.type === 'level')).toBe(false)
  expect(session.at(-1)).toEqual({ type: 'stopped' })
  expect(session.filter(e => e?.type === 'partial' || e?.type === 'final').at(-1)?.type).toBe('final')
  const finals = session.filter(e => e?.type === 'final')
  expect(finals.some(e => /heading is too long/i.test(e.text))).toBe(true)
  const words = finals.flatMap(e => e.words)
  expect(words.length).toBeGreaterThanOrEqual(4)
  expect(words.map(w => w.text).join(' ')).toMatch(/heading is too long/i)
  let lastFinalEnd = 0
  for (const e of session) {
    if (e?.type !== 'partial' && e?.type !== 'final') continue
    expect(e.text).toBe(e.text.trim())
    expect(e.start).toBeGreaterThanOrEqual(lastFinalEnd)
    for (const span of e.type === 'final' ? [e, ...e.words] : [e]) {
      expect(span.text).toBe(span.text.trim())
      for (const time of [span.start, span.end]) {
        if (time !== undefined) expect(time).toBe(Number(time.toFixed(3)))
      }
    }
    if (e.type === 'final') lastFinalEnd = e.end
  }
  for (const [i, word] of words.entries()) {
    expect(word.end).toBeGreaterThan(word.start)
    if (i > 0) expect(word.start).toBeGreaterThanOrEqual(words[i - 1]!.end)
  }
}, 180_000)
