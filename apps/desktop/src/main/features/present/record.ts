import { app, dialog, shell, type BrowserWindow, type MessageBoxOptions, type SaveDialogOptions } from 'electron'
import { closeSync, openSync, statSync, writeSync } from 'node:fs'
import { copyFile, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { PageReport, RecordCommand } from '../../../shared/presentation'
import { keptTalkDate, keptTalkName, recordingOpen, recordingStatus, reduceRecording, startRecording, talkFileName,
  type RecordingEvent, type RecordingSettings } from '../../../shared/recording'

/** Kept recordings: interrupted talks, and finished ones the speaker chose to keep for later. */
export const keptFolder = (deckDir: string) => join(deckDir, '.slidewright', 'recordings')
/** A file holding only the MP4 header has no picture worth keeping. */
const emptyRecording = 4096
/** How long Stop or End waits for the Slides window to hand over the last second of video. */
const handOverMs = 3000

/**
 * One recording of a talk. The Slides window records; this writes what it hands over straight into
 * `.slidewright/recordings/talk-<time>.mp4`, so a quit or crash keeps everything up to the last second.
 */
export class TalkRecording {
  private state = startRecording()
  private fd?: number
  private settle!: (file: string | undefined) => void
  /** The closed file once the page has handed over the last of the video, or undefined if it did not. */
  readonly finished = new Promise<string | undefined>(resolve => { this.settle = resolve })

  private constructor(readonly file: string, private settings: RecordingSettings, private toPage: (command: RecordCommand) => void,
    private changed: () => void, private failed: (message: string) => void) {}

  static async create(deckDir: string, settings: RecordingSettings, toPage: (command: RecordCommand) => void,
    changed: () => void, failed: (message: string) => void) {
    const folder = keptFolder(deckDir)
    await mkdir(folder, { recursive: true })
    const recording = new TalkRecording(join(folder, keptTalkName(new Date())), settings, toPage, changed, failed)
    recording.fd = openSync(recording.file, 'wx')
    return recording
  }

  get open() { return recordingOpen(this.state) }
  status(now = Date.now()) { return recordingStatus(this.state, now) }

  begin() {
    const { microphone } = this.settings
    if (this.state.phase === 'starting') this.toPage({ type: 'record', action: 'start', ...(typeof microphone === 'string' && microphone && { microphone: microphone.slice(0, 200) }) })
  }

  private update(event: RecordingEvent) {
    const before = this.state
    this.state = reduceRecording(this.state, event, Date.now())
    if (this.state !== before) this.changed()
  }

  private close() {
    if (this.fd === undefined) return
    closeSync(this.fd)
    this.fd = undefined
  }

  report(message: PageReport) {
    if (message.type === 'recordData') {
      if (this.fd !== undefined && this.open && message.bytes instanceof Uint8Array) writeSync(this.fd, message.bytes)
      return
    }
    if (message.type !== 'recording') return
    if (message.event === 'failed') {
      const text = typeof message.message === 'string' ? message.message.slice(0, 300) : 'Recording failed.'
      if (!this.open) return
      this.update({ type: 'failed', message: text })
      this.close()
      void rm(this.file, { force: true })
      this.settle(undefined)
      this.failed(text)
      return
    }
    this.update({ type: message.event })
    if (message.event === 'stopped') {
      this.close()
      this.settle(this.file)
    }
  }

  command(action: 'pause' | 'resume') {
    if (this.open) this.toPage({ type: 'record', action })
  }

  /** Ask the page to stop and wait for the last of the video. A page that does not answer is treated as interrupted. */
  stop() {
    if (!this.open) return this.finished
    this.update({ type: 'stop' })
    this.toPage({ type: 'record', action: 'stop' })
    const timer = setTimeout(() => this.interrupt(), handOverMs)
    return this.finished.finally(() => clearTimeout(timer))
  }

  /** The page went away. Returns the kept file, or undefined when nothing worth keeping was recorded. */
  interrupt() {
    if (!this.open) return undefined
    this.update({ type: 'interrupted' })
    this.close()
    this.settle(undefined)
    if ((statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) > emptyRecording) return this.file
    void rm(this.file, { force: true })
    return undefined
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
