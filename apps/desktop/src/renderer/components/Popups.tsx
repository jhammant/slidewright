import { useEffect, useRef } from 'react'
import { choose, useEditor } from '../store'
import { popup as nativePopup, perform } from '../commands'
import { registry } from '../registry'
import { suggestions } from '../features/ask/actions'

export function Popups() {
  const { deck, popup, context } = useEditor()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!context) return
    const state = useEditor.getState()
    useEditor.setState({ context: null })
    const catalog = registry()
    const element = context.stage && state.element
    const ids = element ? ['editDuplicate','editDelete','forward','backward','resetSize'] :
      ['newSlide','duplicate','delete','hide','previewSteps','moveUp','moveDown','copy','paste']
    const items = ids.flatMap(id => catalog.filter(c => c.id === id))
    if (element) {
      if (element.editable) items.unshift({ id: 'editText', label: 'Edit text', enabled: true })
      const editable = !deck?.dialect || deck.dialect.editableSteps.includes(element.ref.slide)
      items.push({ id: 'appear', label: 'Appear on a new step', enabled: editable }, { id: 'removeStep', label: editable ? 'Remove from steps' : 'Scripted steps are read-only', enabled: editable })
    }
    if (context.stage) items.push({ id: 'claude', label: 'Ask Claude about this…', enabled: !!catalog.find(c => c.id === 'claude')?.enabled },
      ...catalog.filter(c => element && suggestions({ kind: 'element', ref: element.ref }, element.image).some(a => c.id === 'ask/' + a)))
    perform(nativePopup(items, context))
  }, [context])
  useEffect(() => { if (popup) dialog.current?.showModal() }, [popup])
  if (!deck || !popup) return null
  const close = () => useEditor.setState({ popup: null })
  if (popup === 'loop') return <dialog ref={dialog} className="export-sheet" aria-label="Play on a Loop" onCancel={close}>
    <form onSubmit={event => {
      event.preventDefault()
      const seconds = Number(new FormData(event.currentTarget).get('seconds'))
      if (!Number.isFinite(seconds) || seconds <= 0) return
      close()
      perform(window.slidewright.present(deck.id, { route: useEditor.getState().route, loopSeconds: seconds }))
    }}>
      <h1>Play on a Loop</h1>
      <p>The deck plays by itself and starts again after the last slide. Press any key to pause.</p>
      <label>Seconds on each slide or step<input autoFocus required type="number" name="seconds" min="0" step="any" defaultValue="5"
        onInput={e => e.currentTarget.setCustomValidity(e.currentTarget.valueAsNumber <= 0 ? 'Enter a positive interval.' : '')} /></label>
      <div className="export-actions"><button type="button" onClick={close}>Cancel</button><button type="submit">Play on a Loop</button></div>
    </form>
  </dialog>
  return <dialog ref={dialog} className="issues-sheet" aria-label="Lint issues" onCancel={close}>
    <h2>Lint issues</h2>
    {!deck.issues.length && <p>No issues found.</p>}
    {deck.issues.map((issue, i) => <button key={i} onClick={() => { if (issue.slide) choose(issue.slide); close() }}>
      {issue.message}<small>{issue.file}{issue.line ? ' · Line ' + issue.line : ''}</small>
    </button>)}
    <button onClick={close}>Close</button>
  </dialog>
}
