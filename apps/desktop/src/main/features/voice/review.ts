import { createHash } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWrite, missing } from '../../files'
import { addPin, buildNotes, deleteNote, editNote, mergeNote, newSession, removeSessionPin } from '../../../shared/voice-review'
import type { VoiceSession } from '../../../shared/voice-review'
import type { VoiceEvent, VoiceRequests, VoiceState, Where } from '../../../shared/voice'
import { speechAvailability, startListening, type SpeechEvent } from './speech'

const text = z.string().min(1).max(200)
const where = z.strictObject({ slide: text, step: z.int().nonnegative() })
const at = z.number()
const ref = z.strictObject({ slide: text, k: z.string().max(200).optional(), path: z.array(z.int().nonnegative()).max(64).optional() })
const target = where.extend({ ref: ref.optional(), tag: z.string().max(40).optional(), label: text,
  point: z.strictObject({ x: z.number(), y: z.number() }) })
const pin = target.extend({ n: z.int().positive(), at })
const word = z.strictObject({ text: z.string(), start: at, end: at })
const deviceId = z.string().min(1).max(500)
const draft = z.strictObject({
  origin: z.number(), nextPin: z.int().positive(), visits: z.array(where.extend({ at })), pins: z.array(pin),
  utterances: z.array(word.extend({ words: z.array(word), typed: z.boolean().optional() })),
  saved: z.array(z.strictObject({ id: z.string(), slide: text, text: z.string(), pins: z.array(pin) }))
})

/** One microphone: only one window may hold a review that is listening, paused or typing. */
let owner: VoiceReview | undefined
/** Presenting stops listening and keeps the notes. */
export const suspendVoice = () => owner?.suspend()

const folded = (s: VoiceSession): VoiceSession => ({ ...s, saved: buildNotes(s), visits: [], utterances: [], pins: [] })

/**
 * The document window owns the live review so that speech received while its renderer
 * reloads is kept. Every time is seconds after `origin`, measured on the system clock, which
 * the speech helper's `started.at` also uses.
 */
export class VoiceReview {
  private state: VoiceState | null = null
  private loaded = false
  private helper?: ReturnType<typeof startListening>
  private locale?: string
  private microphone?: string
  private timer?: ReturnType<typeof setTimeout>
  private writes: Promise<void> = Promise.resolve()
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(private profile: string, private deck: () => { id: string; dir: string },
    private emit: (event: VoiceEvent) => void, private report: (error: unknown) => void, private saveDelay = 300) {}

  private file() { return 'voice-review/' + createHash('sha256').update(this.deck().dir).digest('hex') + '.json' }
  private now() { return (Date.now() - this.state!.session.origin) / 1000 }
  private publish() { this.emit({ deck: this.deck().id, state: this.state }) }
  private capturing() { return !!this.state && ['starting', 'listening', 'paused'].includes(this.state.phase) }
  private change(session: VoiceSession) {
    this.state = { ...this.state!, session }
    this.publish()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush().catch(this.report) }, this.saveDelay)
  }
  private set(fields: Partial<VoiceState>) {
    this.state = { ...this.state!, ...fields }
    this.publish()
  }
  private flush() {
    clearTimeout(this.timer)
    if (this.state) {
      const data = JSON.stringify(this.state.session), file = this.file()
      this.writes = this.writes.catch(() => {}).then(() => atomicWrite(this.profile, file, data))
    }
    return this.writes
  }
  private async load() {
    if (this.loaded) return this.state
    this.loaded = true
    try {
      const saved = draft.safeParse(JSON.parse(await readFile(join(this.profile, this.file()), 'utf8')))
      if (saved.success) this.state = { session: folded(saved.data), phase: 'draft' }
      else this.report(new Error('The saved voice review could not be read.'))
    } catch (error) { if (!missing(error)) throw error }
    return this.state
  }
  private serial<T>(work: () => Promise<T> | T) {
    const next = this.queue.then(work)
    this.queue = next.catch(() => {})
    return next
  }
  private claim() {
    if (this.closed) throw new Error('This window is closing.')
    if (owner && owner !== this) throw new Error('Finish the voice review in the other window first.')
    owner = this
  }
  private release() { if (owner === this) owner = undefined }
  private async listen() {
    this.set({ phase: 'starting', problem: undefined, progress: undefined, microphone: undefined })
    const available = await speechAvailability()
    if (!available.available) { this.set({ phase: 'listening', problem: available.reason }); return }
    let offset: number | undefined
    const helper = startListening({ locale: this.locale, device: this.microphone, onEvent: event => {
      if (this.helper === helper) offset = this.receive(event, offset)
    } })
    this.helper = helper
  }
  private receive(event: SpeechEvent, offset: number | undefined) {
    const s = this.state!.session
    if (event.type === 'preparing') this.set({ progress: event.progress })
    else if (event.type === 'ready') this.set({ microphone: event.device })
    else if (event.type === 'started') {
      offset = (event.at - s.origin) / 1000
      if (this.state!.phase === 'starting') this.set({ phase: 'listening', progress: undefined })
    } else if (event.type === 'final' && offset !== undefined) {
      const shift = (w: { text: string; start: number; end: number }) => ({ text: w.text, start: w.start + offset!, end: w.end + offset! })
      this.change({ ...s, utterances: [...s.utterances, { ...shift(event), words: event.words.map(shift) }] })
    } else if (event.type === 'error') {
      this.helper = undefined
      // Typing carries on whatever went wrong with speech.
      if (this.capturing()) this.set({ phase: this.state!.phase === 'paused' ? 'paused' : 'listening', problem: event.code })
    }
    this.emit({ deck: this.deck().id, speech: event })
    return offset
  }
  private async silence() {
    const helper = this.helper
    if (!helper) return
    // Pausing first stops new audio at once; stopping then drains the finals and frees the microphone.
    helper.pause()
    await helper.stop()
    if (this.helper === helper) this.helper = undefined
  }
  private async finish() {
    await this.silence()
    if (this.capturing()) {
      this.state = { session: folded(this.state!.session), phase: 'notes' }
      this.publish()
    }
    this.release()
    await this.flush()
  }

  /** Stops listening and keeps the notes, for presenting, a reload and closing. */
  suspend() { return this.serial(() => this.finish()) }
  close() {
    this.closed = true
    return this.suspend()
  }

  readonly requests = {
    voiceStart: (position: Where, locale?: string, microphone?: string) => this.serial(async () => {
      const visit = where.parse(position)
      const device = deviceId.optional().parse(microphone)
      await this.load()
      if (this.capturing()) return
      this.claim()
      try {
        this.locale = locale ? Intl.getCanonicalLocales(locale)[0] : undefined
        this.microphone = device
        this.state ??= { session: newSession(Date.now()), phase: 'starting' }
        this.state.phase = 'starting'
        this.change({ ...this.state.session, visits: [...this.state.session.visits, { ...visit, at: this.now() }] })
        await this.listen()
      } catch (error) {
        this.release()
        throw error
      }
    }),
    voicePause: () => this.serial(async () => {
      if (!this.capturing() || this.state!.phase === 'paused') return
      await this.silence()
      if (this.capturing()) this.set({ phase: 'paused', progress: undefined })
    }),
    voiceResume: () => this.serial(async () => {
      if (this.state?.phase === 'paused' && owner === this) await this.listen()
    }),
    voiceMicrophone: (id: string | null) => this.serial(async () => {
      this.microphone = deviceId.nullable().parse(id) ?? undefined
      if (!this.capturing() || this.state!.phase === 'paused') return
      // Like pause then resume: the old helper drains its finals, and the new one shares the review's clock.
      await this.silence()
      if (this.capturing()) await this.listen()
    }),
    voiceStop: () => this.serial(() => this.finish()),
    voiceType: async (words: string, startedAt?: number) => {
      const typed = z.string().max(5000).parse(words).trim()
      if (!this.capturing() || !typed) return
      const s = this.state!.session, end = this.now()
      const begun = typeof startedAt === 'number' && Number.isFinite(startedAt) ? (startedAt - s.origin) / 1000 : end
      const start = Math.min(end, Math.max(begun, s.visits[0]?.at ?? end))
      this.change({ ...s, utterances: [...s.utterances, { text: typed, start, end, typed: true, words: [{ text: typed, start, end }] }] })
    },
    voiceVisit: async position => {
      const visit = where.parse(position)
      const s = this.state?.session
      const last = s?.visits.at(-1)
      if (!s || !this.capturing() || (last?.slide === visit.slide && last.step === visit.step)) return
      this.change({ ...s, visits: [...s.visits, { ...visit, at: this.now() }] })
    },
    voicePin: async clicked => {
      const parsed = target.parse(clicked)
      if (this.capturing()) this.change(addPin(this.state!.session, { ...parsed, at: this.now() }))
    },
    voiceUnpin: async n => {
      z.int().positive().parse(n)
      if (this.state && this.state.phase !== 'draft') this.change(removeSessionPin(this.state.session, n))
    },
    voiceEdit: async edit => {
      if (this.state?.phase !== 'notes') return
      const id = z.string().parse(edit.id)
      const s = this.state.session
      const saved = edit.type === 'text' ? editNote(s.saved, id, z.string().max(5000).parse(edit.text))
        : edit.type === 'merge' ? mergeNote(s.saved, id) : deleteNote(s.saved, id)
      this.change({ ...s, saved })
    },
    voiceLoad: () => this.serial(() => this.load()),
    voiceContinue: () => this.serial(async () => {
      await this.load()
      if (this.state?.phase === 'draft') this.set({ phase: 'notes' })
    }),
    voiceDiscard: () => this.serial(async () => {
      await this.load()
      await this.silence()
      clearTimeout(this.timer)
      this.state = null
      this.release()
      await this.writes.catch(() => {})
      await rm(join(this.profile, this.file()), { force: true })
      this.publish()
    })
  } satisfies Omit<VoiceRequests, 'voiceAvailability' | 'voiceLocales' | 'voiceMicrophones' | 'voicePrivacy'>
}
