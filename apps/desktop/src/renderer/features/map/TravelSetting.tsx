import type { Travel } from '../../../shared/presentation'
import { perform } from '../../commands'
import { useEditor } from '../../store'

/** Deck-wide: how present mode moves between slides (deck.json "travel"). */
export function TravelSetting() {
  const deck = useEditor(s => s.deck)!
  return <>
    <label>Move between slides<select aria-label="Move between slides" value={deck.manifest.travel === 'fly' ? 'fly' : 'cut'}
      onChange={e => perform(window.slidewright.setTravel(deck.id, e.target.value as Travel))}>
      <option value="cut">Cut</option>
      <option value="fly">Fly across the map</option>
    </select></label>
    <small>For the whole deck. Press M while presenting to see the map of the talk.</small>
  </>
}
