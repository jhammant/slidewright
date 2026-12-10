import { useEffect, useRef, useState } from 'react'
import type { ElementInfo } from '@slidewright/core'
import type { FromAgent } from '../../../shared/agent-protocol'
import { frameOps, unframeOps } from '../../../shared/frames'
import { sendToAgent } from '../../agent'
import { perform } from '../../commands'
import { activeDoc, style } from '../../elements'
import { useEditor } from '../../store'
import { Field } from '../../panels/format/Controls'

const frames = [['', 'None'], ['laptop', 'Laptop'], ['phone', 'Phone'], ['browser', 'Browser window']] as const
export const devices = ['laptop', 'phone', 'browser']

/** A device is shaped on the canvas first (the agent answers with frameCommit); None puts the element back at once. */
function chooseFrame(el: ElementInfo, value: string) {
  if (devices.includes(value)) sendToAgent({ type: 'frameShape', ref: el.ref, frame: value })
  else perform(window.slidewright.apply(unframeOps(el), 'Change frame'))
}

/** The device-shaped box measured on the canvas becomes one edit: frame, size, place and fit. */
export function receiveFrame(commit: Extract<FromAgent, { type: 'frameCommit' }>) {
  const el = activeDoc()?.element(commit.ref)
  if (!el || !frameable(el)) return
  const mode = useEditor.getState().deck?.dialect?.move === 'left-top' ? 'left-top' : 'translate'
  perform(window.slidewright.apply(frameOps(el, commit, mode), 'Change frame'))
}

/** Blocks, web embeds, images and videos can sit in a device frame and tilt in perspective. */
export function frameable(el: ElementInfo) {
  return Object.hasOwn(el.attrs, 'data-block') || (el.tag === 'iframe' && Object.hasOwn(el.attrs, 'data-embed')) ||
    el.tag === 'img' || el.tag === 'video'
}

/** Degrees from an inline --tilt-x or --tilt-y, clamped to the format's range. */
export function tiltOf(el: ElementInfo, axis: 'x' | 'y') {
  const degrees = parseFloat(el.style['--tilt-' + axis] ?? '')
  return Number.isFinite(degrees) ? Math.max(-30, Math.min(30, Math.round(degrees))) : 0
}

function Tilt({ label, value, preview, commit }: {
  label: string; value: number; preview: (n: number | null) => void; commit: (n: number) => void
}) {
  const [draft, setDraft] = useState(value)
  const pending = useRef<number | null>(null)
  useEffect(() => { setDraft(value); pending.current = null }, [value])
  function finish() {
    if (pending.current !== null && pending.current !== value) commit(pending.current)
    else preview(null)
    pending.current = null
  }
  return <div className="opacity"><input type="range" aria-label={label} min="-30" max="30" step="1" value={draft}
    aria-valuetext={draft + ' degrees'}
    onChange={e => { const n = Number(e.target.value); setDraft(n); pending.current = n; preview(n) }}
    onPointerUp={finish} onKeyUp={finish} onBlur={() => { if (pending.current !== null) finish() }}
    onPointerCancel={() => { pending.current = null; setDraft(value); preview(null) }}
    onKeyDown={e => { if (e.key === 'Escape') { pending.current = null; setDraft(value); preview(null) } }} />
    <output>{draft}°</output></div>
}

/** The Format panel's Frame and tilt section. */
export function FramePanel({ el }: { el: ElementInfo }) {
  if (!frameable(el)) return null
  const { ref } = el
  const frame = el.attrs['data-frame'] ?? ''
  const tilt = { x: tiltOf(el, 'x'), y: tiltOf(el, 'y') }
  const prop = (axis: 'x' | 'y') => '--tilt-' + axis
  const preview = (axis: 'x' | 'y', n: number | null) => sendToAgent({ type: 'previewStyle', ref, props: n === null ? {} : { [prop(axis)]: n + 'deg' } })
  const commit = (axis: 'x' | 'y', n: number) => perform(style(ref, { [prop(axis)]: n ? n + 'deg' : null }, 'Tilt ' + (el.k ?? el.tag)))
  const tilted = Object.hasOwn(el.style, '--tilt-x') || Object.hasOwn(el.style, '--tilt-y')
  return <section aria-label="Frame and tilt"><h2>Frame and tilt</h2>
    <Field label="Frame"><select aria-label="Frame" value={frame} onChange={e => chooseFrame(el, e.target.value)}>
      {!frames.some(([v]) => v === frame) && <option value={frame}>{frame}</option>}
      {frames.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></Field>
    <Field label="Tilt left-right"><Tilt label="Tilt left-right" value={tilt.x} preview={n => preview('x', n)} commit={n => commit('x', n)} /></Field>
    <Field label="Tilt up-down"><Tilt label="Tilt up-down" value={tilt.y} preview={n => preview('y', n)} commit={n => commit('y', n)} /></Field>
    <div className="panel-actions"><button disabled={!tilted}
      onClick={() => perform(style(ref, { '--tilt-x': null, '--tilt-y': null }, 'Reset tilt'))}>Reset tilt</button></div>
  </section>
}
