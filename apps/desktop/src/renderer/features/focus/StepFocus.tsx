import { useEditor } from '../../store'
import { perform } from '../../commands'
import { focusAttribute, slideFocus, softens } from './focus'

/** Steps tab: soften earlier steps on this slide, and the same for the whole deck (deck.json). */
export function StepFocus() {
  const deck = useEditor(s => s.deck)
  const active = useEditor(s => s.active)
  const html = useEditor(s => s.html[s.active ?? ''] ?? '')
  if (!deck || !active || deck.manifest.format !== 'slidewright/1') return null
  const deckWide = deck.manifest.focus === 'step'
  const on = softens(slideFocus(html), deckWide)
  return <section aria-label="Step focus">
    <label className="check"><input type="checkbox" checked={on} onChange={e => perform(window.slidewright.apply({
      type: 'setSlideAttr', id: active, name: 'data-focus', value: focusAttribute(e.target.checked, deckWide)
    }, e.target.checked ? 'Soften earlier steps' : 'Keep earlier steps sharp'))} />Soften earlier steps</label>
    <label className="check"><input type="checkbox" checked={deckWide}
      onChange={e => perform(window.slidewright.setDeckFocus(deck.id, e.target.checked))} />Soften earlier steps on every slide</label>
    <small>Earlier steps fade and blur slightly when a later one appears, so the newest point holds attention.</small>
  </section>
}
