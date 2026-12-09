import type { Contributions } from '../../registry'
import { finishEdits } from '../../drafts'
import { RecordSheet } from './RecordSheet'
import { useRecordSheet } from './store'

export default {
  commands: [
    { id: 'recordTalk', menu: 'Present', label: 'Record Talk…',
      // Recording draws the native player's slide area, so it is for Slidewright decks with something to show.
      enabled: s => s.deck?.dialect?.id === 'slidewright' && s.deck.slides.some(slide => !slide.hidden),
      run: async () => {
        await finishEdits()
        useRecordSheet.setState({ open: true })
      } }
  ],
  overlays: [RecordSheet]
} satisfies Contributions
