import { alignments, type Alignment } from '../../../agent/geometry'
import type { Contributions } from '../../registry'
import { activeDoc, canArrange } from '../../elements'
import { useEditor } from '../../store'
import { align, changeSelection, selectionItems } from './actions'

export const labels: Record<Alignment, string> = { left: 'Align left', centre: 'Align centre', right: 'Align right',
  top: 'Align top', middle: 'Align middle', bottom: 'Align bottom', horizontal: 'Distribute horizontally', vertical: 'Distribute vertically' }
const actions = { front: 'Bring to Front', back: 'Send to Back', group: 'Group', ungroup: 'Ungroup', lock: 'Lock', unlock: 'Unlock' } as const
export default { commands: [
  ...alignments.map(kind => ({ id: 'arrange/' + kind, label: labels[kind], menu: 'Arrange',
    enabled: () => selectionItems().length >= (['horizontal', 'vertical'].includes(kind) ? 3 : 1),
    run: () => align(kind, labels[kind]) })),
  ...(Object.keys(actions) as (keyof typeof actions)[]).map(action => ({
    id: 'arrange/' + action, label: actions[action], menu: 'Arrange',
    enabled: () => {
      const items = selectionItems()
      if (action === 'front' || action === 'back') return canArrange(action === 'front')
      if (action === 'group') return items.length > 1
      if (action === 'unlock' || action === 'ungroup') return items.some(item => {
        const el = activeDoc()?.element(item.ref)
        return el && Object.hasOwn(el.attrs, action === 'unlock' ? 'data-locked' : 'data-group')
      })
      return items.length > 0
    },
    run: () => changeSelection(action, actions[action])
  })),
  { id: 'slideSource', label: 'Slide Source', menu: 'View', enabled: s => !!s.active,
    run: () => useEditor.setState(s => ({ slideSource: !s.slideSource, deckStyles: false, sorter: false })) }
] } satisfies Contributions
