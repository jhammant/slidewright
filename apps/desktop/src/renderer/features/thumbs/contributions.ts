import type { Contributions } from '../../registry'
import type { EditorState } from '../../store'
import { useEditor } from '../../store'
import { previewSteps } from './store'

const activeSteps = (s: EditorState) => s.deck?.slides.find(slide => slide.id === s.active)?.stepCount ?? 0

export default { commands: [
  { id: 'previewSteps', label: 'Preview Steps', menu: 'Slide', enabled: s => activeSteps(s) > 0,
    run: () => { const { active } = useEditor.getState(); if (active) previewSteps(active) } }
] } satisfies Contributions
