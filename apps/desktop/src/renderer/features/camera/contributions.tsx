import type { Contributions } from '../../registry'
import { finishEdits } from '../../drafts'
import type { EditorState } from '../../store'
import { useEditor } from '../../store'
import { insertCamera } from './insert'

const nativeDeck = (s: EditorState) => s.deck?.dialect?.id === 'slidewright'
export default {
  commands: [
    { id: 'insertCamera', menu: 'Insert', label: 'Camera', visible: nativeDeck, enabled: s => !!s.active && nativeDeck(s),
      run: async () => {
        await finishEdits()
        useEditor.setState({ sorter: false })
        await insertCamera()
      } }
  ]
} satisfies Contributions
