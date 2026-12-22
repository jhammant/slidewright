import { describe, expect, it } from 'vitest'
import { keptTalkDate, keptTalkName, recordedMs, recordingOpen, recordingSize, recordingStatus, reduceRecording, startRecording,
  stopwatch, talkFileName, type RecordingEvent, type RecordingState } from '../src/shared/recording'

function run(events: [RecordingEvent['type'], number][], from: RecordingState = startRecording()) {
  return events.reduce((state, [type, at]) => reduceRecording(state, type === 'failed' ? { type, message: 'No microphone' } : { type } as RecordingEvent, at), from)
}

describe('recording state machine', () => {
  it('starts when the page reports it and counts time while recording', () => {
    const state = run([['started', 1000]])

    expect(state.phase).toBe('recording')
    expect(recordedMs(state, 43_000)).toBe(42_000)
  })

  it('pauses and resumes without counting the paused time', () => {
    const state = run([['started', 0], ['paused', 10_000], ['resumed', 25_000]])

    expect(state.phase).toBe('recording')
    expect(recordedMs(state, 30_000)).toBe(15_000)
    expect(recordingStatus(run([['paused', 40_000]], state), 99_000)).toEqual({ phase: 'paused', recordedMs: 25_000, running: false, at: 99_000 })
  })

  it('stops in two moves: asked, then the page has handed over the last of the video', () => {
    const asked = run([['started', 0], ['stop', 5000]])
    const done = run([['stopped', 6000]], asked)

    expect(asked.phase).toBe('stopping')
    expect(recordingOpen(asked)).toBe(true)
    expect(done.phase).toBe('stopped')
    expect(recordedMs(done, 60_000)).toBe(5000)
    expect(recordingOpen(done)).toBe(false)
  })

  it('accepts Stop while microphone startup is still pending', () => {
    const state = run([['stop', 1000]])

    expect(state.phase).toBe('stopping')
    expect(recordingOpen(state)).toBe(true)
  })

  it('records an interruption and then ignores whatever the page still reports', () => {
    const state = run([['started', 0], ['paused', 3000], ['interrupted', 4000], ['resumed', 5000], ['stopped', 6000]])

    expect(state.phase).toBe('interrupted')
    expect(recordedMs(state, 9000)).toBe(3000)
  })

  it('keeps the message when the page cannot record', () => {
    const state = run([['failed', 100]])

    expect(state).toMatchObject({ phase: 'failed', error: 'No microphone' })
    expect(recordingOpen(state)).toBe(false)
  })

  it('ignores events that do not apply in the current phase', () => {
    const starting = startRecording()

    expect(run([['paused', 1], ['resumed', 2]])).toEqual(starting)
    expect(run([['started', 0], ['resumed', 4], ['started', 5]])).toEqual(run([['started', 0]]))
  })
})

describe('recording files', () => {
  it('names the saved talk after the deck, without characters file systems refuse', () => {
    expect(talkFileName('A walk at the inlet')).toBe('A walk at the inlet - talk.mp4')
    expect(talkFileName('Tides: high/low?  ')).toBe('Tides high low - talk.mp4')
    expect(talkFileName('...')).toBe('Untitled deck - talk.mp4')
  })

  it('names kept recordings by their start time and reads it back', () => {
    const start = new Date('2026-12-09T21:30:05.250Z')

    const name = keptTalkName(start)

    expect(name).toBe('talk-2026-12-09T21-30-05.mp4')
    expect(keptTalkDate(name)?.toISOString()).toBe('2026-12-09T21:30:05.000Z')
    expect(keptTalkDate('notes.mp4')).toBeUndefined()
  })

  it('fits the chosen height to the deck shape with even sides', () => {
    expect(recordingSize({ width: 1920, height: 1080 }, 1080)).toEqual({ width: 1920, height: 1080 })
    expect(recordingSize({ width: 1920, height: 1080 }, 720)).toEqual({ width: 1280, height: 720 })
    expect(recordingSize({ width: 1024, height: 768 }, 720)).toEqual({ width: 960, height: 720 })
    expect(recordingSize({ width: 1000, height: 777 }, 720)).toEqual({ width: 926, height: 720 })
  })

  it('shows recorded time as minutes and seconds, with hours once it passes an hour', () => {
    expect(stopwatch(42_900)).toBe('0:42')
    expect(stopwatch(3_725_000)).toBe('1:02:05')
  })
})
