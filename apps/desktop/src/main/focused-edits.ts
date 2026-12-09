import { randomUUID } from 'node:crypto'

/** Only dirty inspector fields and active stage text editors need a renderer acknowledgement. */
export class FocusedEdits {
  private active = new Set<'stage' | 'field'>()
  private pending = new Map<string, (error?: string) => void>()

  set(source: 'stage' | 'field', value: boolean) {
    if (value) this.active.add(source)
    else this.active.delete(source)
  }

  get hasDraft() { return this.active.size > 0 }

  reset() { this.active.clear() }

  acknowledge(token: string, error?: string) { this.pending.get(token)?.(error) }

  async finish(request: (token: string) => void, forClose: boolean) {
    if (!this.active.size) return
    const token = randomUUID()
    await new Promise<void>((resolve, reject) => {
      const done = (error?: string) => {
        clearTimeout(timer)
        this.pending.delete(token)
        if (error) reject(new Error(error))
        else resolve()
      }
      const timer = setTimeout(() => done(forClose ? undefined : 'The editor did not finish saving. Please try again.'), forClose ? 500 : 5000)
      this.pending.set(token, done)
      request(token)
    })
  }
}
