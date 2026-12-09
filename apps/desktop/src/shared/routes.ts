import type { DeckState } from './ipc'

/** Routes, route membership and slide links: always for the built-in format, and for a dialect deck whose plug-in
 * supplied DialectDeck.routes. */
export function routesAvailable<T extends Pick<DeckState, 'dialect'>>(deck: T | null | undefined): deck is T {
  return deck?.dialect?.id === 'slidewright' || !!deck?.dialect?.routes
}

export const noRoutes = "This deck's format has no routes."
