import { cp } from 'node:fs/promises'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Copies a sample deck for a test. Opening a sample in the installed app writes its private
 * `.slidewright` folder (history, sessions) next to the deck; a test copy must never inherit it.
 */
export function copySample(target: string, name = 'hello-deck') {
  const source = fileURLToPath(new URL('./' + name, import.meta.url))
  return cp(source, target, { recursive: true, filter: path => basename(path) !== '.slidewright' })
}
