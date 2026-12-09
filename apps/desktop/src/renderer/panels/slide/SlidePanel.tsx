import { onRoute } from '@slidewright/core'
import { useMemo } from 'react'
import { useEditor, currentSlide } from '../../store'
import { perform } from '../../commands'
import { Membership } from '../../components/Routes'
import { routesAvailable } from '../../../shared/routes'
import { Layers } from '../../features/arrange/Layers'
import { TextField } from '../../components/TextField'
import { TravelSetting } from '../../features/map/TravelSetting'

// A template is inert: inspecting deck markup cannot run its scripts or load its assets.
function readMotion(html: string) {
  const template = document.createElement('template')
  template.innerHTML = html
  const section = template.content.firstElementChild
  const keys = new Set(Array.from(section?.querySelectorAll('[data-k]') ?? [])
    .filter(el => !el.closest('aside.notes, [hidden]')).map(el => el.getAttribute('data-k')))
  return { keys, morph: section?.hasAttribute('data-morph'), seconds: section?.getAttribute('data-loop-seconds') ?? '' }
}

export function SlidePanel() {
  const deck = useEditor(s => s.deck)!
  const active = useEditor(s => s.active)
  const slide = currentSlide(deck, active)
  const route = useEditor(s => s.route)
  const preceding = slide ? deck.slides.slice(0, slide.index) : []
  const previous = route ? preceding.reverse().find(s => onRoute(s, route)) : preceding.at(-1)
  const source = useEditor(s => s.html[active ?? ''] ?? '')
  const previousSource = useEditor(s => s.html[previous?.id ?? ''] ?? '')
  const motion = useMemo(() => readMotion(source), [source])
  const before = useMemo(() => readMotion(previousSource), [previousSource])
  if (!slide) return null
  const reason = route && !onRoute(slide, route) ? 'This slide is off the selected route.' : !previous ? 'The first slide has no previous slide.' :
    ![...motion.keys].some(key => before.keys.has(key)) ? 'The slides share no element keys (data-k).' : undefined
  const id = slide.id
  const classes = new Set(deck.templates.flatMap(t => t.classes))
  const layouts = [...classes].filter(c => c !== 'dark')
  const setClasses = (classes: string[]) => perform(window.slidewright.apply({ type: 'setSlideClasses', id, classes }, 'Change slide layout'))
  return <div className="fields" key={id}>
    {deck.dialect?.description && <p>{deck.dialect.description}</p>}
    {deck.dialect?.templates === false && <p>This dialect has no new-slide template. Duplicate a slide to add one.</p>}
    <label>Title<TextField allowEmpty label="Slide title" value={slide.title}
      commit={value => window.slidewright.apply({ type: 'setSlideAttr', id, name: 'data-title', value: value.trim() ? value : null }, 'Rename slide')} /></label>
    <label>Slide ID<span className="field-row"><input aria-label="Slide ID" readOnly value={id} />
      <button aria-label="Copy slide ID" onClick={() => perform(window.slidewright.copyId(id))}>Copy</button></span></label>
    <label>Layout<select aria-label="Slide layout" value={slide.classes.find(c => layouts.includes(c)) ?? ''}
      onChange={e => setClasses([...slide.classes.filter(c => !layouts.includes(c)), ...(e.target.value ? [e.target.value] : [])])}>
      <option value="">Standard</option>{layouts.map(c => <option key={c}>{c}</option>)}
    </select></label>
    {classes.has('dark') && <label className="check"><input type="checkbox" checked={slide.classes.includes('dark')}
      onChange={e => setClasses(e.target.checked ? [...slide.classes, 'dark'] : slide.classes.filter(c => c !== 'dark'))} />Dark slide</label>}
    <label className="check"><input type="checkbox" checked={slide.hidden} onChange={e =>
      perform(window.slidewright.apply({ type: 'setSlideHidden', id, hidden: e.target.checked }, e.target.checked ? 'Hide slide' : 'Show slide'))} />Hidden</label>
    {deck.manifest.format === 'slidewright/1' && <>
      {routesAvailable(deck) && <Membership ids={[id]} />}
      <label className="check"><input type="checkbox" checked={!!motion.morph} disabled={!!reason}
        aria-describedby={reason ? 'morph-reason' : undefined} onChange={e => perform(window.slidewright.apply({
          type: 'setSlideAttr', id, name: 'data-morph', value: e.target.checked ? '' : null
        }, 'Change Morph'))} />Morph from previous slide</label>
      {reason && <small id="morph-reason">{reason}</small>}
      <label>Loop seconds<input key={motion.seconds} type="number" min="0" step="any" defaultValue={motion.seconds}
        placeholder={String(deck.manifest.loopSeconds ?? 5)} onKeyDown={e => {
          if (e.key === 'Escape') e.currentTarget.value = motion.seconds
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
        }} onBlur={e => {
          const input = e.currentTarget
          if (!input.validity.valid || (input.value && input.valueAsNumber <= 0)) { input.value = motion.seconds; return }
          if (input.value !== motion.seconds) perform(window.slidewright.apply({
            type: 'setSlideAttr', id, name: 'data-loop-seconds', value: input.value || null
          }, 'Change slide loop seconds'))
        }} /></label>
      <TravelSetting />
    </>}
    <Layers />
  </div>
}
