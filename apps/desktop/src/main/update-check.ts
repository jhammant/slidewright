import type { UpdateNotice } from '../shared/shell'
import { helpRoot } from './menu'

/** Whether the app looks for new versions before anyone has touched the setting. */
export const checkUpdatesByDefault = true

const latest = 'https://api.github.com/repos/jhammant/slidewright/releases/latest'
const day = 24 * 60 * 60 * 1000

export interface UpdateState {
  checkUpdates: boolean
  /** When GitHub was last asked, whether or not it answered. */
  lastChecked: number
  /** The tag it last gave, or an empty string. */
  latestRelease: string
}

function numbers(version: string) {
  return /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version)?.slice(1).map(Number)
}

/** The link is built from the checked tag, so no address in GitHub's answer is ever opened. */
export function updateNotice(tag: string, current: string): UpdateNotice | undefined {
  const next = numbers(tag), running = numbers(current)
  if (!next || !running) return
  const i = next.findIndex((n, i) => n !== running[i])
  if (i < 0 || next[i]! < running[i]!) return
  return { version: next.join('.'), url: helpRoot + '/releases/tag/' + tag }
}

/** Ask GitHub for the latest release at most once a day. A failure is silent and waits for the next day. */
export async function checkForUpdate({ packaged, current, state, save, fetch, now, timeout = 5000 }: {
  packaged: boolean
  current: string
  state: UpdateState
  save(change: Partial<UpdateState>): Promise<unknown>
  fetch: typeof globalThis.fetch
  now(): number
  timeout?: number
}): Promise<UpdateNotice | undefined> {
  if (!packaged || !state.checkUpdates) return
  let tag = state.latestRelease
  const time = now()
  // A last check in the future means the clock has been put back since.
  if (time < state.lastChecked || time - state.lastChecked >= day) try {
    await save({ lastChecked: time })
    const response = await fetch(latest, { signal: AbortSignal.timeout(timeout) })
    if (response.ok) {
      const { tag_name: answer } = await response.json() as { tag_name?: unknown }
      tag = typeof answer === 'string' && numbers(answer) ? answer : ''
      await save({ latestRelease: tag })
    }
  } catch { /* Being offline is ordinary, and there is nothing for the user to do. */ }
  return updateNotice(tag, current)
}
