import type { ComponentType } from 'react'
import { catalog } from '../shared/commands'
import type { MenuCommand } from '../shared/shell'
import { actionUnavailable } from '../shared/claude'
import { actionKeys, suggestions } from './features/ask/actions'
import { routesAvailable } from '../shared/routes'
import { panels } from './panels/registry'
import { activeDoc, canArrange, protectedPosition } from './elements'
import { selectedScope, useChat } from './panels/claude/chat'
import { useEditor, type EditorState } from './store'

export interface FeatureCommand extends Omit<MenuCommand, 'enabled'> {
  enabled?(state: EditorState): boolean
  /** Leave the command out of menus entirely, for example for decks it never applies to. */
  visible?(state: EditorState): boolean
  run(): void | Promise<void>
}
export interface Contributions {
  commands?: FeatureCommand[]
  settings?: Record<string, ComponentType>
  /** Sheets the feature shows over the editor. */
  overlays?: ComponentType[]
}
// Features can contribute commands to named menus, the toolbar and the launcher,
// or fill a Settings tab without importing the editor shell.
const modules = import.meta.glob<{ default: Contributions }>('./features/*/contributions.{ts,tsx}', { eager: true })
const contributions = Object.values(modules).map(m => m.default)
export const featureCommands = new Map(contributions.flatMap(f => f.commands ?? []).map(c => [c.id, c]))
export const settingsTabs: Record<string, ComponentType> = Object.assign({}, ...contributions.map(f => f.settings))
export const overlays = contributions.flatMap(f => f.overlays ?? [])

export function registry() {
  const s = useEditor.getState()
  const el = s.element && activeDoc()?.element(s.element.ref)
  const chat = useChat.getState()
  const modal = !!(s.importProgress || s.importReport || s.manageRoutes || s.historySheet || s.exportSheet || s.creation || chat.bar || chat.showFindings || chat.options || s.popup)
  const scope = selectedScope()
  const commands = catalog({ ...s, tabs: panels, text: !!s.element?.text.trim(), modal, scope: scope.kind,
    scopeSlides: scope.kind === 'slides' ? scope.ids.length : 0, claudeBusy: chat.busy, translating: !!chat.review?.copy,
    forward: !!el && canArrange(true), backward: !!el && canArrange(false),
    reset: !!el && !protectedPosition(el) && !!(el.style.left || el.style.top || el.style.translate || el.style.width || el.style.height),
    quickActions: s.deck ? suggestions(scope, s.element?.image, routesAvailable(s.deck)) : [] })
  for (const c of commands) {
    if (c.id === 'ask/Rebuild this slide as editable') continue // Always targets the active slide.
    if (c.id.startsWith('ask/') && actionUnavailable(s.deck, scope, actionKeys[c.id.slice(4)])) c.enabled = false
  }
  if (routesAvailable(s.deck) && s.deck.manifest.routes?.length) {
    for (const route of [{ id: '', title: 'All slides' }, ...s.deck.manifest.routes]) {
      commands.push({ menu: 'Present', id: 'play-route/' + route.id, label: route.title, checked: s.route === route.id, enabled: !modal })
    }
  }
  const entries = new Map(commands.map(c => [c.id, c]))
  for (const [id, { run: _run, enabled, visible, ...spec }] of featureCommands) {
    if (visible && !visible(s)) { entries.delete(id); continue }
    const fallback = entries.get(id)
    entries.set(id, { ...fallback, ...spec, enabled: !modal && (enabled?.(s) ?? fallback?.enabled ?? !!s.deck) })
  }
  const handoff = entries.get('handoff')!
  handoff.enabled &&= !chat.busy && !chat.terminal
  return [...entries.values()]
}
