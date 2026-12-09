import { cutDuration, type Scope } from '../../../shared/claude'

export const actions = {
  element: ['Tighten', 'Make it a headline', 'Rewrite for executives', 'Show me three options', 'Draw this'],
  slides: ['Add to this slide…', 'Rebuild this slide as editable', 'Simplify', 'Fix the layout', 'Add steps', 'Write speaker notes', 'Show me three options', 'Draw this', 'Improve layout'],
  deck: ['Make a shorter cut…', 'Review the deck', 'Make it consistent', 'Cut to N minutes', 'Write all speaker notes', 'Likely questions', 'Translate as a separate copy', 'Tighten every slide']
}
export const actionKeys: Record<string, string> = {
  'Rebuild this slide as editable': 'rebuild-pdf',
  'Make a shorter cut…': 'shorter', 'Review the deck': 'review', 'Likely questions': 'questions', 'Show me three options': 'options',
  'Draw this': 'draw', 'Write speaker notes': 'notes', 'Write all speaker notes': 'notes',
  'Translate as a separate copy': 'translate', 'Cut to N minutes': 'cut', Tighten: 'tighten',
  'Tighten every slide': 'tighten', 'Make it a headline': 'headline', 'Rewrite for executives': 'executives',
  Simplify: 'simplify', 'Fix the layout': 'layout', 'Improve layout': 'layout', 'Add steps': 'steps',
  'Make it consistent': 'consistent', 'Interactive block…': 'block', 'Change this block…': 'change-block', 'Add to this slide…': 'add'
}
/** Actions that need the user's words before they can run. */
export const needsDetail = ['translate', 'cut', 'shorter', 'draw', 'block', 'change-block', 'add']
export const detailLabels: Record<string, string> = { shorter: 'Target duration in minutes', draw: 'Describe the diagram or paste data rows', cut: 'Target duration in minutes',
  translate: 'Target language', block: 'What should it do? For example: a slider for team size that shows the yearly cost',
  'change-block': 'What should change?', add: 'What should Claude add? For example: a chart of these three numbers, or a quote on the right', notes: 'Speaking time or style (optional)', review: 'Talk duration or review focus (optional)' }
export function identifyAction(request: string) {
  const name = Object.keys(actionKeys).find(label => label.toLowerCase() === request.trim().toLowerCase())
  if (name) return actionKeys[name]
  if (cutDuration.test(request)) return 'shorter'
  if (/^translate\b.*\b(separate|new) (copy|deck|folder)\b/i.test(request)) return 'translate'
  return undefined
}
export function suggestions(scope: Scope, visualElement = false, routes = true, block = false) {
  if (scope.kind === 'element' && block) return ['Change this block…', 'Show me three options']
  if (scope.kind === 'element' && visualElement) return ['Draw this', 'Fix the layout', 'Show me three options']
  return actions[scope.kind].filter(label => routes || label !== 'Make a shorter cut…').filter(label => label !== 'Show me three options' || scope.kind !== 'slides' || scope.ids.length === 1)
}
