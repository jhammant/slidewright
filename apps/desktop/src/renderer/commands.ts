import { openAsk } from './features/ask/AskBar'
import { ask, selectedScope, useChat } from './panels/claude/chat'
import { featureCommands, registry } from './registry'
import { zoomLevels } from '../shared/commands'
import type { PopupItem } from '../shared/shell'
import { sendToAgent } from './agent'
import { activeDoc, elementAction, imageAction, insertText, style } from './elements'
import { finishEdits } from './drafts'
import type { Op } from '@slidewright/core'
import { insertionPoint } from '../shared/element-ops'
import { changeSelection, selectRefs, selectionItems } from './features/arrange/actions'
import type { Command } from '../shared/ipc'
import { choose, currentSlide, useEditor } from './store'

export function perform(work: Promise<unknown>) {
  void work.catch(error => useEditor.setState({ notice: error instanceof Error ? error.message : String(error) }))
}

export function selectCreated(ids: string[]) {
  if (ids.length) {
    choose(ids[0]!)
    useEditor.setState({ selected: ids })
  }
}

export function reorder(ids: string[], destination: number) {
  const { deck } = useEditor.getState()
  if (!deck || !ids.length) return
  const order = [...deck.patch.order]
  const group = order.filter(id => ids.includes(id))
  const others = order.filter(id => !ids.includes(id))
  others.splice(Math.max(0, Math.min(others.length, destination)), 0, ...group)
  // Move only the selected sections. Direction matters when moving a block forward.
  const ops: Op[] = []
  const shift = (id: string) => {
    const from = order.indexOf(id)
    const to = others.indexOf(id)
    if (from === to) return
    ops.push({ type: 'moveSlide', id, toIndex: to })
    order.splice(from, 1)
    order.splice(to, 0, id)
  }
  group.filter(id => order.indexOf(id) < others.indexOf(id)).reverse().forEach(shift)
  group.forEach(shift)
  if (ops.length) perform(window.slidewright.apply(ops, 'Move slides'))
}

export async function popup(items: PopupItem[], point?: { x: number; y: number }) {
  const deckId = useEditor.getState().deck?.id
  const id = await window.slidewright.nativeMenu(items, point)
  if (id && useEditor.getState().deck?.id === deckId && items.some(i => i.id === id && i.enabled !== false)) await command(id)
}

export async function command(name: Command) {
  const state = useEditor.getState()
  const feature = featureCommands.get(name)
  if (feature) {
    if (registry().find(c => c.id === name)?.enabled) await feature.run()
    return
  }
  const api = window.slidewright
  if (name === 'claudeSettings') return api.settings('Claude')
  if (['newDeck','blankDeck','describe'].includes(name)) {
    if (!registry().find(c => c.id === name)?.enabled) return
    await finishEdits()
    if (name === 'blankDeck') return api.newDeck()
    useEditor.setState({ creation: name === 'newDeck' ? 'choose' : 'describe' })
    return
  }
  if (name === 'importDeck') {
    try { await api.importDeck() }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      useEditor.setState({ notice: message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') })
      return
    }
    return
  }
  if (name.startsWith('selectSlide/')) {
    await finishEdits()
    choose(name.slice('selectSlide/'.length))
    return
  }
  if (name === 'open-deck') return api.open()
  if (name === 'sample') return api.sample()
  const target = document.activeElement
  const textFocus = state.editing || (target instanceof HTMLElement && (target.matches('textarea,input') || target.isContentEditable))
  if (textFocus) {
    if (name === 'cut' || name === 'copy' || name === 'paste' || name === 'selectAll') return api.editText(name)
    if (name === 'editDelete') return api.editText('delete')
  }
  const { deck, active, selected } = state
  if (!deck || state.importProgress || state.importReport || state.exportSheet || state.historySheet) return
  const slide = currentSlide(deck, active)
  const ids = deck.patch.order.filter(id => selected.includes(id))
  const at = slide ? slide.index + 1 : 0
  const element = state.element
  if (name.startsWith('play-route/')) {
    const route = name.slice('play-route/'.length)
    useEditor.setState({ route })
    await finishEdits()
    return api.present(deck.id, { route, fromSlideId: active ?? undefined })
  }
  if (name.startsWith('template/')) {
    await finishEdits()
    selectCreated(await api.insert(name.slice(9), at))
    return
  }
  if (name.startsWith('tab/')) {
    const tab = name.slice(4)
    await finishEdits()
    useEditor.setState({ tab, inspector: true, sorter: false })
    return
  }
  if (name.startsWith('ask/')) {
    const scope = selectedScope()
    const prompt = name.slice(4)
    if (!registry().find(c => c.id === name)?.enabled) return
    if (prompt === 'Rebuild this slide as editable' && active) {
      await ask(prompt, { kind: 'slides', ids: [active] })
    } else if (prompt === 'Write speaker notes' && scope.kind === 'element') {
      await ask(prompt, { kind: 'slides', ids: [scope.ref.slide] })
    } else await ask(prompt, scope)
    return
  }
  if (name.startsWith('zoom/')) { useEditor.setState({ zoom: name.slice(5) }); return }
  switch (name) {
    case 'saveVersion': case 'browseHistory':
      await finishEdits()
      if (useEditor.getState().deck?.id === deck.id) useEditor.setState({ historySheet: name === 'saveVersion' ? 'save' : 'browse' })
      return
    case 'issues': useEditor.setState({ popup: 'issues' }); return
    case 'deckStyles':
      if (deck.stylesheet) useEditor.setState({ deckStyles: !state.deckStyles, slideSource: false, sorter: false })
      return
    case 'rename': if (deck.dialect?.rename === false) return; useEditor.setState({ renaming: true }); return
    case 'find': await finishEdits(); useEditor.setState({ find: true }); document.querySelector<HTMLInputElement>('#find-text')?.select(); return
    case 'terminal': case 'reveal': return api.shellCommand(name)
    case 'handoff': {
      if (!registry().find(c => c.id === name)?.enabled) return
      await finishEdits()
      const chat = useChat.getState()
      useEditor.setState({ tab: 'claude', inspector: true, sorter: false })
      useChat.setState({ busy: true })
      try {
        await api.claudeHandoff(deck.id, chat.request || chat.lastRequest, selectedScope())
        if (deck.id === useEditor.getState().deck?.id) useChat.setState({ terminal: true, open: true })
      } finally { if (deck.id === useEditor.getState().deck?.id) useChat.setState({ busy: false }) }
      return
    }
    case 'inspector': await finishEdits(); useEditor.setState({ inspector: state.sorter || !state.inspector, sorter: false }); return
    case 'text': case 'image':
      await finishEdits()
      useEditor.setState({ sorter: false })
      if (name === 'text') await insertText()
      else await imageAction(null)
      return
    case 'editText': if (element?.editable) sendToAgent({ type: 'beginTextEdit', ref: element.ref }); return
    case 'bold': case 'italic': case 'underline':
      if (state.editing) sendToAgent({ type: 'formatText', action: name })
      return
    case 'bigger': case 'smaller':
      if (element) {
        const size = parseFloat(element.styles['font-size'] ?? '')
        if (Number.isFinite(size)) await style(element.ref, { 'font-size': Math.max(1, size + (name === 'bigger' ? 1 : -1)) + 'px' }, 'Change font size')
      }
      return
    case 'alignLeft': case 'alignRight': case 'alignCentre':
      if (element) await style(element.ref, { 'text-align': name === 'alignCentre' ? 'center' : name.slice(5).toLowerCase() }, 'Align text')
      return
    case 'forward': return elementAction('Bring forward')
    case 'backward': return elementAction('Send backward')
    case 'resetSize': return elementAction('Reset position and size')
    case 'appear': return elementAction('Appear on a new step')
    case 'removeStep': return elementAction('Remove from steps')
    case 'zoomFit': useEditor.setState({ zoom: 'Fit' }); return
    case 'zoomIn': case 'zoomOut': {
      const level = state.zoom === 'Fit' ? state.fitScale : Number(state.zoom)
      const next = name === 'zoomIn' ? zoomLevels.find(v => v > level) ?? zoomLevels.at(-1)! :
        [...zoomLevels].reverse().find(v => v < level) ?? zoomLevels[0]!
      useEditor.setState({ zoom: String(next) })
      return
    }
    case 'previous': case 'next': case 'first': case 'last': {
      const index = { first: 0, last: deck.slides.length - 1, previous: at - 2, next: at }[name]
      const id = deck.patch.order[index]
      if (id) { await finishEdits(); choose(id) }
      return
    }
    case 'selectAll':
      if (!state.sorter && !document.activeElement?.closest('.navigator,.sorter')) { sendToAgent({ type: 'selectAll' }); return }
      useEditor.setState({ selected: deck.patch.order })
      return
    case 'print': return command('exportPdf')
    case 'package': return command('exportHtml')
    case 'addWithClaude':
      await finishEdits()
      useEditor.setState({ sorter: false })
      openAsk('Add to this slide…')
      return
    case 'export': case 'exportPdf': case 'exportHtml': case 'exportPng': {
      await finishEdits()
      const options = await api.exportOptions(deck.id)
      if (useEditor.getState().deck?.id !== deck.id) return
      const formats = { exportPdf: 'pdf', exportHtml: 'html', exportPng: 'png' } as const
      const format = name === 'export' ? options.format : formats[name]
      useEditor.setState({ exportSheet: { ...options, route: state.route || undefined, format }, popup: null, context: null })
      return
    }
    case 'claude':
      if (!registry().find(c => c.id === name)?.enabled) return
      await finishEdits()
      if (useEditor.getState().deck?.id === deck.id) openAsk()
      return
    case 'undo': case 'redo':
      await finishEdits()
      await api[name]()
      return
    case 'navigator': case 'sorter':
      await finishEdits()
      useEditor.setState({ sorter: name === 'sorter', deckMap: false, context: null, element: null, hover: null })
      return
    case 'map':
      await finishEdits()
      useEditor.setState({ deckMap: !state.deckMap, sorter: false, context: null, element: null, hover: null })
      return
    case 'allSteps': useEditor.setState({ allSteps: !state.allSteps }); return
    case 'reload':
      await finishEdits()
      useEditor.setState({ previewVersion: state.previewVersion + 1, element: null, hover: null })
      return
    case 'presentLoop':
      await finishEdits()
      if (deck.manifest.loopSeconds === undefined) useEditor.setState({ popup: 'loop' })
      else await api.present(deck.id, { route: state.route, loopSeconds: deck.manifest.loopSeconds })
      return
    case 'presentScroll':
      await finishEdits()
      await api.present(deck.id, { route: state.route, scroll: true, fromSlideId: active ?? undefined })
      return
    case 'presentStart': case 'presentCurrent': case 'rehearse':
      await finishEdits()
      await api.present(deck.id, { route: state.route, fromSlideId: name === 'presentStart' ? undefined : active ?? undefined, rehearse: name === 'rehearse' })
      return
    case 'newSlide': return popup(registry().filter(c => c.menu === 'Slide from Template'))
    case 'editDuplicate': case 'editDelete':
      if (state.element) await elementAction(name === 'editDuplicate' ? 'Duplicate' : 'Delete')
      else await command(name === 'editDuplicate' ? 'duplicate' : 'delete')
      return
    case 'duplicate': selectCreated(await api.apply(ids.map(id => ({ type: 'duplicateSlide', id })), 'Duplicate slides')); return
    case 'delete':
      if (ids.length && await api.confirmDelete(ids.length === 1 ? 'Delete this slide?' : 'Delete ' + ids.length + ' slides?') &&
        deck.id === useEditor.getState().deck?.id) await api.applyDelete(deck.id, ids.map(id => ({ type: 'deleteSlide', id })), 'Delete slides')
      return
    case 'hide': await api.apply(ids.map(id => ({ type: 'setSlideHidden', id, hidden: !slide?.hidden })), slide?.hidden ? 'Show slides' : 'Hide slides'); return
    case 'copy': case 'cut': case 'paste':
      if (name === 'paste') {
        const doc = activeDoc()
        const path = element?.ref.path
        const root = state.layerTree?.root
        let target
        if (active && doc && (!deck.dialect?.contentRoot || root)) {
          target = path?.length ? { parent: { slide: active, path: path.slice(0, -1) }, index: path.at(-1)! + 1 }
            : root && deck.dialect?.contentRoot ? { parent: root, index: doc.element(root)!.children.length }
            : insertionPoint(active, doc.elements(active))
        }
        const pasted = await api.paste(at, target)
        if (useEditor.getState().deck?.id !== deck.id) return
        if (Array.isArray(pasted)) selectCreated(pasted)
        else if (pasted.elements.length) selectRefs(pasted.elements)
      } else {
        if (element) {
          await api.copy([], selectionItems(element).map(s => s.ref))
          if (name === 'cut') await changeSelection('Cut', 'Cut elements')
        } else {
          await api.copy(ids)
          if (name === 'cut') await api.apply(ids.map(id => ({ type: 'deleteSlide', id })), 'Cut slides')
        }
      }
      return
    case 'moveStart': case 'moveEnd': reorder(ids, name === 'moveStart' ? 0 : deck.slides.length - ids.length); return
    case 'moveUp': case 'moveDown':
      if (ids.length) reorder(ids, name === 'moveUp' ? deck.patch.order.indexOf(ids[0]!) - 1
        : deck.patch.order.indexOf(ids.at(-1)!) + 2 - ids.length)
  }
}

export function keyAction(key: string, mod: boolean, shift: boolean) {
  const state = useEditor.getState()
  const lower = key.toLowerCase()
  let action: Command | undefined
  if (state.importProgress || state.importReport || state.historySheet || state.exportSheet || state.popup) return false
  if (mod) {
    const commands: Record<string, Command> = { k: 'claude', z: shift ? 'redo' : 'undo', y: 'redo', d: 'editDuplicate', c: 'copy', v: 'paste', x: 'cut' }
    action = commands[lower]
  }
  else if (key === 'Delete' || key === 'Backspace') action = 'editDelete'
  else if (key.startsWith('Arrow') && state.element && !state.sorter) {
    sendToAgent({ type: 'nudge', key, shift })
    return true
  } else if (key.startsWith('Arrow') && state.deck && state.active) {
    const order = state.deck.patch.order
    const delta = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1
    const next = order[order.indexOf(state.active) + delta]
    if (next) choose(next, shift)
    return true
  } else if (key === 'Escape') {
    useEditor.setState({ popup: null, context: null, element: null, find: false, deckMap: false })
    return true
  }
  if (!action) return false
  perform(command(action))
  return true
}

export function agentKey(key: string, mod: boolean, shift: boolean) {
  const element = useEditor.getState().element
  if (element && (key === 'Delete' || key === 'Backspace' || (mod && key.toLowerCase() === 'd'))) {
    const duplicate = mod && key.toLowerCase() === 'd'
    perform(elementAction(duplicate ? 'Duplicate' : 'Delete'))
  } else keyAction(key, mod, shift)
}
