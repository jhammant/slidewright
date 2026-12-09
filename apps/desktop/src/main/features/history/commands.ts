import type { Session } from 'electron'
import type { HistoryRequests } from '../../../shared/history'
import type { DeckSession } from '../../session'
import { compareSlides, stampSlides } from './slides'
import { thumbnailWindow, captureSlide } from '../../thumbs'

/** A single hidden runtime visits the visible thumbnails. Selection changes dispose it immediately. */
class HistoryThumbnails {
  private window?: ReturnType<typeof thumbnailWindow>
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false
  constructor(readonly session: DeckSession, readonly version: string, private partition?: Session) {}
  read(slide: string) {
    const result = this.queue.then(async () => {
      const view = await this.session.versions.previewFor(this.version)
      if (this.closed || !view?.doc.slide(slide)) throw new Error('Version preview closed.')
      if (!this.window) {
        const win = this.window = thumbnailWindow(this.partition)
        const { width, height } = view.adapter.size
        win.setContentSize(320, Math.max(1, Math.round(320 * height / width)))
        await win.loadURL('deck://' + this.session.id + '/__history/' + this.version + '/__page?mode=edit')
      }
      return (await captureSlide(this.window, slide)).toPNG()
    })
    this.queue = result.catch(() => {})
    return result
  }
  close() {
    this.closed = true
    if (this.window && !this.window.isDestroyed()) this.window.destroy()
    this.session.versions.clearPreview()
  }
}
export function historyFeature(active: () => DeckSession, partition?: Session) {
  let thumbnails: HistoryThumbnails | undefined
  function close() {
    thumbnails?.close()
    thumbnails = undefined
  }
  function thumbnail(session: DeckSession, id: string, slide: string) {
    if (thumbnails?.session === session && thumbnails.version === id) return thumbnails.read(slide)
  }
  function deck(id: string) {
    const session = active()
    if (session.id !== id) throw new Error('The active deck has changed.')
    return session
  }
  const requests: HistoryRequests = {
    historyList: id => deck(id).versions.list(),
    historySave: (id, name) => deck(id).saveVersion(name),
    historyName: (id, version, name) => deck(id).versions.store.rename(version, name),
    historyDelete: async (id, version) => {
      await deck(id).versions.store.delete(version)
      if (thumbnails?.session.id === id && thumbnails.version === version) close()
    },
    historyRestore: (id, version, slide) => deck(id).restoreVersion(version, slide),
    historyClose: async id => { if (thumbnails?.session.id === id) close() },
    historySlides: async (id, version) => {
      const session = deck(id)
      close()
      thumbnails = new HistoryThumbnails(session, version, partition)
      const view = await session.versions.select(version)
      return compareSlides(view.version.slides, stampSlides(session.doc, session.state.slides))
    }
  }
  return { requests, thumbnail, close }
}
