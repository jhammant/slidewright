import type { DeckState } from './ipc'
import { inspectorTabs, type MenuCommand } from './shell'

export interface CommandContext {
  deck: DeckState | null
  selected: string[]
  active: string | null
  text?: boolean
  editing?: boolean
  fieldDirty?: boolean
  tabs?: { id: string; label: string }[]
  textFocus?: boolean
  canPaste?: boolean
  forward?: boolean
  backward?: boolean
  reset?: boolean
  sorter?: boolean
  inspector?: boolean
  tab?: string
  allSteps?: boolean
  zoom?: string
  modal?: boolean
  quickActions?: string[]
  scope?: 'element' | 'slides' | 'deck'
  scopeSlides?: number
  claudeBusy?: boolean
  translating?: boolean
  /** View → Map shows the deck's map in the stage area. */
  deckMap?: boolean
}
export const zoomLevels = [0.25, 0.5, 0.75, 1, 1.5, 2]
export function catalog(s: CommandContext): MenuCommand[] {
  const d = s.modal ? null : s.deck
  const open = !!d
  const order = d?.patch.order ?? []
  const selected = open && s.selected.length > 0
  const first = order.indexOf(s.active ?? '')
  const canMoveUp = selected && order.some((id, i) => s.selected.includes(id) && i > 0 && !s.selected.includes(order[i - 1]!))
  const canMoveDown = selected && order.some((id, i) => s.selected.includes(id) && i + 1 < order.length && !s.selected.includes(order[i + 1]!))
  const present = !!d?.slides.some(slide => !slide.hidden)
  const presentHere = present && !!d?.slides[first] && !d.slides[first].hidden
  const inspectorVisible = !!s.inspector && !s.sorter
  const text = open && !!s.text
  const result: MenuCommand[] = []
  function add(menu: string, id: string, label: string, accelerator?: string, enabled = open, checked?: boolean) {
    result.push({ id, menu, label, accelerator, enabled, checked })
  }
  add('Application', 'settings', 'Settings…', 'CmdOrCtrl+,', true)
  add('File', 'newWindow', 'New Window', undefined, true)
  add('File', 'newDeck', 'New Deck…', 'CmdOrCtrl+N', !s.modal)
  add('Welcome', 'blankDeck', 'Blank deck', undefined, !s.modal)
  add('Welcome', 'describe', 'Describe it', undefined, !s.modal && !s.claudeBusy)
  add('File', 'open-deck', 'Open Deck…', 'CmdOrCtrl+O', !s.modal)
  add('File', 'importDeck', 'Import…', undefined, !s.modal)
  add('File', 'sample', 'Open Sample Deck', undefined, !s.modal)
  add('File', 'saveVersion', 'Save a Version…', 'CmdOrCtrl+S')
  add('File', 'browseHistory', 'Browse Version History…', 'CmdOrCtrl+Shift+Y')
  add('File', 'rename', 'Rename…', undefined, open && d.dialect?.rename !== false)
  add('File', 'reveal', 'Reveal in Finder')
  add('File', 'terminal', 'Open in Terminal')
  add('File', 'handoff', 'Continue in Claude Code', undefined, open && d.dialect?.copy !== false)
  add('File', 'package', 'Package as One File…', undefined, open && d.dialect?.exportHtml !== false)
  add('File', 'export', 'Export…', 'CmdOrCtrl+Shift+E')
  add('Export As', 'exportPdf', 'PDF…')
  add('Export As', 'exportHtml', 'HTML…', undefined, open && d.dialect?.exportHtml !== false)
  add('Export As', 'exportPng', 'Images…')
  add('File', 'print', 'Print…', 'CmdOrCtrl+P')
  add('Edit', 'undo', d?.undo ? 'Undo ' + d.undo : 'Undo', 'CmdOrCtrl+Z', !!d?.undo || !!s.editing || !!s.fieldDirty)
  add('Edit', 'redo', d?.redo ? 'Redo ' + d.redo : 'Redo', 'CmdOrCtrl+Shift+Z', !!d?.redo)
  add('Edit', 'cut', 'Cut', 'CmdOrCtrl+X', selected || !!s.textFocus || !!s.editing)
  add('Edit', 'copy', 'Copy', 'CmdOrCtrl+C', selected || !!s.textFocus || !!s.editing)
  add('Edit', 'paste', 'Paste', 'CmdOrCtrl+V', !!s.textFocus || !!s.editing || (open && !!s.canPaste))
  add('Edit', 'pasteAndMatchStyle', 'Paste and Match Style', undefined, !!s.textFocus || !!s.editing)
  add('Edit', 'editDuplicate', 'Duplicate', 'CmdOrCtrl+D', selected)
  add('Edit', 'editDelete', 'Delete', undefined, selected)
  add('Edit', 'selectAll', 'Select All', 'CmdOrCtrl+A', selected || !!s.textFocus || !!s.editing)
  add('Edit', 'find', 'Find…', 'CmdOrCtrl+F', order.length > 0)
  add('Insert', 'text', 'Text', undefined, selected)
  add('Insert', 'image', 'Image…', undefined, selected)
  add('Insert', 'addWithClaude', 'Add with Claude…', undefined, selected && d.dialect?.copy !== false && !s.claudeBusy)
  for (const t of d?.templates.length ? d.templates : [{ id: '', title: 'Blank slide' }])
    add('Slide from Template', 'template/' + t.id, t.title, undefined, open && d.dialect?.templates !== false)
  add('Slide', 'newSlide', 'New Slide', 'CmdOrCtrl+Shift+N', open && d.dialect?.templates !== false)
  add('Slide', 'duplicate', 'Duplicate Slide', undefined, selected)
  add('Slide', 'delete', 'Delete Slide', undefined, selected)
  add('Slide', 'hide', d?.slides[first]?.hidden ? 'Show Slide' : 'Hide Slide', 'CmdOrCtrl+Shift+H', selected)
  add('Slide', 'moveUp', 'Move Up', 'Alt+Up', canMoveUp)
  add('Slide', 'moveDown', 'Move Down', 'Alt+Down', canMoveDown)
  add('Slide', 'moveStart', 'Move to Start', undefined, canMoveUp)
  add('Slide', 'moveEnd', 'Move to End', undefined, canMoveDown)
  for (const [id, label, enabled] of [
    ['next', 'Next Slide', first < order.length - 1], ['previous', 'Previous Slide', first > 0],
    ['first', 'First Slide', first > 0], ['last', 'Last Slide', first < order.length - 1]
  ] as const) add('Slide', id, label, undefined, selected && enabled)
  for (const [id, label, key] of [['bold','Bold','B'],['italic','Italic','I'],['underline','Underline','U']] as const)
    add('Format', id, label, 'CmdOrCtrl+' + key, open && !!s.editing)
  add('Format', 'bigger', 'Bigger', 'CmdOrCtrl+Plus', text)
  add('Format', 'smaller', 'Smaller', 'CmdOrCtrl+-', text)
  for (const direction of ['Left', 'Centre', 'Right']) add('Format', 'align' + direction, 'Align ' + direction, undefined, text)
  add('Arrange', 'forward', 'Bring Forward', undefined, open && !!s.forward)
  add('Arrange', 'backward', 'Send Backward', undefined, open && !!s.backward)
  add('Format', 'resetSize', 'Reset Position and Size', undefined, open && !!s.reset)
  add('View', 'navigator', 'Navigator', 'CmdOrCtrl+1', open, !s.sorter)
  add('View', 'sorter', 'Sorter', 'CmdOrCtrl+2', open, !!s.sorter)
  add('View', 'map', 'Map', undefined, open && !s.sorter && present && (!d.dialect || d.dialect.id === 'slidewright'), !!s.deckMap)
  if (s.deck?.stylesheet) add('View', 'deckStyles', 'Deck Styles')
  add('View', 'inspector', (inspectorVisible ? 'Hide' : 'Show') + ' Inspector', 'Alt+CmdOrCtrl+I')
  const tabs = s.tabs ?? inspectorTabs.map(label => ({ id: label.toLowerCase(), label }))
  for (const tab of tabs) add('Inspector', 'tab/' + tab.id, tab.label, undefined, open, inspectorVisible && s.tab === tab.id)
  add('View', 'allSteps', 'Show All Steps', undefined, open && !s.sorter, !!s.allSteps)
  add('View', 'zoomIn', 'Zoom In', undefined, open && !s.sorter && s.zoom !== '2')
  add('View', 'zoomOut', 'Zoom Out', undefined, open && !s.sorter && s.zoom !== '0.25')
  add('View', 'zoomFit', 'Zoom to Fit', undefined, open && !s.sorter)
  add('View', 'reload', 'Reload Preview', undefined, open && !s.sorter)
  add('Present', 'presentStart', 'Play from Start', 'CmdOrCtrl+Shift+Enter', present)
  add('Present', 'presentCurrent', 'Play from Current Slide', s.editing || s.textFocus ? undefined : 'CmdOrCtrl+Enter', presentHere)
  const nativePlayback = present && (!d?.dialect || d.dialect.id === 'slidewright')
  add('Present', 'presentLoop', 'Play on a Loop', undefined, nativePlayback)
  add('Present', 'presentScroll', 'Scroll View', undefined, nativePlayback)
  add('Present', 'rehearse', 'Rehearse', undefined, presentHere)
  const canAsk = open && d.dialect?.copy !== false && !s.claudeBusy
  const hasContent = canAsk && order.length > 0
  const scope = s.scope ?? (selected ? 'slides' : 'deck')
  add('Claude', 'claude', 'Ask Claude…', 'CmdOrCtrl+K', canAsk)
  add('Claude', 'ask/Show me three options', 'Show Me Three Options', undefined, hasContent && !s.translating &&
    (scope === 'element' || (scope === 'slides' && (s.scopeSlides ?? s.selected.length) === 1)))
  add('Claude', 'ask/Rebuild this slide as editable', 'Rebuild this slide as editable', undefined,
    !!hasContent && !!d?.slides[first]?.classes.includes('pdf-page'))
  add('Claude', 'ask/Review the deck', 'Review the Deck', undefined, hasContent)
  add('Claude', 'ask/Write speaker notes', 'Write Speaker Notes', undefined, hasContent)
  add('Claude', 'ask/Likely questions', 'Likely Questions', undefined, hasContent)
  add('Claude', 'ask/Draw this', 'Draw This…', undefined, hasContent && scope !== 'deck')
  for (const label of s.quickActions ?? []) {
    if (label !== 'Write all speaker notes' && !result.some(c => c.id === 'ask/' + label)) add('More Claude Actions', 'ask/' + label, label, undefined, hasContent)
  }
  add('Claude', 'claudeSettings', 'Claude Settings…', undefined, true)
  return result
}
