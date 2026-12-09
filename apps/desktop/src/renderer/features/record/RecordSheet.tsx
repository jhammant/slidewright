import { useCallback, useEffect, useRef, useState } from 'react'
import { hasCameraElement } from '../../../shared/camera'
import { recordingHeights, recordingSize, type RecordingSettings } from '../../../shared/recording'
import { useEditor } from '../../store'
import { MicrophoneSelect } from '../voice/VoiceMicrophone'
import { saveMicrophone, savedMicrophone } from '../voice/store'
import { useRecordSheet } from './store'

/** Microphones by name from the browser, for computers where voice review cannot list them. */
function BrowserMicrophones({ value, choose }: { value: string; choose(name: string): void }) {
  const [names, setNames] = useState<string[]>([])
  const refresh = useCallback(() => {
    void navigator.mediaDevices?.enumerateDevices().then(list => {
      setNames([...new Set(list.filter(d => d.kind === 'audioinput' && d.label && d.deviceId !== 'default').map(d => d.label))])
    }, () => {})
  }, [])
  useEffect(refresh, [refresh])
  return <label>Microphone<select aria-label="Microphone" value={names.includes(value) ? value : ''} onFocus={refresh} onMouseDown={refresh}
    onChange={e => choose(e.target.value)}>
    <option value="">System default</option>
    {names.map(name => <option key={name} value={name}>{name}</option>)}
  </select></label>
}

/** Present > Record Talk…: microphone and size, then the talk plays as usual while the Slides window records. */
export function RecordSheet() {
  const open = useRecordSheet(s => s.open)
  const dialog = useRef<HTMLDialogElement>(null)
  const [height, setHeight] = useState<RecordingSettings['height']>(1080)
  const [voiceList, setVoiceList] = useState<boolean>()
  const [browserMicrophone, setBrowserMicrophone] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const size = useEditor(s => s.deck?.manifest.size) ?? { width: 1920, height: 1080 }
  const camera = useEditor(s => Object.values(s.html).some(hasCameraElement))
  useEffect(() => {
    if (!open) return
    const sheet = dialog.current!
    if (sheet.showModal) sheet.showModal(); else sheet.open = true
    setError('')
    // Voice review's list and saved choice when this computer has it; the browser's list otherwise.
    void window.slidewright.voiceMicrophones().then(result => setVoiceList('devices' in result && result.devices.length > 0), () => setVoiceList(false))
    return () => sheet.close?.()
  }, [open])
  if (!open) return null
  const close = () => useRecordSheet.setState({ open: false })
  async function start() {
    const { deck, route } = useEditor.getState()
    if (!deck || busy) return
    setBusy(true)
    try {
      const microphone = voiceList ? savedMicrophone()?.name : browserMicrophone
      await window.slidewright.present(deck.id, { route, record: { height, ...(microphone && { microphone }) } })
      close()
    } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(e)) }
    finally { setBusy(false) }
  }
  return <dialog className="export-sheet record-sheet" ref={dialog} aria-labelledby="record-title" onCancel={close}
    onKeyDown={e => e.stopPropagation()}>
    <form onSubmit={e => { e.preventDefault(); void start() }}>
      <h1 id="record-title">Record Talk</h1>
      <p>The talk plays as usual in the Slides and Presenter windows. The slide area of the Slides window is recorded with your
        voice and saved as an MP4 video when you stop.</p>
      <fieldset>
        {voiceList ? <MicrophoneSelect label="Microphone" onChoose={saveMicrophone} /> :
          voiceList === false && <BrowserMicrophones value={browserMicrophone} choose={setBrowserMicrophone} />}
        {camera && <p className="record-note">This deck has a camera element. Your camera appears in it, and in the recording.</p>}
      </fieldset>
      <fieldset role="radiogroup" aria-label="Size"><legend>Size</legend>
        {recordingHeights.map(h => {
          const { width } = recordingSize(size, h)
          return <label key={h} className="check"><input type="radio" name="record-size" checked={height === h} onChange={() => setHeight(h)} />
            {h}p ({width} × {h})</label>
        })}
      </fieldset>
      <p className="record-note">Not recorded: pages embedded from other sites, sound played by the deck, the pointer and ink.</p>
      {error && <p role="alert">{error}</p>}
      <div className="panel-actions"><button type="button" onClick={close}>Cancel</button>
        <button className="primary" disabled={busy}>Start Recording</button></div>
    </form>
  </dialog>
}
