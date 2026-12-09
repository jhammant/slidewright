import { embedOrigin } from '@slidewright/core'
import { useEffect, useRef, useState } from 'react'
import { selectRef } from '../../elements'
import { useEditor } from '../../store'
import { useBlockSheets } from './state'

/** Insert > Web Page…: an address, checked as it is typed. The app asks once before the page first loads. */
export function EmbedSheet() {
  const open = useBlockSheets(s => s.embed)
  const dialog = useRef<HTMLDialogElement>(null)
  const [url, setUrl] = useState('https://')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    const sheet = dialog.current!
    if (sheet.showModal) sheet.showModal(); else sheet.open = true
    setUrl('https://'); setError('')
    return () => sheet.close?.()
  }, [open])
  if (!open) return null
  const checked = embedOrigin(url)
  const problem = url.trim() === 'https://' ? '' : 'problem' in checked ? checked.problem : ''
  const close = () => useBlockSheets.setState({ embed: false })
  async function insert() {
    const { deck, active } = useEditor.getState()
    if (!deck || !active || 'problem' in checked || busy) return
    setBusy(true)
    try {
      const ref = await window.slidewright.insertEmbed(deck.id, active, url)
      close()
      if (useEditor.getState().active === active) selectRef(ref)
    } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(e)) }
    finally { setBusy(false) }
  }
  return <dialog className="export-sheet" ref={dialog} aria-labelledby="embed-title" onCancel={close}
    onKeyDown={e => e.stopPropagation()}>
    <form onSubmit={e => { e.preventDefault(); void insert() }}>
      <h1 id="embed-title">Insert Web Page</h1>
      <fieldset><label>Address<input type="url" aria-label="Web page address" value={url} autoFocus
        aria-invalid={!!problem} onChange={e => { setUrl(e.target.value); setError('') }} /></label>
        <small>The page plays live while you present. It needs https:// (http:// only for localhost). PDF and images show a labelled placeholder.</small></fieldset>
      {(problem || error) && <p role="alert">{error || problem}</p>}
      <div className="panel-actions"><button type="button" onClick={close}>Cancel</button>
        <button className="primary" disabled={busy || 'problem' in checked}>Insert</button></div>
    </form>
  </dialog>
}
