import type { MenuItemConstructorOptions as Item } from 'electron'
import type { MenuCommand, RecentDeck } from '../shared/shell'

export const helpRoot = 'https://github.com/jhammant/slidewright'
export const helpLinks: Record<string, string> = {
  help: helpRoot + '/blob/main/docs/README.md', formatReference: helpRoot + '/blob/main/docs/FORMAT.md', reportIssue: helpRoot + '/issues/new'
}
export function menuTemplate(commands: MenuCommand[], recent: RecentDeck[], run: (id: string) => void,
  platform: string, packaged: boolean, update?: string): Item[] {
  const mac = platform === 'darwin'
  const sep: Item = { type: 'separator' }
  const item = (c: MenuCommand): Item => c.id === 'pasteAndMatchStyle'
    ? { role: 'pasteAndMatchStyle', enabled: c.enabled }
    : {
        id: c.id, label: c.label, accelerator: c.accelerator, enabled: c.enabled,
        ...(c.checked !== undefined && { type: 'checkbox' as const, checked: c.checked }), click: () => run(c.id)
      }
  const group = (name: string) => commands.filter(c => c.menu === name).map(item)
  const action = (id: string, label: string, enabled = true): Item => ({ id, label, enabled, click: () => run(id) })
  const menu = (label: string, submenu: Item[]): Item => ({ label, submenu })
  const nest = (label: string) => ({ ...menu(label, group(label)), enabled: group(label).some(i => i.enabled) })
  const file = group('File')
  if (!mac) {
    const reveal = file.find(i => i.id === 'reveal')
    if (reveal) reveal.label = 'Show in Folder'
  }
  file.splice(file.findIndex(i => i.id === 'sample'), 0, { label: 'Open Recent', enabled: !!recent.length && file.find(i => i.id === 'open-deck')?.enabled,
    submenu: [...recent.map(r => action('recent/' + r.path, r.title + ' — ' + r.path)), sep, action('clearRecent', 'Clear Menu')] })
  file.splice(file.findIndex(i => i.id === 'rename'), 0, sep, { role: 'close', label: 'Close Window', accelerator: 'CmdOrCtrl+W' }, sep)
  const exportIndex = file.findIndex(i => i.id === 'export')
  const exportCommand = file[exportIndex]!
  file.splice(exportIndex, 1, { label: 'Export…', enabled: exportCommand.enabled,
    submenu: [{ ...exportCommand, label: 'Choose Format…' }, sep, ...group('Export As')] })
  const edit = group('Edit')
  edit.splice(2, 0, sep)
  if (mac) edit.push(sep, action('dictation', 'Start Dictation…', commands.find(c => c.id === 'pasteAndMatchStyle')?.enabled), action('emoji', 'Emoji & Symbols'))
  const view = group('View')
  view.splice(view.findIndex(i => i.id === 'inspector') + 1, 0, nest('Inspector'))
  view.push(sep, { role: 'togglefullscreen' })
  if (!packaged) view.push({ role: 'toggleDevTools' })
  return [
    menu('Slidewright', [{ role: 'about', label: 'About Slidewright' }, sep, ...group('Application'), sep,
      ...(mac ? [{ role: 'services' }, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep] as Item[] : []), { role: 'quit' }]),
    menu('File', file), menu('Edit', edit), menu('Insert', [...group('Insert'), nest('Slide from Template')]),
    ...['Slide','Format','Arrange'].map(n => menu(n, group(n))), menu('View', view),
    menu('Present', group('Present')), menu('Claude', [...group('Claude'),
      ...(group('More Claude Actions').length ? [sep, nest('More Claude Actions')] : [])]),
    { role: 'windowMenu', label: 'Window', submenu: [{ role: 'minimize' }, ...(mac ? [{ role: 'zoom' }, sep, { role: 'front' }] as Item[] : [])] },
    { role: 'help', ...menu('Help', [action('help', 'Slidewright Help'), action('formatReference', 'Deck Format Reference'), action('reportIssue', 'Report an Issue'),
      ...(update ? [sep, action('update', 'Slidewright ' + update + ' Is Available…')] : [])]) }
  ]
}

/** Labels, checkmarks and enablement can change in place while the native menu is tracking focus. */
export function menuStructure(template: Item[]) {
  return JSON.stringify(template, (key, value) =>
    key === 'label' || key === 'enabled' || key === 'checked' || key === 'click' ? undefined : value)
}

export function updateMenuItems(menu: Electron.Menu, template: Item[]): boolean {
  if (menu.items.length !== template.length) return false
  for (const [i, spec] of template.entries()) {
    const item = menu.items[i]!
    if (spec.id && spec.id !== item.id) return false
    if (Array.isArray(spec.submenu) && (!item.submenu || !updateMenuItems(item.submenu, spec.submenu))) return false
    if (spec.label !== undefined && item.label !== spec.label) item.label = spec.label
    if (spec.enabled !== undefined && item.enabled !== spec.enabled) item.enabled = spec.enabled
    if (spec.checked !== undefined && item.checked !== spec.checked) item.checked = spec.checked
  }
  return true
}
