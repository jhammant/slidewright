import { useCallback, useEffect, useState } from 'react'
import type { DesktopAPI } from '../../../shared/ipc'
import { saveMicrophone, savedMicrophone, type Microphone } from './store'

type Devices = Extract<Awaited<ReturnType<DesktopAPI['voiceMicrophones']>>, { devices: unknown }>

/**
 * "System default (name)" first, then every microphone by name. The list is read again each time the
 * select is opened, so a microphone plugged in since appears. A saved microphone that is not connected
 * shows the one in use instead, and a line says so. `inUse` is the name the speech helper reported.
 */
export function MicrophoneSelect({ label, inUse, onChoose }: { label: string; inUse?: string; onChoose(choice: Microphone | null): void }) {
  const [list, setList] = useState<Devices>()
  const [saved, setSaved] = useState(savedMicrophone)
  const refresh = useCallback(() => {
    void window.slidewright.voiceMicrophones().then(result => { if ('devices' in result) setList(result) }, () => {})
  }, [])
  useEffect(refresh, [refresh])
  if (!list?.devices.length) return null
  const fallback = list.devices.find(d => d.id === list.default)?.name
  const connected = !!saved && list.devices.some(d => d.id === saved.id)
  return <>
    <label>{label}<select aria-label={label} value={connected ? saved.id : ''} onFocus={refresh} onMouseDown={refresh} onChange={e => {
      const device = list.devices.find(d => d.id === e.target.value)
      const choice = device ? { id: device.id, name: device.name } : null
      setSaved(choice ?? undefined)
      onChoose(choice)
    }}>
      <option value="">{fallback ? 'System default (' + fallback + ')' : 'System default'}</option>
      {list.devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
    </select></label>
    {saved && !connected && <p className="voice-hint">{saved.name} is not connected, using {inUse ?? fallback ?? 'the system default'}.</p>}
  </>
}

/** Settings > General. Hidden where this Mac cannot transcribe speech. */
export function VoiceMicrophone() {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let active = true
    const api = window.slidewright
    void api.voiceAvailability?.().then(result => { if (active) setAvailable(result.available) }, () => {})
    return () => { active = false }
  }, [])
  return available ? <MicrophoneSelect label="Voice review microphone" onChoose={saveMicrophone} /> : null
}
