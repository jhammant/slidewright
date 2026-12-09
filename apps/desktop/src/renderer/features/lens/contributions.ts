import type { Contributions } from '../../registry'
import type { EditorState } from '../../store'
import { useEditor } from '../../store'
import { finishEdits } from '../../drafts'
import { activeDoc, selectRef } from '../../elements'
import { lensIndex, lensLayer, lensStarter } from './lens'

// Plug-in dialects keep their own markup conventions, so the lens is for native decks only.
const nativeDeck = (s: EditorState) => s.deck?.dialect?.id === 'slidewright'

async function insertLens() {
  await finishEdits()
  useEditor.setState({ sorter: false })
  const slide = useEditor.getState().active
  const doc = activeDoc()
  if (!slide || !doc) return
  const existing = lensLayer(doc, slide)
  if (existing) { selectRef(existing.ref); return }
  const ref = { slide, path: [lensIndex(doc, slide)] }
  await window.slidewright.apply([{ type: 'insertElement', parent: { slide, path: [] }, index: ref.path[0]!, html: lensStarter },
    { type: 'ensureKey', ref }], 'Insert lens layer')
  if (useEditor.getState().active === slide) selectRef(ref)
}

export default {
  commands: [
    { id: 'insertLens', menu: 'Insert', label: 'Lens Layer', visible: nativeDeck, enabled: s => !!s.active && nativeDeck(s), run: insertLens }
  ]
} satisfies Contributions
