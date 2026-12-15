import { readdir, rm } from 'node:fs/promises'
import { BrowserWindow } from 'electron'
import type { DeckSession } from './session'
import { atomicWrite, confined, missing } from './files'

export function thumbnailWindow(partition?: Electron.Session) {
  const win = new BrowserWindow({
    show: false, width: 480, height: 270, useContentSize: true, paintWhenInitiallyHidden: true,
    webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  if (process.platform === 'darwin') win.excludedFromShownWindowsMenu = true
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  return win
}

/** Some dialects can only measure builds inside the running page. Read them even when every image is cached. */
export async function readRuntimeSteps(window: BrowserWindow, ids: string[]): Promise<number[]> {
  return window.webContents.executeJavaScript(`(async ids => {
    await window.deckReady
    return ids.map(id => {
      window.deck.goto(id, 0)
      return window.deck.current.steps
    })
  })(${JSON.stringify(ids)})`)
}

export async function captureSlide(window: BrowserWindow, id: string, allSteps = true, step = 0) {
  await window.webContents.executeJavaScript('Promise.resolve(window.deckReady)')
  await window.webContents.executeJavaScript(`
    if (${allSteps === true}) document.documentElement.dataset.steps = 'all'
    else delete document.documentElement.dataset.steps
    window.deck.goto(${JSON.stringify(id)}, ${allSteps === true ? "'end'" : Number.isSafeInteger(step) ? step : 0})
    Promise.all([document.fonts.ready, ...Array.from(document.querySelectorAll('section[data-active] img'), img => img.decode().catch(() => {}))]).then(() => new Promise(resolve => {
      // Two frames put the slide on the surface that capturePage copies. On a busy machine they can take
      // far longer than usual; giving up early would publish the previous slide's picture under this slide's name.
      const timer = setTimeout(() => resolve(true), 3000)
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(true) }))
    }))
  `)
  return window.webContents.capturePage(undefined, { stayHidden: true })
}

/** Coalesce edits while capturing. Only publish an image if its input still matches. */
export class Thumbnailer {
  private window?: BrowserWindow
  private task?: Promise<void>
  private writing?: Promise<void>
  private stopped = false
  private pending = false
  private cached?: Set<string>
  private countedRevision = -1

  constructor(private session: DeckSession, private report: (error: unknown) => void, private partition?: Electron.Session) {}

  update() {
    if (this.stopped) return
    this.pending = true
    this.task ??= this.capture().finally(() => {
      this.task = undefined
      if (this.pending) this.update()
    })
  }

  private async capture() {
    try {
      const directory = await confined(this.session.dir, '.slidewright/thumbs')
      this.cached ??= new Set(await readdir(directory).catch(error => { if (!missing(error)) throw error; return [] }))
      while (this.pending && !this.stopped) {
        this.pending = false
        const { slides, thumbs, manifest, reload } = this.session.state
        const dirty = slides.filter(s => /^[a-z][a-z0-9-]*$/.test(s.id))
          .map(s => ({ id: s.id, key: this.session.thumbnailKey(s.id)! })).filter(s => thumbs[s.id] !== s.key)
        const todo = dirty.filter(({ id, key }) => {
          if (!this.cached!.has(id + '.' + key + '.png')) return true
          this.session.thumbnailReady(id, key)
          return false
        })
        const scripted = this.session.deck.capabilities.steps === 'readonly' && !this.session.deck.stepInfo && this.countedRevision !== reload
        if (!todo.length && !scripted) continue
        const window = this.window ??= thumbnailWindow(this.partition)
        window.setContentSize(480, Math.max(1, Math.round(480 * manifest.size!.height / manifest.size!.width)))
        await window.loadURL('deck://' + this.session.id + '/__page?mode=edit')
        if (scripted) {
          const counts = await readRuntimeSteps(window, slides.map(slide => slide.id))
          slides.forEach((slide, i) => this.session.runtimeSteps(reload, slide.id, counts[i]!))
          this.countedRevision = reload
        }
        for (const { id, key } of todo) {
          if (this.stopped) return
          const image = await captureSlide(window, id)
          if (this.stopped || !this.session.doc.slide(id) || this.session.thumbnailKey(id) !== key) continue
          if (image.isEmpty()) throw new Error('Unable to capture slide thumbnail')
          this.writing = this.store(id, key, image.toPNG())
          await this.writing
          this.writing = undefined
        }
      }
    } catch (error) {
      this.writing = undefined
      this.pending = false
      if (!this.stopped) this.report(error)
    }
  }

  private async store(id: string, key: string, png: Buffer) {
    const name = id + '.' + key + '.png'
    await atomicWrite(this.session.dir, '.slidewright/thumbs/' + name, png)
    if (this.stopped) return
    this.cached!.add(name)
    this.session.thumbnailReady(id, key)
    for (const old of this.cached!) {
      if (this.stopped) return
      if (old === name || !old.startsWith(id + '.') || !/^[a-z][a-z0-9-]*\.[a-f0-9]{64}\.png$/.test(old)) continue
      await rm(await confined(this.session.dir, '.slidewright/thumbs/' + old), { force: true })
      this.cached!.delete(old)
    }
  }

  close() {
    this.stopped = true
    this.pending = false
    if (this.window && !this.window.isDestroyed()) this.window.destroy()
    // An unresponsive runtime can be abandoned. Finish any filesystem operation already in flight.
    return this.writing?.catch(this.report)
  }
}
