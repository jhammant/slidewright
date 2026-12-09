import { useEffect, useState } from 'react'
import type { PresentationPreferences } from '../../../shared/presentation'
import type { Contributions } from '../../registry'
import { useNotesSize } from './preferences'

function PresentingSettings() {
  const [prefs, setPrefs] = useState<PresentationPreferences>()
  const [error, setError] = useState('')
  const [size, setSize] = useNotesSize()
  const api = window.slidewright
  useEffect(() => {
    const off = api.on('presentingChanged', setPrefs)
    void api.presentingPreferences().then(setPrefs, e => setError(String(e)))
    return off
  }, [])
  return <><h2>Presenting</h2>
    <label>Hidden from screen sharing<input type="checkbox" checked={prefs?.protected ?? false} disabled={!prefs?.supported}
      onChange={e => { setError(''); void api.presentingPreferences(e.target.checked).then(setPrefs, e => setError(String(e))) }} /></label>
    <p>{prefs && !prefs.supported ? 'Window capture protection is unavailable on this system.' :
      'Ask the system to exclude the Presenter window from capture.'}</p>
    <label>Speaker notes size <select value={size} onChange={e => setSize(Number(e.target.value))}>
      {Array.from({ length: 15 }, (_, i) => 16 + 2 * i).map(n => <option key={n} value={n}>{n} px</option>)}
    </select></label>
    {error && <p role="alert">{error}</p>}
  </>
}
export default { settings: { Presenting: PresentingSettings } } satisfies Contributions
