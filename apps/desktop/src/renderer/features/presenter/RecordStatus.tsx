import type { PresenterCommand } from '../../../shared/presentation'
import { stopwatch, type RecordingStatus } from '../../../shared/recording'
import './record.css'

/** The Presenter's red "Recording 0:42" with Pause and Stop. Nothing of it appears in the Slides window or the video. */
export function RecordStatus({ status, now, command }: { status?: RecordingStatus; now: number; command(action: PresenterCommand): void }) {
  if (!status || !['starting', 'recording', 'paused', 'stopping'].includes(status.phase)) return null
  const ms = status.recordedMs + (status.running ? Math.max(0, now - status.at) : 0)
  const label = { starting: 'Starting recording', recording: 'Recording', paused: 'Recording paused', stopping: 'Finishing recording' }[status.phase as 'starting']
  const busy = status.phase === 'starting' || status.phase === 'stopping'
  return <div className="pr-recording" data-phase={status.phase} role="group" aria-label="Recording">
    <span className="pr-recording-dot" aria-hidden="true" />
    <span role="status">{label} <time>{stopwatch(ms)}</time></span>
    <button disabled={busy} onClick={() => command({ type: 'record', action: status.phase === 'paused' ? 'resume' : 'pause' })}>
      {status.phase === 'paused' ? 'Resume' : 'Pause'}</button>
    <button disabled={status.phase === 'stopping'} onClick={() => command({ type: 'record', action: 'stop' })}>Stop</button>
  </div>
}
