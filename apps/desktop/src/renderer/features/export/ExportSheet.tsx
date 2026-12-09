import { useEffect, useRef, useState } from 'react'
import type { ExportFormat, ExportOptions, ExportResult } from '../../../shared/export'
import { routesAvailable } from '../../../shared/routes'
import { useEditor } from '../../store'

export function ExportSheet({ id, initial }: { id: string; initial: ExportOptions }) {
  const routes = useEditor(s => routesAvailable(s.deck) ? s.deck.manifest.routes : undefined)
  const html = useEditor(s => s.deck?.dialect?.exportHtml !== false)
  const api = window.slidewright
  const dialog = useRef<HTMLDialogElement>(null)
  const [options, setOptions] = useState(initial)
  const [destination, setDestination] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [result, setResult] = useState<ExportResult | null>(null)
  const [error, setError] = useState('')
  const close = () => useEditor.setState({ exportSheet: null })

  useEffect(() => {
    const sheet = dialog.current!
    sheet.showModal()
    const off = api.on('exportProgress', event => { if (event.id === id) setProgress(event.message) })
    return () => { off(); sheet.close() }
  }, [id, api])

  function update(patch: Partial<ExportOptions>) {
    if (patch.format && options.format !== patch.format) setDestination('')
    setOptions({ ...options, ...patch })
    setResult(null)
    setError('')
    setProgress('')
  }
  async function choose() {
    setBusy(true)
    try {
      const path = await api.chooseExportDestination(id, options.format)
      if (path) { setDestination(path); setResult(null); setError(''); setProgress('') }
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  async function run() {
    setBusy(true)
    setError('')
    setProgress('Checking deck…')
    try {
      const accepted = result?.status === 'review' && !result.errors.length ? result.warnings : []
      setResult(await api.runExport(id, options, accepted))
    } catch (e) { setResult(null); setError(e instanceof Error ? e.message : String(e)) }
    finally { setProgress(''); setBusy(false) }
  }

  function check(key: 'includeHidden' | 'builds' | 'notesPages' | 'stripNotes' | 'present' | 'speakerNotes', label: string) {
    return <label className="check"><input type="checkbox" checked={options[key]}
      onChange={e => update({ [key]: e.target.checked })} />{label}</label>
  }
  const review = result?.status === 'review' ? result : null
  return <dialog className="export-sheet" ref={dialog} aria-labelledby="export-title"
    onCancel={e => { e.preventDefault(); if (!busy) close() }} onKeyDown={e => e.stopPropagation()}>
    <h1 id="export-title">Export deck</h1>
    <fieldset disabled={busy}>
      <label>Format<select aria-label="Format" value={options.format} onChange={e => update({ format: e.target.value as ExportFormat })}>
        <option value="pptx">PowerPoint (pictures)</option><option value="pdf">PDF</option><option value="html" disabled={!html}>Single-file HTML</option><option value="png">PNG images</option>
      </select></label>
      {!!routes?.length && <label>Route<select aria-label="Route" value={options.route ?? ''} onChange={e => update({ route: e.target.value || undefined })}>
        <option value="">All slides</option>{routes.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}</select></label>}
      {!html && <small>This dialect cannot package a single-file HTML export.</small>}
      {options.format === 'pdf' && <>
        {!options.route && check('includeHidden', 'Include hidden slides')}
        {check('builds', 'One page per step, including the opening state')}
        {check('notesPages', 'Add a notes page after each slide')}
        <label>Page range<input value={options.pageRange} placeholder="All pages" aria-describedby="page-range-help"
          onChange={e => update({ pageRange: e.target.value })} /></label>
        <small id="page-range-help">Count builds and notes pages in the range, for example 1-3, 5.</small>
      </>}
      {options.format === 'pptx' && <>
        <p>Each slide is a picture, so its text cannot be edited in PowerPoint.</p>
        {check('builds', 'Add a slide per build, including the opening state')}
        {check('speakerNotes', 'Include speaker notes')}
      </>}
      {options.format === 'html' && <>{check('stripNotes', 'Remove speaker notes')}{check('present', 'Start in present mode')}</>}
      {options.format === 'png' && <label>Image scale<select value={options.scale}
        onChange={e => update({ scale: e.target.value === '2' ? 2 : 1 })}>
        <option value="1">1× design size</option><option value="2">2× design size</option>
      </select></label>}
      <div className="export-destination"><button onClick={() => void choose()}>
        {options.format === 'png' ? 'Choose folder…' : 'Choose file…'}</button>
        {destination && <span>{destination}</span>}
      </div>
    </fieldset>
    {progress && <p role="status">{progress}</p>}
    {error && <p role="alert">{error}</p>}
    {review && <section aria-live="polite">
      <h2>{review.errors.length ? 'Fix these issues before exporting' : 'Review before exporting'}</h2>
      <ul>{[...review.errors, ...review.warnings].map((message, i) => <li key={i}>{message}</li>)}</ul>
    </section>}
    {result?.status === 'done' && <p role="status">Exported to {result.destination} {result.message}</p>}
    <div className="export-actions"><button disabled={busy} onClick={close}>Close</button>
      {result?.status === 'done'
        ? <button className="primary" onClick={() => void api.revealExport(id).catch(e => setError(String(e)))}>Reveal in Finder</button>
        : <button className="primary" disabled={!destination || busy || (options.format === 'html' && !html)} onClick={() => void run()}>
          {review?.errors.length ? 'Check again' : review?.warnings.length ? 'Continue export' : 'Export'}</button>}
    </div>
  </dialog>
}
