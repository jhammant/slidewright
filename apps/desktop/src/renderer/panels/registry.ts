import { inspectorTabs } from '../../shared/shell'
import { SlidePanel } from './slide/SlidePanel'
import { ClaudePanel } from './claude/ClaudePanel'

import { FormatPanel } from './format/FormatPanel'
import { StepsPanel } from './steps/StepsPanel'

const components = { Slide: SlidePanel, Format: FormatPanel, Steps: StepsPanel, Claude: ClaudePanel }
export const panels = inspectorTabs.map(label => ({ id: label.toLowerCase(), label, component: components[label] }))
