import type { Scope, Option } from '../../../shared/claude'
import type { DeckSession } from '../../session'
import type { Emit } from './backend'
import { template } from './prompt'
import { edit, type Chat } from './turn'

export const directions = ['Lead with evidence', 'Make it visual', 'Say it simply']
export async function variations(session: DeckSession, copies: Chat[], scope: Scope, like: string, signal: AbortSignal, emit: Emit) {
  const build = async (chat: Chat, i: number): Promise<Option> => {
    const label = directions[i]!
    const review = await edit(session, chat, template('options', { direction: label, detail: like }), scope, signal, emit)
    const option = { label, review }
    emit({ type: 'option', option })
    return option
  }
  if (copies[0]!.backend.id === 'claude-code') {
    const options = []
    for (const [i, chat] of copies.entries()) options.push(await build(chat, i))
    return options
  }
  const results = await Promise.allSettled(copies.map(build))
  return results.map(result => { if (result.status === 'rejected') throw result.reason; return result.value })
}
