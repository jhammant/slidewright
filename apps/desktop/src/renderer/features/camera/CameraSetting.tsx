import { useCallback, useEffect, useState } from 'react'
import { saveCamera, savedCamera } from './store'

/**
 * Settings > General. Cameras by name, the system default first. The list is read again when the select
 * opens, so a camera plugged in since appears. A saved camera that is not connected falls back to the default.
 */
export function CameraSetting() {
  const [names, setNames] = useState<string[]>([])
  const [saved, setSaved] = useState(savedCamera)
  const refresh = useCallback(() => {
    void navigator.mediaDevices?.enumerateDevices().then(list => {
      setNames([...new Set(list.filter(d => d.kind === 'videoinput' && d.label && d.deviceId !== 'default').map(d => d.label))])
    }, () => {})
  }, [])
  useEffect(refresh, [refresh])
  const connected = !saved || names.includes(saved)
  return <>
    <label>Camera<select aria-label="Camera" value={connected ? saved : ''} onFocus={refresh} onMouseDown={refresh}
      onChange={e => { setSaved(e.target.value); saveCamera(e.target.value) }}>
      <option value="">System default</option>
      {names.map(name => <option key={name} value={name}>{name}</option>)}
    </select></label>
    {!connected && <p className="voice-hint">{saved} is not connected, using the system default.</p>}
  </>
}
