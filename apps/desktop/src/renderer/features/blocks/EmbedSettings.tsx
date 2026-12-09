import { useEffect, useState } from 'react'
import type { EmbedDecision } from '../../../shared/blocks'

/** Settings → Web Pages: which decks may show pages from which sites. Revoking asks again next time. */
export function EmbedSettings() {
  const [decisions, setDecisions] = useState<EmbedDecision[]>()
  const [error, setError] = useState('')
  const api = window.slidewright
  useEffect(() => { void api.embedPermissions().then(setDecisions, e => setError(String(e))) }, [api])
  const revoke = (d: EmbedDecision) => void api.embedPermissions({ folder: d.folder, origin: d.origin }).then(setDecisions, e => setError(String(e)))
  return <><h2>Web Pages</h2>
    <p>Decks ask once before showing a page from a site. Revoke an answer to be asked again.</p>
    {decisions && !decisions.length && <p>No deck has asked to show web pages yet.</p>}
    {!!decisions?.length && <ul className="embed-decisions" aria-label="Web page permissions">{decisions.map(d =>
      <li key={d.folder + ' ' + d.origin}><span><strong>{new URL(d.origin).host}</strong> · {d.allowed ? 'Allowed' : 'Not allowed'}
        <small>{d.folder}</small></span>
        <button onClick={() => revoke(d)} aria-label={'Revoke ' + new URL(d.origin).host + ' for ' + d.folder}>Revoke</button></li>)}</ul>}
    {error && <p role="alert">{error}</p>}
  </>
}
