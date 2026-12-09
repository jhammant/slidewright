import { useEffect, useState } from 'react'
import { Columns2, ZoomIn, SquarePlus, Type, Image, Play, ChevronDown, Share, Ellipsis, SlidersHorizontal,
  Layers, PanelsTopLeft, Sparkles, Puzzle, Mic, Save, Package, WandSparkles, type LucideIcon } from 'lucide-react'
import type { MenuCommand, PopupItem } from '../../shared/shell'
import { zoomLevels } from '../../shared/commands'
import { command, perform, popup } from '../commands'
import { registry } from '../registry'
import { useEditor } from '../store'
import { toolbarLayout } from './toolbar-layout'
import { useChat } from '../panels/claude/chat'
import { reviewOpen, useVoice } from '../features/voice/store'

const icons: Record<string, LucideIcon> = { view: Columns2, zoom: ZoomIn, newSlide: SquarePlus, text: Type, image: Image,
  presentCurrent: Play, export: Share, more: Ellipsis, Format: SlidersHorizontal, Steps: Layers, Slide: PanelsTopLeft, Claude: Sparkles, voiceReview: Mic,
  saveVersion: Save, package: Package, addWithClaude: WandSparkles }
function shortcut(c?: MenuCommand) {
  const key = c?.accelerator
  if (!key) return ''
  const mac = document.documentElement.dataset.platform === 'darwin'
  return ' (' + (mac ? key.replace('CmdOrCtrl+', '⌘').replace('Shift+', '⇧').replace('Alt+', '⌥') : key.replace('CmdOrCtrl', 'Ctrl')) + ')'
}
function DocumentTitle() {
  const { deck, renaming } = useEditor()
  if (!deck) return null
  function finish(title: string) {
    useEditor.setState({ renaming: false })
    if (title.trim() && title !== deck!.manifest.title) perform(window.slidewright.rename(title.trim()))
  }
  return <div className="document-title">
    {renaming ? <input autoFocus aria-label="Deck title" defaultValue={deck.manifest.title} onFocus={e => e.target.select()}
      onBlur={e => { if (useEditor.getState().renaming) finish(e.currentTarget.value) }}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') useEditor.setState({ renaming: false })
      }} /> :
      <button aria-label="Deck title" disabled={deck.dialect?.rename === false} title={deck.dialect?.rename === false ? "Rename the deck in its source file." : "Double-click to rename"} onDoubleClick={() => perform(command('rename'))}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === 'F2') perform(command('rename')) }}>{deck.manifest.title}</button>}
    <small>{deck.folder?.split(/[\\/]/).at(-1)}</small>
  </div>
}
export function Toolbar() {
  const state = useEditor()
  const [width, setWidth] = useState(window.innerWidth)
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const layout = toolbarLayout(width)
  const reviewing = useVoice(s => reviewOpen(s.state))
  const aside = useChat(s => !!s.voiceAside)
  const voiceShowing = reviewing && !aside
  const entries = registry()
  const byId = new Map(entries.map(c => [c.id, c]))
  const list = (...ids: string[]) => ids.map(id => byId.get(id)).filter((c): c is MenuCommand => !!c)
  const zoomMenu = (): PopupItem[] => [{ id: 'zoomFit', label: 'Fit', checked: state.zoom === 'Fit' },
    ...zoomLevels.map(v => ({ id: 'zoom/' + v, label: v * 100 + '%', checked: state.zoom === String(v) }))]
  function tool(id: string, label: string, menu?: PopupItem[], hint?: string) {
    if (layout.hidden.includes(id)) return null
    const Icon = icons[id] ?? Puzzle
    const spec = byId.get(id)
    return <button key={id} className="tool" aria-label={label} title={hint ?? label + shortcut(spec)} aria-haspopup={menu ? 'menu' : undefined}
      disabled={spec?.enabled === false || (menu && !menu.some(c => c.enabled !== false))} onClick={e => {
        const box = e.currentTarget.getBoundingClientRect()
        perform(menu ? popup(menu, { x: box.left, y: box.bottom }) : command(id))
      }}><Icon aria-hidden="true" /><span>{label}</span></button>
  }
  const extras = entries.filter(c => c.toolbar)
  const visibleExtras = extras.slice(0, Math.max(0, Math.floor((width - 1100) / 100)))
  const more = [...layout.hidden.flatMap(id => id === 'zoom' ? list('zoomIn','zoomOut','zoomFit') : list(id)),
    ...extras.slice(visibleExtras.length), ...(layout.history ? list('undo','redo') : []), { id: 'issues', label: 'Lint issues' }]
  const present = entries.filter(c => c.menu === 'Present')
  return <header className={'toolbar' + (layout.labels ? '' : ' compact')} aria-label="Editor toolbar">
    <div className="tools leading">
      {tool('view', 'View', list('navigator','sorter','slideSource','deckStyles'), 'Navigator' + shortcut(byId.get('navigator')) + ' / Sorter' + shortcut(byId.get('sorter')))}
      {tool('zoom', 'Zoom', state.sorter ? [] : zoomMenu())}
      {tool('newSlide', 'Add Slide', entries.filter(c => c.menu === 'Slide from Template'))}
      {!layout.hidden.includes('text') && <i className="divider" />}
      {tool('text', 'Text')}{tool('image', 'Image')}{tool('addWithClaude', 'Add +', undefined, 'Type what you want and Claude adds it to this slide')}
      <i className="divider" />
      <div className="split">{tool('presentCurrent', 'Play')}
        <button className="split-arrow" aria-label="Playback options" aria-haspopup="menu" title="Playback options" disabled={!present.some(c => c.enabled)}
          onClick={e => { const box = e.currentTarget.getBoundingClientRect(); perform(popup(present, { x: box.left, y: box.bottom })) }}><ChevronDown size={10} /></button></div>
    </div>
    <DocumentTitle />
    <div className="tools trailing">
      {visibleExtras.map(c => tool(c.id, c.toolbarLabel ?? c.label))}
      {tool('saveVersion', 'Save', undefined, 'Every change is saved as you make it. Save keeps a version you can go back to' + shortcut(byId.get('saveVersion')))}
      {tool('package', 'Package', undefined, 'Package the deck as one HTML file you can send')}
      {tool('export', 'Export')}
      <div role="tablist" aria-label="Inspector panels" className="segments">{entries.filter(c => c.menu === 'Inspector').map(({ id, label }) => {
        const selected = !!byId.get(id)?.checked && !state.sorter
        const Icon = icons[label] ?? Puzzle
        return <button role="tab" aria-label={label} aria-selected={selected} aria-controls="panel" className="tool" key={id}
          title={selected && !(label === 'Claude' && voiceShowing) ? 'Hide Inspector' + shortcut(byId.get('inspector')) : label === 'Claude' && voiceShowing ? 'Claude chat' : label}
          onClick={() => {
            // The Claude button always leads to the chat: a voice review that has the panel steps aside.
            if (label === 'Claude' && reviewOpen(useVoice.getState().state) && !useChat.getState().voiceAside) {
              useChat.setState({ voiceAside: true })
              if (selected) return
            }
            perform(command(selected ? 'inspector' : id))
          }}><Icon aria-hidden="true" /><span>{label}</span></button>
      })}</div>
      {tool('more', 'More', more)}
    </div>
  </header>
}
