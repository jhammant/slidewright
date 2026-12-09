import { useEffect, useRef, useState } from 'react'
import type { PageReport } from '../../../shared/presentation'
import { choose, useEditor } from '../../store'
import './map.css'

/**
 * View → Map: the player's own map of the selected route, read-only, over the stage. A click or
 * Enter on a slide selects it and returns to editing; M or Escape returns to the slide you were on.
 */
export function DeckMap() {
  const open = useEditor(s => s.deckMap && !s.sorter)
  const deck = useEditor(s => s.deck)
  const route = useEditor(s => s.route)
  const version = useEditor(s => s.previewVersion)
  return open && deck ? <MapView id={deck.id} version={deck.reload + '-' + version} route={route} /> : null
}

function MapView({ id, version, route }: { id: string; version: string; route: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  // The map opens on the slide being edited; picking another one moves the editor there.
  const [start] = useState(() => useEditor.getState().active ?? '')
  const origin = 'deck://' + id
  const params = new URLSearchParams({ mode: 'present', control: 'map', blocks: 'static', r: version })
  if (route) params.set('route', route)
  useEffect(() => {
    function message(e: MessageEvent<PageReport>) {
      if (e.origin !== origin || e.source !== frame.current?.contentWindow || e.data?.type !== 'map' || e.data.open) return
      const picked = e.data.id
      if (typeof picked === 'string' && useEditor.getState().deck?.patch.order.includes(picked)) choose(picked)
      useEditor.setState({ deckMap: false })
    }
    window.addEventListener('message', message)
    return () => window.removeEventListener('message', message)
  }, [origin])
  const close = () => useEditor.setState({ deckMap: false })
  return <div className="deck-map-view" role="region" aria-label="Map of the deck">
    <div className="deck-map-bar">
      <span>Click a slide, or choose one with the arrow keys and press Enter, to edit it. Reorder slides in the sorter.</span>
      <button onClick={close}>Back to editing</button>
    </div>
    <iframe ref={frame} src={origin + '/__page?' + params + (start ? '#' + encodeURIComponent(start) : '')} title="Map of the deck"
      sandbox="allow-scripts allow-same-origin" onLoad={() => frame.current?.focus()} />
  </div>
}
