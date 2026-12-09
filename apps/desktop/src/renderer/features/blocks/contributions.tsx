import type { Contributions } from '../../registry'
import { finishEdits } from '../../drafts'
import { openAsk } from '../ask/AskBar'
import { useChat } from '../../panels/claude/chat'
import type { EditorState } from '../../store'
import { useEditor } from '../../store'
import { BlockSource } from './BlockSource'
import { EmbedSettings } from './EmbedSettings'
import { EmbedSheet } from './EmbedSheet'
import { useBlockSheets } from './state'

// Plug-in dialects keep their own markup conventions, so these commands are for native decks only.
const nativeDeck = (s: EditorState) => s.deck?.dialect?.id === 'slidewright'
const native = (s: EditorState) => !!s.active && nativeDeck(s)
export default {
  commands: [
    { id: 'insertBlock', menu: 'Insert', label: 'Interactive Block…', visible: nativeDeck, enabled: s => native(s) && !useChat.getState().busy,
      run: async () => {
        await finishEdits()
        useEditor.setState({ sorter: false })
        openAsk('Interactive block…')
      } },
    { id: 'insertEmbed', menu: 'Insert', label: 'Web Page…', visible: nativeDeck, enabled: native,
      run: async () => {
        await finishEdits()
        useEditor.setState({ sorter: false })
        useBlockSheets.setState({ embed: true })
      } }
  ],
  overlays: [EmbedSheet, BlockSource],
  settings: { 'Web Pages': EmbedSettings }
} satisfies Contributions
