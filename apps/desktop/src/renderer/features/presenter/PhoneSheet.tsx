import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import type { LinkAction, LinkStatus } from '../../../shared/presentation'

function Code({ address, label }: { address: string; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
    void QRCode.toCanvas(canvas.current!, address, { width: 192, margin: 4 }).catch(() => setFailed(true))
  }, [address])
  return <div className="pr-code">{failed ? <p>Enter the address on your phone.</p> :
    <canvas ref={canvas} role="img" aria-label={label + ' QR code'} />}
    <code aria-label={label + ' address'}>{address}</code></div>
}

export function PhoneSheet({ status, close }: { status: LinkStatus; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [address, setAddress] = useState(status.address ?? status.addresses[0]?.address)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const sheet = dialog.current!
    sheet.showModal()
    return () => sheet.close()
  }, [])
  async function act(action: LinkAction) {
    setBusy(true)
    setError('')
    try { await window.presenter.command(action) }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  return <dialog ref={dialog} className="export-sheet pr-phone" aria-label="Phone Remote" onCancel={close}>
    <h1>Phone Remote</h1>
    <p>Anyone on the same network with the remote code can control the slides and read your speaker notes.</p>
    {status.addresses.length > 1 && <label>Network address<select disabled={busy} value={status.address ?? address}
      onChange={e => {
        setAddress(e.target.value)
        if (status.remoteUrl) void act({ type: 'link', action: 'start', address: e.target.value })
      }}>{status.addresses.map(n => <option key={n.address} value={n.address}>{n.name} · {n.address}</option>)}</select></label>}
    {!status.addresses.length && <p>Connect to a private Wi-Fi or Ethernet network to use Phone Remote.</p>}
    {status.remoteUrl && <>
      {status.audienceEnabled ? <details><summary>Presenter’s private code</summary><Code address={status.remoteUrl} label="Remote" /></details> :
        <Code address={status.remoteUrl} label="Remote" />}
      <label className="check"><input type="checkbox" checked={status.audienceEnabled} disabled={busy || !!status.audienceReason}
        onChange={e => void act({ type: 'link', action: 'audience', enabled: e.target.checked })} /> Let the audience follow</label>
      {status.audienceReason && <small>{status.audienceReason}</small>}
      {status.audienceError && <p role="alert">{status.audienceError}</p>}
      {status.audienceEnabled && !status.audienceUrl && <p>Preparing audience code…</p>}
      {status.audienceUrl && <section><h2>Audience code</h2><Code address={status.audienceUrl} label="Audience" /></section>}
      <p aria-live="polite">{status.count} {status.count === 1 ? 'phone' : 'phones'} connected</p>
    </>}
    <p className="pr-phone-help">Use the same Wi-Fi as the presenting computer. macOS may ask you to allow incoming connections.</p>
    {error && <p role="alert">{error}</p>}
    <footer><button onClick={close}>Close</button>{status.remoteUrl
      ? <button disabled={busy} onClick={() => void act({ type: 'link', action: 'stop' })}>Turn Off</button>
      : <button className="primary" disabled={busy || !status.addresses.length}
        onClick={() => void act({ type: 'link', action: 'start', address })}>Turn On</button>}</footer>
  </dialog>
}
