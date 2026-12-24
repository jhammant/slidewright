import { onRoute } from '@slidewright/core'
import { ImportProgress, ImportReport } from './features/decks/ImportReport'
import { HistorySheet } from './features/history/HistorySheet'
import { ReviewFindings } from './features/review/Insights'
import { Options } from './panels/claude/Options'
import { AskBar } from './features/ask/AskBar'
import { Describe } from './features/create/Describe'
import { ExportSheet } from './features/export/ExportSheet'
import { Welcome } from './features/decks/Welcome'
import { finishEdits } from './drafts'
import { receiveEvent, resetChat, useChat } from './panels/claude/chat'
import { useEffect } from 'react'
import { ChevronLeft, ChevronRight, ListChecks } from 'lucide-react'
import { Find } from './components/Find'
import { overlays, registry } from './registry'
import { useShellInfo } from './settings'
import { choose, currentSlide, nextStep, previousStep, receive, showWholeSlide, useEditor } from './store'
import { command, keyAction, perform } from './commands'
import { Toolbar } from './components/Toolbar'
import { SlideSource, stylesDraftKey } from './features/arrange/SlideSource'
import { Stage } from './components/Stage'
import { Navigator } from './components/Navigator'
import { Notes } from './components/Notes'
import { Popups } from './components/Popups'
import { panels } from './panels/registry'
import { loadVoice, receiveVoice } from './features/voice/store'

function Inspector() {
  const tab = useEditor(s => s.tab)
  const Panel = panels.find(panel => panel.id === tab)!.component
  return <aside className="inspector" aria-label="Inspector">
    <div role="tabpanel" id="panel" aria-label={tab}><Panel /></div>
  </aside>
}

export function App() {
  const [shell] = useShellInfo()
  const { deck, route, active, sorter, notice, importReport, importProgress, exportSheet, historySheet, inspector, find, step, allSteps, tab, editing, fieldDirty } = useEditor()
  const { bar, options, showFindings, busy: working } = useChat()
  const slide = deck && currentSlide(deck, active)
  const cut = deck?.manifest.routes?.find(r => r.id === route)
  const included = deck?.slides.filter(slide => onRoute(slide, route)) ?? []
  const seconds = included.reduce((total, slide) => total + (slide.durationSeconds ?? 0), 0)
  const styleKey = deck?.stylesheet && stylesDraftKey(deck.folder ?? deck.id, deck.stylesheet.path)
  const cssSource = deck?.stylesheet?.source
  useEffect(() => {
    if (styleKey) {
      const raw = localStorage.getItem(styleKey)
      let dirty = false
      try { dirty = !!raw && JSON.parse(raw).text !== cssSource } catch { /* Ignore an unreadable draft. */ }
      void window.slidewright.editing?.('styles', dirty)
    }
  }, [styleKey, cssSource])
  useEffect(() => {
    const api = window.slidewright
    let dirtyField: Element | null = null
    function fieldInput(e: Event) {
      const el = e.target
      if (el instanceof Element && el !== dirtyField && el.closest('.document-title,.notes,.fields,.inspector-content') && el.matches('textarea,input:not([type]),input[type=text],input[type=number],input[type=range],[contenteditable]')) {
        dirtyField = el
        useEditor.setState({ fieldDirty: true })
        void api.editing?.('field', true)
      }
    }
    function fieldBlur(e: FocusEvent) {
      useEditor.setState({ textFocus: e.relatedTarget instanceof HTMLElement && e.relatedTarget.matches('input,textarea,[contenteditable]') })
      if (e.target !== dirtyField) return
      dirtyField = null
      useEditor.setState({ fieldDirty: false })
      void api.editing?.('field', false)
    }
    document.addEventListener('input', fieldInput)
    document.addEventListener('focusout', fieldBlur)
    const textFocus = (e: FocusEvent) => {
      useEditor.setState({ textFocus: e.target instanceof HTMLElement && e.target.matches('input,textarea,[contenteditable]') })
    }
    document.addEventListener('focusin', textFocus)
    let menuKey = ''
    function syncMenu() {
      if (!api.menuState) return
      const items = registry()
      const key = JSON.stringify(items)
      if (key !== menuKey) { menuKey = key; perform(api.menuState(items)) }
    }
    syncMenu()
    const off = [
      useChat.subscribe(syncMenu),
      () => document.removeEventListener('focusin', textFocus),
      () => document.removeEventListener('input', fieldInput), () => document.removeEventListener('focusout', fieldBlur),
      api.on('finishEdits', token => {
        perform(finishEdits().then(() => api.editsFinished(token), error => api.editsFinished(token, String(error))))
      }),
      api.on('claudeEvent', ({ deckId, event }) => receiveEvent(deckId, event)),
      api.on('voiceEvent', receiveVoice),
      api.on('state', next => { resetChat(next.deck?.id ?? ''); useEditor.setState(prev => receive(prev, next)) }),
      api.on('slideClipboard', canPaste => useEditor.setState({ canPaste })),
      api.on('recentsChanged', recent => useEditor.setState({ recent })),
      api.on('imported', result => useEditor.setState({ importReport: result })),
      api.on('importProgress', importProgress => useEditor.setState({ importProgress })),
      api.on('notice', notice => useEditor.setState({ notice })),
      api.on('command', name => perform(command(name)))
    ]
    let received = false
    const unsub = useEditor.subscribe((state, prev) => {
      if (state.deck !== prev.deck) received = true
      if (state.hover === prev.hover || state.deck !== prev.deck) syncMenu()
      if (state.selected.join(' ') !== prev.selected.join(' ') ||
          JSON.stringify(state.element?.ref) !== JSON.stringify(prev.element?.ref)) useChat.setState({ scope: null, pinned: undefined })
    })
    perform(api.state().then(next => { if (!received) { resetChat(next.deck?.id ?? ''); useEditor.setState(prev => receive(prev, next)) } }))
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || !useEditor.getState().deck) return
      const target = e.target
      if (!(target instanceof HTMLElement) || target.closest('dialog[open]')) return
      const mod = e.metaKey || e.ctrlKey
      if (target.matches('input,textarea,select,[contenteditable]') && !(mod && ['z','y','k'].includes(e.key.toLowerCase()))) return
      if (e.altKey && ['ArrowUp','ArrowDown'].includes(e.key)) {
        e.preventDefault(); perform(command(e.key === 'ArrowUp' ? 'moveUp' : 'moveDown')); return
      }
      if (keyAction(e.key, mod, e.shiftKey)) e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => { off.forEach(fn => fn()); unsub(); window.removeEventListener('keydown', key) }
  }, [])
  useEffect(() => loadVoice(deck?.id ?? ''), [deck?.id])
  const ref = useEditor(s => s.element?.ref)
  const activeHtml = useEditor(s => s.html[s.active ?? ''])
  useEffect(() => {
    if (deck && window.slidewright.claudeContext) perform(window.slidewright.claudeContext(deck.id, active, ref ?? null))
  }, [deck?.id, deck?.manifest.title, active, ref, activeHtml])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => useEditor.setState({ notice: '' }), 3600)
    return () => clearTimeout(timer)
  }, [notice])
  return <>{deck ? <main className="editor" key={deck.id}>
    <Toolbar />
    {find && <Find />}
    <div className={'workspace' + (sorter ? ' grid-view' : inspector ? '' : ' inspector-hidden')}><Navigator />
      {!sorter && <><div className="center">{deck.slides.length ? <Stage /> : <div className="empty-stage">Choose Add Slide to start this deck.</div>}<SlideSource />{slide && <Notes key={slide.id} slide={slide} />}</div>{inspector && <Inspector />}</>}
    </div>
    <footer>{slide ? 'Slide ' + (slide.index + 1) + ' of ' + deck.slides.length : 'No slides'}
      {cut && <span>{cut.title} · {included.length} slides{seconds > 0 && ' · ' + Math.round(seconds / 6) / 10 + ' min timed'}
        {cut.targetMinutes && ' · ' + cut.targetMinutes + ' min target'}</span>}
      {!sorter && slide && slide.stepCount > 0 && <div className="cluster steps">
        <button aria-label="Previous step" disabled={!allSteps && !step} onClick={() => useEditor.setState(previousStep)}><ChevronLeft size={13} /></button>
        <span title={allSteps ? 'The whole slide, as it looks after its last click. Step back to preview its builds.' : undefined}>
          {allSteps ? 'All ' + slide.stepCount + (slide.stepCount === 1 ? ' step' : ' steps') : 'Step ' + step + ' of ' + slide.stepCount}</span>
        <button aria-label="Next step" disabled={allSteps} onClick={() => useEditor.setState(nextStep)}><ChevronRight size={13} /></button>
        {!allSteps && <button onClick={() => useEditor.setState(showWholeSlide)}>Show all</button>}
      </div>}
      <span className="saved-status" role="status" title="Slidewright saves every change to the deck's files as you make it. Save (⌘S) keeps a version you can go back to.">{editing || fieldDirty ? 'Editing…' : 'Saved'}</span>
      <button className="issues-status" aria-label="Lint issues" title="Lint issues" onClick={() => perform(command('issues'))}><ListChecks size={14} /> {deck.issues.length}</button>
      {sorter && slide && <button onClick={() => { choose(slide.id); useEditor.setState({ sorter: false }) }}>Edit slide</button>}</footer>
    <Popups />
    {historySheet && <HistorySheet deck={deck} mode={historySheet} />}
    {importReport && <ImportReport {...importReport} />}
    {exportSheet && <ExportSheet id={deck.id} initial={exportSheet} />}
  </main> : <Welcome version={shell?.version} update={shell?.update?.version} />}
  {importProgress && <ImportProgress message={importProgress} />}
  {bar && deck && <AskBar />}
  {deck && overlays.map((Overlay, i) => <Overlay key={i} />)}
  {options && deck && <Options />}
  {showFindings && deck && <ReviewFindings />}
  <Describe />
  {deck && working && (tab !== 'claude' || !inspector || sorter || bar) && <button className="claude-stop" onClick={() => perform(window.slidewright.claudeStop(deck.id))}>Stop Claude</button>}
  <div role="status" className={notice ? 'toast' : 'sr-only'}>{notice}</div></>
}
