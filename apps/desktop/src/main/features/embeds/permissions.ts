import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { embedOrigin } from '@slidewright/core'
import type { EmbedDecision } from '../../../shared/blocks'
import { atomicWrite, missing } from '../../files'

/**
 * The app's answers to "This deck wants to show pages from …". Each deck folder and origin is
 * asked about once. Revoking forgets the answer, so the deck asks again.
 */
export class EmbedPermissions {
  private decks = new Map<string, Map<string, boolean>>()
  private queue = Promise.resolve()
  constructor(private folder: string, private file = 'embeds.json') {}

  async load() {
    try {
      const saved: unknown = JSON.parse(await readFile(join(this.folder, this.file), 'utf8'))
      for (const entry of Array.isArray(saved) ? saved : []) {
        const { folder, origin, allowed } = entry ?? {}
        if (typeof folder === 'string' && typeof origin === 'string' && typeof allowed === 'boolean' && this.validOrigin(origin)) this.set(folder, origin, allowed)
      }
    } catch (error) { if (!missing(error)) console.warn('Could not load web page permissions') }
  }

  /** Origins this deck folder may show, out of those it declares. */
  allowed(folder: string, declared?: string[]) {
    const answers = this.decks.get(folder)
    return [...answers ?? []].filter(([origin, allowed]) => allowed && (!declared || declared.includes(origin))).map(([origin]) => origin)
  }

  undecided(folder: string, origins: string[]) {
    return [...new Set(origins)].filter(origin => this.validOrigin(origin) && !this.decks.get(folder)?.has(origin))
  }

  list(): EmbedDecision[] {
    return [...this.decks].flatMap(([folder, answers]) => [...answers].map(([origin, allowed]) => ({ folder, origin, allowed })))
      .sort((a, b) => a.folder.localeCompare(b.folder) || a.origin.localeCompare(b.origin))
  }

  decide(folder: string, origin: string, allowed: boolean) {
    if (!this.validOrigin(origin)) throw new Error('Expected a web page origin.')
    return this.save(() => this.set(folder, origin, allowed))
  }

  revoke(folder: string, origin: string) {
    return this.save(() => {
      const answers = this.decks.get(folder)
      answers?.delete(origin)
      if (answers && !answers.size) this.decks.delete(folder)
    })
  }

  private validOrigin(origin: string) {
    const result = embedOrigin(origin)
    return 'origin' in result && result.origin === origin
  }

  private set(folder: string, origin: string, allowed: boolean) {
    const answers = this.decks.get(folder) ?? new Map<string, boolean>()
    answers.set(origin, allowed)
    this.decks.set(folder, answers)
  }

  private save(change: () => void) {
    const write = this.queue.then(async () => {
      change()
      await atomicWrite(this.folder, this.file, JSON.stringify(this.list()))
    })
    this.queue = write.catch(() => {})
    return write
  }
}

/** Ask about each origin this deck folder has not been asked about. Returns true when anything was answered. */
export async function askForEmbeds(permissions: EmbedPermissions, folder: string, origins: string[],
  ask: (host: string) => Promise<boolean>) {
  const pending = permissions.undecided(folder, origins)
  for (const origin of pending) await permissions.decide(folder, origin, await ask(new URL(origin).host))
  return pending.length > 0
}
