import { useEffect, useRef, useState } from 'react'
import type { RouteEdit } from '../../shared/ipc'
import { useEditor } from '../store'
import { perform } from '../commands'

export function Membership({ ids }: { ids: string[] }) {
  const { deck, route } = useEditor()
  if (!deck || !route || !ids.length) return null
  const omitted = ids.filter(id => deck.slides.find(s => s.id === id)?.excludedRoutes?.includes(route)).length
  return <label className="check"><input type="checkbox" checked={omitted === ids.length}
    ref={el => { if (el) el.indeterminate = omitted > 0 && omitted < ids.length }}
    onChange={e => perform(window.slidewright.editRoute(deck.id, { type: 'exclude', id: route, slides: ids, exclude: e.target.checked }))} />
    Leave out of this route</label>
}

function ManageRoutes({ close }: { close(): void }) {
  const { deck, route } = useEditor()
  const routes = deck!.manifest.routes ?? []
  const [id, select] = useState(route)
  const current = routes.find(r => r.id === id)
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  useEffect(() => { dialog.current?.showModal() }, [])
  async function submit(edit: RouteEdit) {
    try {
      const next = await window.slidewright.editRoute(deck!.id, edit)
      select(next)
      useEditor.setState({ route: next })
      setError('')
    } catch (e) { setError(String(e)) }
  }
  return <dialog ref={dialog} aria-label="Manage routes" onCancel={close} className="export-sheet">
    <h2>Manage routes</h2>
    <label>Route to edit<select value={current?.id ?? ''} onChange={e => select(e.target.value)}>
      <option value="">New route</option>{routes.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
    <form key={current?.id ?? ''} onSubmit={e => {
      e.preventDefault()
      const fields = new FormData(e.currentTarget)
      void submit({ type: 'save', id: current?.id, title: String(fields.get('title')), targetMinutes: Number(fields.get('minutes')) || undefined })
    }}>
      <label>Route title<input name="title" required defaultValue={current?.title} /></label>
      <label>Target minutes<input name="minutes" type="number" step="any" min="0.01" defaultValue={current?.targetMinutes} /></label>
      <button>{current ? 'Save changes' : 'Add route'}</button>
    </form>
    {current && <div><button onClick={() => void submit({ type: 'duplicate', id })}>Duplicate route</button>
      <button onClick={() => void submit({ type: 'delete', id })}>Delete route</button></div>}
    {error && <p role="alert">{error}</p>}
    <button onClick={close}>Done</button>
  </dialog>
}

export function RouteControls() {
  const { deck, route, selected, manageRoutes } = useEditor()
  return <div className="route-controls">
    <select aria-label="Slide route" value={route} onChange={e => useEditor.setState({ route: e.target.value })}>
      <option value="">All slides</option>{deck?.manifest.routes?.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}</select>
    <button onClick={() => useEditor.setState({ manageRoutes: true })}>Manage routes…</button>
    <Membership ids={selected} />
    {manageRoutes && <ManageRoutes close={() => useEditor.setState({ manageRoutes: false })} />}
  </div>
}
