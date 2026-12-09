import type { Contributions } from '../../registry'
import { toggleVoice } from './store'

export default { commands: [
  { id: 'voiceReview', label: 'Voice Review', toolbarLabel: 'Voice review', menu: 'Claude', accelerator: 'CmdOrCtrl+Shift+M', toolbar: true,
    enabled: s => !!s.deck && !!s.active, run: toggleVoice }
] } satisfies Contributions
