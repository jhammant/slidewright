import type { ElementInfo, Op } from '@slidewright/core'
import { sendToAgent } from '../../agent'
import { useEditor } from '../../store'
import { routesAvailable } from '../../../shared/routes'
import { perform } from '../../commands'
import { protectedPosition, activeDoc, canArrange, elementAction, imageAction, selectRef, style } from '../../elements'
import { TextField } from '../../components/TextField'
import { AlignHorizontalJustifyStart, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd,
  AlignHorizontalSpaceBetween, AlignVerticalSpaceBetween } from 'lucide-react'
import { alignments } from '../../../agent/geometry'
import { align, moveMany, selectRefs, selectionItems, sharedValue } from '../../features/arrange/actions'
import { labels } from '../../features/arrange/contributions'
import { keyed } from '../../../shared/element-ops'
import { Colour, Field, NumberInput, Opacity } from './Controls'
import { BlockPanel } from '../../features/blocks/BlockPanel'
import { LensPanel } from '../../features/lens/LensPanel'
import { FramePanel } from '../../features/frames/FramePanel'
import { CameraPanel } from '../../features/camera/CameraPanel'

export function FormatPanel() {
  const element = useEditor(s => s.element)
  useEditor(s => s.active && s.html[s.active])
  const doc = activeDoc()
  const el = element && doc?.element(element.ref)
  if (!element || !el || !doc) return <p className="panel-hint">Select an element on the slide.</p>
  const deck = useEditor.getState().deck
  const absolute = deck?.dialect?.move === 'left-top'
  const { ref } = element
  const items = selectionItems(element)
  const sources = items.flatMap(item => doc.element(item.ref) ?? [])
  if (sources.length !== items.length) return <p className="panel-hint">Updating selection…</p>
  const hasStyle = (name: string) => sources.some(el => Object.hasOwn(el.style, name))
  const styles = Object.fromEntries(Object.keys(element.styles).map(key => [key, sharedValue(items, item => item.styles[key] ?? '')]))
  const icons = [AlignHorizontalJustifyStart, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd,
    AlignVerticalJustifyStart, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignHorizontalSpaceBetween, AlignVerticalSpaceBetween]
  function position(axis: 'x' | 'y', n: number) {
    perform(moveMany(items.map(item => ({ type: 'moveCommit', ref: item.ref, inlineBox: item.inlineBox, ...item.offset, [axis]: n })), 'Move elements'))
  }
  function apply(props: Record<string, string | null>, label: string) { perform(style(ref, props, label)) }
  function preview(props: Record<string, string | null>) { sendToAgent({ type: 'previewStyle', ref, props }) }
  const reset = (prop: string) => hasStyle(prop) ? () => apply({ [prop]: null }, 'Reset ' + prop) : undefined
  function number(label: string, prop: string, options: { min?: number; max?: number; unit?: string; step?: number; computed?: string } = {}) {
    const { unit = 'px', computed = prop, ...limits } = options
    return <Field label={label} reset={reset(prop)}><NumberInput label={label} value={styles[computed] ?? ''}
      unit={unit} {...limits} preview={v => preview(v === null ? {} : { [prop]: v + unit })}
      commit={v => apply({ [prop]: v + unit }, 'Change ' + label.toLowerCase())} /></Field>
  }
  function lengths(label: string, prop: string) {
    return <Field label={label} reset={reset(prop)}><TextField label={label} value={styles[prop] ?? ''} commit={async raw => {
      const css = /^[0-9]+(?:[.][0-9]+)?$/.test(raw.trim()) ? raw.trim() + 'px' : raw.trim()
      if (!CSS.supports(prop, css)) throw new Error('Enter a valid ' + label.toLowerCase() + ' in CSS units')
      await style(ref, { [prop]: css }, 'Change ' + label.toLowerCase())
    }} /></Field>
  }
  function choice(label: string, prop: string, entries: [string, string][]) {
    const value = styles[prop] ?? ''
    return <Field label={label} reset={reset(prop)}><select aria-label={label} value={value}
      onChange={e => apply({ [prop]: e.target.value }, 'Change ' + label.toLowerCase())}>
      {!entries.some(([v]) => v === value) && <option value={value}>{value}</option>}
      {entries.map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select></Field>
  }
  function colour(label: string, prop: string, computed = prop) {
    return <Field label={label} reset={reset(prop)}><Colour label={label} value={styles[computed] ?? ''}
      swatches={element!.swatches} preview={v => preview(v === null ? {} : { [prop]: v })}
      commit={v => apply({ [prop]: v }, 'Change ' + label.toLowerCase())} /></Field>
  }
  const crumbs: ElementInfo[] = []
  const rootDepth = useEditor.getState().layerTree?.root.path?.length ?? 0
  for (let i = rootDepth + 1; i <= ref.path!.length; i++) {
    const ancestor = doc.element({ slide: ref.slide, path: ref.path!.slice(0, i) })
    if (ancestor) crumbs.push(ancestor)
  }
  const title = items.length > 1 ? items.length + ' elements' : el.k ?? el.tag
  const alt = (source: ElementInfo) => source.tag === 'img' ? 'alt' : 'aria-label'
  const altText = sharedValue(items, item => {
    const source = doc.element(item.ref)!
    return source.attrs[alt(source)] ?? ''
  })
  const linked = crumbs.find(node => node.tag === 'a') ??
    (!element.linkText && el.children.length === 1 && el.children[0]?.tag === 'a' ? el.children[0] : undefined)
  const changeLink = async (target: string | null) => {
    const label = target ? 'Link to slide' : 'Remove slide link'
    const link: Op = { type: 'setSlideLink', ref: linked?.ref ?? ref, target, textRange: linked ? undefined : element.linkText }
    const changesPath = !linked || (!target && linked.ref.path!.length < ref.path!.length)
    if (ref.k || !changesPath) {
      await window.slidewright.apply(link, label)
      return
    }
    const ensure = { type: 'ensureKey', ref } as const
    const stable = { slide: ref.slide, k: doc.apply(ensure).created!.k! }
    const { elementFromLayers } = useEditor.getState()
    await window.slidewright.apply([ensure, { ...link, ref: linked?.ref ?? stable }], label)
    if (deck?.id === useEditor.getState().deck?.id) selectRefs([stable], elementFromLayers)
  }
  const fit = el.tag === 'img' || el.tag === 'video' ? 'object-fit' : 'background-size'
  const coord = (label: string, value: string, commit: (n: number) => void) =>
    <label>{label}<NumberInput label={label} value={String(value)} unit="px" commit={commit}
      min={label === 'W' || label === 'H' ? 1 : undefined} /></label>
  return <div className="inspector-content" key={ref.slide + '/' + ref.path!.join('.')}>
    <nav className="crumbs" aria-label="Element ancestors">
      <button onClick={() => { selectRef(null); useEditor.setState({ tab: 'slide' }) }}>{ref.slide}</button>
      {items.length > 1 ? <span>{title}</span> : crumbs.map(item => <button key={item.ref.path!.length}
      onClick={() => selectRef(item.ref)}>{item.k ?? item.tag}</button>)}</nav>
    {items.length === 1 && <BlockPanel el={el} />}
    {items.length === 1 && <LensPanel el={el} />}
    {items.length === 1 && <FramePanel el={el} />}
    {items.length === 1 && <CameraPanel el={el} />}
    {routesAvailable(deck) && items.length === 1 && <section><label>Link to slide…
      <select value={linked?.attrs.href?.slice(1).split('/')[0] ?? ''} onChange={e => perform(changeLink(e.target.value || null))}>
        <option value="">{linked ? 'Remove link' : 'Choose a slide'}</option>
        {deck.slides.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
      </select></label></section>}
    <section><h2>Position and size</h2><div className="geometry-fields">
      {coord('X', sharedValue(items, s => String(s.offset.x)), n => position('x', n))}
      {coord('Y', sharedValue(items, s => String(s.offset.y)), n => position('y', n))}
      {coord('W', sharedValue(items, s => String(parseFloat(s.styles.width!) || s.rect.width)), n => apply({ width: n + 'px' }, 'Resize ' + title))}
      {coord('H', sharedValue(items, s => String(parseFloat(s.styles.height!) || s.rect.height)), n => apply({ height: n + 'px' }, 'Resize ' + title))}
    </div><div className="panel-actions">
      {!sources.some(protectedPosition) && <button disabled={absolute ? !hasStyle('left') && !hasStyle('top') : !hasStyle('translate')}
        onClick={absolute ? () => apply({ left: null, top: null }, 'Reset position') : reset('translate')}>Reset position</button>}
      <button disabled={!hasStyle('width') && !hasStyle('height')} onClick={() => apply({ width: null, height: null }, 'Reset size')}>Reset size</button>
    </div></section>
    <section><h2>Arrange</h2><div className="arrange-buttons">{alignments.map((kind, i) => {
      const Icon = icons[i]!
      return <button key={kind} title={labels[kind]} aria-label={labels[kind]} disabled={i >= 6 && items.length < 3}
        onClick={() => { const work = align(kind, labels[kind]); if (work) perform(work) }}><Icon size={16} /></button>
    })}</div><div className="panel-actions">
      {(['Bring forward','Send backward','Duplicate','Delete'] as const).map(action => <button key={action}
        disabled={(action === 'Bring forward' || action === 'Send backward') && !canArrange(action === 'Bring forward')}
        onClick={() => perform(elementAction(action))}>{action}</button>)}
    </div></section>
    {items.every(s => s.text.trim()) && <section><h2>Text</h2>
      {number('Font size', 'font-size', { min: 1 })}
      {choice('Weight', 'font-weight', [['400','Regular'],['500','Medium'],['600','Semibold'],['700','Bold']])}
      {choice('Italic', 'font-style', [['normal','Off'],['italic','On']])}
      {colour('Colour', 'color')}
      {choice('Alignment', 'text-align', [['left','Left'],['center','Centre'],['right','Right']])}
      {number('Line height', 'line-height', { min: 0 })}
      {number('Letter spacing', 'letter-spacing', { step: .1 })}
      <Field label="Opacity" reset={reset('opacity')}><Opacity value={styles.opacity || '1'}
        commit={n => apply({ opacity: String(n) }, 'Change opacity')}
        preview={n => preview(n === null ? {} : { opacity: String(n) })} /></Field>
    </section>}
    <section><h2>Box</h2>
      {colour('Background', 'background-color')}
      {lengths('Padding', 'padding')}
      {lengths('Corner radius', 'border-radius')}
      <Field label="Border width" reset={hasStyle('border-width') ? () => apply({ 'border-width': null }, 'Reset border width') : undefined}>
        <NumberInput label="Border width" value={styles['border-top-width'] ?? '0'} min={0} commit={n => apply({
          'border-width': n + 'px', ...(n > 0 && styles['border-top-style'] === 'none' && { 'border-style': 'solid' })
        }, 'Change border width')} /></Field>
      {hasStyle('border-style') && choice('Border style', 'border-style', [['solid','Solid'],['dashed','Dashed'],['none','None']])}
      {colour('Border colour', 'border-color', 'border-top-color')}
    </section>
    {items.every(item => item.image) && <section><h2>Image</h2>
      {items.length === 1 && <button onClick={() => perform(imageAction(ref))}>Replace…</button>}
      <Field label="Alt text"><TextField key={altText} allowEmpty label="Alt text" value={altText}
        commit={value => window.slidewright.apply(sources.flatMap(source => keyed({ type: 'setAttr', ref: source.ref, name: alt(source), value })), 'Change alt text')} /></Field>
      {sources.every(source => ['img','video'].includes(source.tag) === (fit === 'object-fit')) && choice('Object fit', fit, [['cover','Cover'],['contain','Contain']])}
    </section>}
  </div>
}
