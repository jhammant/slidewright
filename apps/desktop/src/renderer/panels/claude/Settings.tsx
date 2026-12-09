import { DataNotice } from './DataNotice'
import { useState } from 'react'
import { models, type ClaudeSettings, type Preferences } from '../../../shared/claude'

export function Settings({ value, close, saved }: { value: ClaudeSettings; close(): void; saved(settings: ClaudeSettings): void }) {
  const [prefs, setPrefs] = useState<Preferences>({ backend: value.backend, model: value.model, cliPath: value.cliPath })
  const [test, setTest] = useState({ detected: value.detected, version: value.version })
  const [key, setKey] = useState('')
  const [remove, setRemove] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function action(fn: () => Promise<void>) {
    setBusy(true); setError('')
    try { await fn() } catch (error) { setError((error as Error).message) } finally { setBusy(false) }
  }
  return <form className="claude-settings" aria-label="Claude settings" onSubmit={e => { e.preventDefault(); void action(async () => {
      const next = await window.slidewright.claudeConfigure(prefs, key || (remove ? null : undefined))
      setKey(''); saved(next); close()
    }) }}>
      <h2>Claude settings</h2>
      <label>Connect using<select value={prefs.backend} onChange={e => setPrefs({ ...prefs, backend: e.target.value as Preferences['backend'] })}>
        <option value="auto">Auto · prefer Claude Code</option><option value="claude-code">Claude Code</option><option value="api-key">API key</option>
      </select></label>
      <small className="claude-billing">{prefs.backend === 'api-key' ? 'Requests are charged to your API key.'
        : 'Through Claude Code, requests use the Claude plan you are signed in with. They count towards its usage and are not charged separately. The chat shows this after every request.'}</small>
      <label>Claude Code executable<input value={prefs.cliPath} placeholder="Detect automatically" onChange={e => setPrefs({ ...prefs, cliPath: e.target.value })} /></label>
      <div className="claude-test"><small>{test.detected} {test.version}</small><button type="button" disabled={busy}
        onClick={() => void action(async () => setTest(await window.slidewright.claudeTest(prefs.cliPath)))}>Test</button></div>
      <label>Anthropic API key<input type="password" autoComplete="off" spellCheck={false} value={key}
        placeholder={value.hasKey && !remove ? 'Key saved' : 'Enter key'} onChange={e => setKey(e.target.value)} /></label>
      {value.hasKey && <button type="button" disabled={remove} onClick={() => { setRemove(true); setKey('') }}>{remove ? 'Key will be removed on save' : 'Remove key'}</button>}
      <label>Model<input value={prefs.model} list="claude-models" required onChange={e => setPrefs({ ...prefs, model: e.target.value })} /></label>
      <datalist id="claude-models">{models.map(m => <option value={m} key={m} />)}</datalist>
      <DataNotice settings />
      {error && <p role="alert">{error}</p>}
      <div className="claude-buttons"><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={busy}>Save settings</button></div>
  </form>
}
