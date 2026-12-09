import { useEffect, useRef } from 'react'
import { useEditor } from '../../store'
import { ask } from '../../panels/claude/chat'

function useModal() {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return ref
}

export function ImportProgress({ message }: { message: string }) {
  const ref = useModal()
  const cancel = () => { void window.slidewright.cancelImport() }
  return <dialog ref={ref} className="export-sheet" aria-label="Import PDF" onCancel={event => { event.preventDefault(); cancel() }}>
    <h1>Import PDF</h1>
    <p role="status">{message}</p>
    <div className="export-actions"><button onClick={cancel}>Cancel</button></div>
  </dialog>
}

export function ImportReport({ issues, pdf }: { issues: string[]; pdf: boolean }) {
  const ref = useModal()
  const close = () => useEditor.setState({ importReport: null })
  return <dialog ref={ref} className="export-sheet" aria-labelledby="import-heading" onCancel={close}>
    <h1 id="import-heading">Import report</h1>
    {pdf && <p>Each page is a picture. Pages with text can be searched and rebuilt as editable slides.</p>}
    <ul>{issues.map(line => <li key={line}>{line}</li>)}</ul>
    <div className="export-actions"><button onClick={close}>Close</button>
      {pdf ? <button onClick={() => { close(); void ask('Rebuild all with Claude', { kind: 'deck' }, 'rebuild-pdf') }}>Rebuild all with Claude</button> :
      <button onClick={() => { close(); void ask('Tidy this imported deck', { kind: 'deck' }, 'tidy-import') }}>Tidy with Claude</button>}
    </div>
  </dialog>
}
