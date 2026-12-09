/** A slide's own data-focus, read from its source in an inert template. */
export function slideFocus(html: string) {
  const template = document.createElement('template')
  template.innerHTML = html
  return template.content.firstElementChild?.getAttribute('data-focus') ?? null
}

/** The slide attribute that makes the slide's focus `on`: none when the deck-wide setting already does. */
export function focusAttribute(on: boolean, deckWide: boolean) {
  return on === deckWide ? null : on ? 'step' : 'none'
}

export function softens(own: string | null, deckWide: boolean) {
  return (own ?? (deckWide ? 'step' : '')) === 'step'
}
