import type { ElementInfo } from '@slidewright/core'
import { perform } from '../../commands'
import { keyed } from '../../../shared/element-ops'
import { Field } from '../../panels/format/Controls'
import { showCamera, useCamera } from './store'

const shapes: [string, string][] = [['circle', 'Circle'], ['rounded', 'Rounded'], ['rectangle', 'Rectangle']]

/** The Format panel's section for a camera element. Rounded and mirrored are the defaults, written as no attribute. */
export function CameraPanel({ el }: { el: ElementInfo }) {
  const show = useCamera(s => s.show)
  if (!Object.hasOwn(el.attrs, 'data-camera')) return null
  const shape = el.attrs['data-camera-shape'] ?? 'rounded'
  const set = (name: string, value: string | null, label: string) =>
    perform(window.slidewright.apply(keyed({ type: 'setAttr', ref: el.ref, name, value }), label))
  return <section aria-label="Camera"><h2>Camera</h2>
    <Field label="Shape"><select aria-label="Camera shape" value={shapes.some(([v]) => v === shape) ? shape : 'rounded'}
      onChange={e => set('data-camera-shape', e.target.value === 'rounded' ? null : e.target.value, 'Change camera shape')}>
      {shapes.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></Field>
    <label className="check"><input type="checkbox" checked={el.attrs['data-camera-mirror'] !== 'off'}
      onChange={e => set('data-camera-mirror', e.target.checked ? null : 'off', e.target.checked ? 'Mirror camera' : 'Stop mirroring camera')} /> Mirror</label>
    <label className="check"><input type="checkbox" checked={show} onChange={e => showCamera(e.target.checked)} /> Show camera</label>
    <p className="panel-hint">Presenting shows your camera here, cropped to fill the shape. Exports show the empty shape.</p>
  </section>
}
