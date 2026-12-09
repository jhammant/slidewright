import { execFile, spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'

const localeTag = z.string().min(1).refine(tag => {
  try { return Intl.getCanonicalLocales(tag).length === 1 } catch { return false }
})
const fraction = z.number().min(0).max(1)
const timing = { text: z.string(), start: z.number().nonnegative(), end: z.number().nonnegative() }
const ordered = (span: { start: number; end: number }) => span.start <= span.end
const word = z.strictObject(timing).refine(ordered)
const code = z.enum(['unsupported-os', 'unsupported-locale', 'model-unavailable', 'microphone-denied',
  'speech-denied', 'no-input', 'bad-file', 'failed'])

const eventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('preparing'), progress: fraction }),
  /** `device` names the microphone in use: the one asked for, or the system default when it is not connected. */
  z.strictObject({ type: z.literal('ready'), locale: localeTag, device: z.string().optional() }),
  z.strictObject({ type: z.literal('started'), at: z.int().nonnegative() }),
  z.strictObject({ type: z.literal('level'), rms: fraction }),
  z.strictObject({ type: z.literal('partial'), ...timing, end: timing.end.optional() })
    .refine(e => e.end === undefined || e.start <= e.end),
  z.strictObject({ type: z.literal('final'), ...timing, words: z.array(word) }).refine(ordered)
    .refine(e => e.words.every((w, i) => w.start >= e.start && w.end <= e.end &&
      (i === 0 || w.start >= e.words[i - 1]!.start))),
  z.strictObject({ type: z.literal('paused') }),
  z.strictObject({ type: z.literal('resumed') }),
  z.strictObject({ type: z.literal('stopped') }),
  z.strictObject({ type: z.literal('error'), code, message: z.string() })
])

export type SpeechEvent = z.infer<typeof eventSchema>

export function parseSpeechEvent(line: string): SpeechEvent | null {
  try { return eventSchema.safeParse(JSON.parse(line)).data ?? null } catch { return null }
}

export function speechBinary() {
  if (process.env.SLIDEWRIGHT_SPEECH) return resolve(process.env.SLIDEWRIGHT_SPEECH)
  const binary = 'speech/slidewright-speech'
  if (process.resourcesPath && !process.defaultApp) return join(process.resourcesPath, 'slidewright', binary)
  // Electron runs the bundled main in out/main. Node tests import this source directly.
  const resources = process.resourcesPath ? '../resources/' : '../../../../out/resources/'
  return fileURLToPath(new URL(resources + binary, import.meta.url))
}

const availability = z.discriminatedUnion('available', [
  z.strictObject({ available: z.literal(true) }),
  z.strictObject({ available: z.literal(false), reason: z.enum(['needs-macos-26', 'unsupported-device']) })
])
const locales = z.strictObject({ supported: z.array(localeTag), installed: z.array(localeTag), default: localeTag })
/** Audio inputs by AVCaptureDevice uniqueID, and the uniqueID of the system default (empty when there is none). */
const devices = z.strictObject({ devices: z.array(z.strictObject({ id: z.string().min(1), name: z.string() })), default: z.string() })
const exec = promisify(execFile)

async function query<T>(command: string, schema: z.ZodType<T>): Promise<T | { available: false; reason: 'missing' | 'failed' }> {
  try {
    const { stdout } = await exec(speechBinary(), [command], { timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 })
    return schema.parse(JSON.parse(stdout))
  } catch (error) {
    return { available: false, reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'failed' }
  }
}

export const speechAvailability = () => query('check', availability)
export const speechLocales = () => query('locales', locales)
export const speechDevices = () => query('devices', devices)

/** Listens with `device`, a uniqueID from speechDevices, or the system default when it is absent or not connected. */
export function startListening({ locale, device, onEvent }: {
  locale?: string
  device?: string
  onEvent: (event: SpeechEvent) => void
}) {
  const args = ['listen']
  if (locale !== undefined) args.push('--locale', locale)
  if (device !== undefined) args.push('--device', device)
  const child = spawn(speechBinary(), args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let terminal = false
  let stopping = false
  let exited = false
  let timer: NodeJS.Timeout | undefined
  let spawnError: string | undefined
  lines.on('line', line => {
    const event = parseSpeechEvent(line)
    if (!event || terminal) return
    terminal = event.type === 'stopped' || event.type === 'error'
    onEvent(event)
  })
  child.stdin.on('error', () => { /* close handles a broken pipe */ })
  child.on('error', error => { spawnError = error.message })
  const closed = new Promise<void>(resolveClosed => child.once('close', (code, signal) => {
    exited = true
    clearTimeout(timer)
    if (!terminal) onEvent({ type: 'error', code: 'failed', message: spawnError ?? `Speech helper exited unexpectedly (${signal ?? code}).` })
    resolveClosed()
  }))
  const write = (command: string) => {
    if (!stopping && !exited && !terminal) child.stdin.write(command + '\n')
  }
  return {
    pause: () => write('pause'),
    resume: () => write('resume'),
    stop() {
      if (!stopping && !exited) {
        stopping = true
        child.stdin.end('stop\n')
        timer = setTimeout(() => child.kill('SIGKILL'), 3000)
      }
      return closed
    }
  }
}
