import { app, dialog, shell, type BrowserWindow, type MessageBoxOptions, type SaveDialogOptions } from 'electron'
import { closeSync, ftruncateSync, openSync, writeSync } from 'node:fs'
import { copyFile, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { PageReport, RecordCommand } from '../../../shared/presentation'
import { fragmentMs, keptTalkDate, keptTalkName, recordingFps, recordingOpen, recordingStatus, reduceRecording, startRecording, talkFileName,
  type RecordingEvent, type RecordingSettings } from '../../../shared/recording'

/** Kept recordings: interrupted talks, and finished ones the speaker chose to keep for later. */
export const keptFolder = (deckDir: string) => join(deckDir, '.slidewright', 'recordings')
/** A page lost during startup can leave just the MP4 header. */
const emptyRecording = 4096
/** How long Stop or End waits for the Slides window to hand over the last second of video. */
const handOverMs = 3000
/** The largest fragment, and the most video accepted for each second since the page was asked to record. */
const recordChunkLimit = 16 * 1024 * 1024
const recordSizeLimit = 16 * 1024 * 1024 * 1024

/**
 * One recording of a talk. The Slides window records; this writes what it hands over straight into
 * `.slidewright/recordings/talk-<time>.mp4`, so a quit or crash keeps everything up to the last second.
 */
export class TalkRecording {
  private state = startRecording()
  private fd?: number
  private written = 0
  private writes = 0
  /** When the page was last asked to record. Until then it has nothing to hand over. */
  private requestedAt?: number
  private settle!: (file: string | undefined) => void
  /** The closed file once the page has handed over the last of the video, or undefined if it did not. */
  readonly finished = new Promise<string | undefined>(resolve => { this.settle = resolve })

  private constructor(readonly file: string, private settings: RecordingSettings, private toPage: (command: RecordCommand) => void,
    private changed: () => void, private warn: (message: string, kept?: boolean) => void) {}

  static async create(deckDir: string, settings: RecordingSettings, toPage: (command: RecordCommand) => void,
    changed: () => void, warn: (message: string, kept?: boolean) => void) {
    const folder = keptFolder(deckDir)
    await mkdir(folder, { recursive: true })
    const recording = new TalkRecording(join(folder, keptTalkName(new Date())), settings, toPage, changed, warn)
    recording.fd = openSync(recording.file, 'wx')
    return recording
  }

  get open() { return recordingOpen(this.state) }
  status(now = Date.now()) { return recordingStatus(this.state, now) }

  /** The Slides page has loaded. It loads again if a deck script reloads it, and the new page knows nothing of the recording. */
  begin() {
    const { phase } = this.state
    if (phase === 'recording' || phase === 'paused') return this.fail('The Slides window loaded its page again.')
    if (phase !== 'starting') return
    const { microphone } = this.settings
    this.requestedAt = performance.now()
    this.toPage({ type: 'record', action: 'start', ...(typeof microphone === 'string' && microphone && { microphone: microphone.slice(0, 200) }) })
  }

  private update(event: RecordingEvent) {
    const before = this.state
    this.state = reduceRecording(this.state, event, Date.now())
    if (this.state !== before) this.changed()
  }

  private close() {
    const fd = this.fd
    this.fd = undefined
    if (fd === undefined) return true
    try { closeSync(fd); return true }
    catch { return false }
  }

  /** Only complete fragments count. Remove an empty file before any save prompt can run. */
  private finish(save: boolean, minimumBytes = 0) {
    if (this.written > minimumBytes) {
      this.settle(save ? this.file : undefined)
      return this.file
    }
    void rm(this.file, { force: true }).catch(() => this.warn('Could not remove the empty recording.'))
      .finally(() => this.settle(undefined))
    return undefined
  }

  private fail(message: string) {
    if (!this.open) return
    this.update(this.written ? { type: 'interrupted' } : { type: 'failed', message })
    this.toPage({ type: 'record', action: 'stop' })
    if (!this.close()) message += ' The recording file could not be closed.'
    const kept = this.finish(false)
    this.warn(message, !!kept)
  }

  /**
   * Every fragment the page hands over belongs in the file, whatever phase main is in: the page's reports can queue
   * while a question blocks this process, so a Stop here may be ahead of the page's 'started', and a skipped fragment
   * would damage the video.
   */
  private write(bytes: Uint8Array, requestedAt: number) {
    if (this.fd === undefined || !(bytes instanceof Uint8Array) || !bytes.byteLength) return
    const size = bytes.byteLength
    if (size > recordChunkLimit || this.written > recordSizeLimit - size) return this.fail('Recording stopped at its size limit.')

    // The recorder emits once a second. Bound both large bursts and a flood of tiny synchronous writes. The
    // allowance builds up from the start request, not per second of arrival: while a question such as "End this
    // presentation?" blocks this process, fragments (and even 'started') queue and then arrive all at once.
    const allowance = 1 + (performance.now() - requestedAt) / fragmentMs
    if (this.written + size > recordChunkLimit * allowance || this.writes >= recordingFps * allowance) {
      return this.fail('Recording stopped because data arrived too quickly.')
    }
    try {
      if (writeSync(this.fd, bytes) !== size) throw new Error('Incomplete recording fragment')
    } catch {
      // A short write can leave a truncated MP4 box after the last complete fragment.
      try { ftruncateSync(this.fd, this.written) }
      catch { return this.fail('Could not write the recording. The final fragment may be incomplete.') }
      return this.fail('Could not write the recording. Check the available disk space.')
    }
    this.writes++
    this.written += size
  }

  report(message: PageReport) {
    if (!this.open || this.requestedAt === undefined) return
    if (message.type === 'recordData') return this.write(message.bytes, this.requestedAt)
    if (message.type !== 'recording') return
    switch (message.event) {
      case 'failed':
        return this.fail(typeof message.message === 'string' ? message.message.slice(0, 300) : 'Recording failed.')
      case 'started': case 'paused': case 'resumed':
        this.update({ type: message.event })
        return
      case 'stopped':
        if (!this.close()) return this.fail('Could not close the recording file.')
        this.update({ type: 'stopped' })
        this.finish(true)
    }
  }

  command(action: 'pause' | 'resume') {
    if (this.state.phase === (action === 'pause' ? 'recording' : 'paused')) this.toPage({ type: 'record', action })
  }

  /** Ask the page to stop and wait for the last of the video. A page that does not answer is treated as interrupted. */
  stop() {
    if (!this.open || this.state.phase === 'stopping') return this.finished
    if (this.requestedAt === undefined) { this.interrupt(); return this.finished }
    this.update({ type: 'stop' })
    this.toPage({ type: 'record', action: 'stop' })
    const timer = setTimeout(() => this.interrupt(), handOverMs)
    return this.finished.finally(() => clearTimeout(timer))
  }

  /** The page went away. Returns the kept file, or undefined when nothing worth keeping was recorded. */
  interrupt() {
    if (!this.open) return undefined
    this.toPage({ type: 'record', action: 'stop' })
    this.update({ type: 'interrupted' })
    if (!this.close()) this.warn('Could not close the recording file.')
    return this.finish(false, emptyRecording)
  }
}

async function move(from: string, to: string) {
  try { await rename(from, to) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    await copyFile(from, to)
    await rm(from, { force: true })
  }
}

const ask = (parent: BrowserWindow | undefined, options: MessageBoxOptions) =>
  parent && !parent.isDestroyed() ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)

/** Stop asks where to save: `<deck title> - talk.mp4` in Movies by default. Cancel offers to keep it for later or discard it. */
export async function saveTalk(file: string, title: string, parent?: BrowserWindow, note?: string): Promise<string | undefined> {
  const options: SaveDialogOptions = { title: 'Save Talk', buttonLabel: 'Save', ...(note && { message: note }),
    defaultPath: join(app.getPath('videos'), talkFileName(title)), filters: [{ name: 'MP4 video', extensions: ['mp4'] }] }
  for (;;) {
    const { canceled, filePath } = parent && !parent.isDestroyed() ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
    if (!canceled && filePath) {
      await move(file, filePath)
      const reveal = process.platform === 'darwin' ? 'Reveal in Finder' : 'Show in Folder'
      const { response } = await ask(parent, { type: 'info', message: 'Your talk is saved', detail: basename(filePath), buttons: [reveal, 'OK'], defaultId: 1, cancelId: 1 })
      if (response === 0) shell.showItemInFolder(filePath)
      return filePath
    }
    const { response } = await ask(parent, { type: 'question', message: 'Discard this recording?',
      detail: 'Keep it for later and Slidewright offers it again the next time you open this deck.',
      buttons: ['Save…', 'Keep for Later', 'Discard'], defaultId: 0, cancelId: 1 })
    if (response === 0) continue
    if (response === 2) await rm(file, { force: true })
    return undefined
  }
}

/** When a deck opens, offer the recordings that an interruption (or Keep for Later) left in its .slidewright folder. */
export async function offerKeptTalks(deckDir: string, title: () => string, parent: BrowserWindow) {
  const folder = keptFolder(deckDir)
  const names = (await readdir(folder).catch(() => [] as string[])).filter(name => keptTalkDate(name)).sort()
  for (const name of names) {
    if (parent.isDestroyed()) return
    const file = join(folder, name)
    const when = keptTalkDate(name)!.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    const { response } = await dialog.showMessageBox(parent, { type: 'question', message: 'Save the talk you recorded on ' + when + '?',
      detail: 'The recording stopped before it was saved. Everything up to that moment is kept in this deck’s .slidewright folder.',
      buttons: ['Save…', 'Later', 'Delete'], defaultId: 0, cancelId: 1 })
    if (response === 1) return
    if (response === 2) await rm(file, { force: true })
    else if (!await saveTalk(file, title(), parent)) return
  }
}
