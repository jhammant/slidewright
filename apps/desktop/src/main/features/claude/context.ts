import type { ElementRef } from '@slidewright/core'
import { rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite, confined } from '../../files'
import type { DeckSession } from '../../session'

export class SessionBridge {
  private timer?: ReturnType<typeof setTimeout>
  private pending = Promise.resolve()
  private latest?: string
  private session?: DeckSession
  constructor(private reportError: (error: Error) => void, private delay = 150) {}

  update(session: DeckSession, active: string | null, ref: ElementRef | null) {
    const slide = active ? session.doc.slide(active) : undefined
    const element = slide && ref?.slide === slide.id ? session.doc.element(ref) : null
    const html = element ? session.doc.source.slice(element.range.start, element.range.end) : ''
    this.latest = JSON.stringify({ deckTitle: session.state.manifest.title, slideId: slide?.id ?? null,
      slideTitle: slide?.title ?? null, elementRef: element?.ref ?? null,
      outerHTML: new TextDecoder().decode(Buffer.from(html).subarray(0, 2048)).replace(/\uFFFD$/, ''), timestamp: new Date().toISOString() })
    this.session = session
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const value = this.latest!
      this.pending = this.pending.then(async () => {
        await this.path(session)
        await atomicWrite(session.dir, '.slidewright/context.json', value)
      }).catch(this.reportError)
    }, this.delay)
  }

  private async path(session: DeckSession) {
    const path = await confined(session.dir, '.slidewright/context.json')
    if (path !== join(await realpath(session.dir), '.slidewright/context.json')) throw new Error('Invalid session context path.')
    return path
  }

  async close() {
    clearTimeout(this.timer)
    this.timer = undefined
    await this.pending
    if (this.session) await rm(await this.path(this.session), { force: true })
    this.session = undefined
  }
}
