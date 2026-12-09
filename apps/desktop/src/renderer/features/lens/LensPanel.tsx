import type { ElementInfo } from '@slidewright/core'
import { keyed } from '../../../shared/element-ops'
import { perform } from '../../commands'
import { activeDoc } from '../../elements'
import { Field, NumberInput } from '../../panels/format/Controls'
import { lensTargets } from './lens'

/** The Format panel's section for a lens layer: its size, shape and what it covers. */
export function LensPanel({ el }: { el: ElementInfo }) {
  const doc = activeDoc()
  if (!doc || !Object.hasOwn(el.attrs, 'data-lens')) return null
  const set = (name: string, value: string | null, label: string) =>
    perform(window.slidewright.apply(keyed({ type: 'setAttr', ref: el.ref, name, value }), label))
  const over = el.attrs['data-lens-over'] ?? ''
  const targets = lensTargets(doc, el)
  return <section aria-label="Lens layer"><h2>Lens layer</h2>
    <p className="panel-hint">Shows through a lens under the pointer while presenting. Prints and exports leave it out.</p>
    <Field label="Size"><NumberInput label="Lens size" unit="px" min={40} max={2000} value={el.attrs['data-lens-size'] ?? '260'}
      commit={n => set('data-lens-size', String(Math.round(n)), 'Change lens size')} /></Field>
    <Field label="Shape"><select aria-label="Lens shape" value={el.attrs['data-lens-shape'] === 'square' ? 'square' : 'circle'}
      onChange={e => set('data-lens-shape', e.target.value === 'square' ? 'square' : null, 'Change lens shape')}>
      <option value="circle">Circle</option><option value="square">Rounded square</option></select></Field>
    <Field label="Over"><select aria-label="Lens covers" value={over}
      onChange={e => set('data-lens-over', e.target.value || null, 'Change what the lens covers')}>
      <option value="">Whole slide</option>
      {over && !targets.some(t => t.k === over) && <option value={over}>{over} (not on this slide)</option>}
      {targets.map(t => <option key={t.k} value={t.k}>{t.label}</option>)}</select></Field>
  </section>
}
