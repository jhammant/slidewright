import type { SlidePatch } from './ipc'

export function patchSlides(main: Element | DocumentFragment, patch: SlidePatch, initial?: DocumentFragment) {
  const initialNodes = new Map(Array.from(initial?.children ?? [], el => [el.getAttribute('data-id'), el]))
  const existing = new Map(Array.from(main.children, el => [el.getAttribute('data-id'), el]))
  const order = new Set(patch.order)
  for (const [id, el] of existing) if (!id || !order.has(id)) el.remove()
  let cursor = main.firstElementChild
  for (const id of patch.order) {
    let el = existing.get(id)
    if (Object.hasOwn(patch.html, id)) {
      const template = document.createElement('template')
      template.innerHTML = patch.html[id]!
      // As the assembler does: a web embed waits for the player before it loads anything.
      for (const frame of template.content.querySelectorAll('iframe[data-embed]:not([srcdoc])')) frame.setAttribute('srcdoc', '')
      const replacement = template.content.firstElementChild
      if (!replacement?.matches('section.slide') || replacement.getAttribute('data-id') !== id) continue
      // Deck scripts may have applied presentation-only attributes between assembly and the ready handshake.
      if (!el || !initialNodes.get(id)?.isEqualNode(replacement)) {
        if (el === cursor) cursor = replacement
        el?.replaceWith(replacement)
        el = replacement
      }
    }
    if (!el) continue
    if (el !== cursor) main.insertBefore(el, cursor)
    cursor = el.nextElementSibling
  }
}
