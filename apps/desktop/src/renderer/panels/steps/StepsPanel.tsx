import { ChevronLeft, ChevronRight, ArrowUp, ArrowDown } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ElementInfo } from '@slidewright/core'
import { useEditor, currentSlide, nextStep, previewStep, previousStep, showWholeSlide } from '../../store'
import { activeDoc, elementAction, selectRef, onePerItem, reorderStepOps, stepGroups, stepOps } from '../../elements'
import { perform } from '../../commands'
import { sendToAgent } from '../../agent'
import { NumberInput } from '../format/Controls'
import { StepFocus } from '../../features/focus/StepFocus'

const format = 'application/x-slidewright-step'
type Drag = { slide: string; step: number; path?: number[] }
const name = (n: number) => n ? 'Step ' + n : 'On load'

export function StepsPanel() {
  const { active, deck, element, step, html, allSteps } = useEditor()
  const count = deck && currentSlide(deck, active)?.stepCount || 0
  const [playing, setPlaying] = useState(false)
  const [over, setOver] = useState<number | null>(null)
  const doc = activeDoc()
  const selected = element && doc?.element(element.ref)
  const source = active && html[active]
  useEffect(() => {
    setPlaying(false)
    return () => sendToAgent({ type: 'highlight', refs: [] })
  }, [active, source])
  useEffect(() => {
    if (!playing) return
    if (allSteps) { setPlaying(false); return }
    // Like PowerPoint's Preview: the builds play in turn, then the whole slide is back for editing.
    const timer = setTimeout(() => {
      if (step >= count) setPlaying(false)
      useEditor.setState(step >= count ? showWholeSlide : { step: step + 1 })
    }, 1000)
    return () => clearTimeout(timer)
  }, [step, playing, count, allSteps])
  if (!active || !doc) return null
  const elements = doc.elements(active)
  const scripted = deck?.dialect && !deck.dialect.editableSteps.includes(active)
  const groups = scripted ? [] : stepGroups(elements, count)

  function go(n: number) {
    setPlaying(false)
    useEditor.setState(s => previewStep(s, n))
  }
  function reorder(from: number, to: number) {
    if (!active || from === to || from < 1 || to < 1 || from > count || to > count) return
    const order = Array.from({ length: count }, (_, i) => i + 1)
    order.splice(from - 1, 1)
    order.splice(to - 1, 0, from)
    perform(window.slidewright.apply(reorderStepOps(active, elements, order), 'Reorder steps'))
  }
  function move(el: ElementInfo, to: number) {
    perform(window.slidewright.apply(stepOps(el, to || (deck?.dialect?.stepsValidFrom === 0 ? 0 : null)), 'Move ' + (el.k ?? el.tag) + ' to ' + name(to).toLowerCase()))
  }
  function drop(e: React.DragEvent, to: number) {
    e.preventDefault()
    setOver(null)
    const raw = e.dataTransfer.getData(format)
    if (!raw) return
    let item: Drag
    try { item = JSON.parse(raw) } catch { return }
    if (!item || item.slide !== active) return
    if (Array.isArray(item.path)) {
      const el = doc?.element({ slide: item.slide, path: item.path })
      if (el) move(el, to)
    } else reorder(item.step, to)
  }
  function drag(e: React.DragEvent, from: number, path?: number[]) {
    e.stopPropagation()
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData(format, JSON.stringify({ slide: active, step: from, path }))
  }
  return <div className="inspector-content">
    <section className="play-strip" aria-label="Step playback">
      <button aria-label="Step back" disabled={!allSteps && !step} onClick={() => { setPlaying(false); useEditor.setState(previousStep) }}><ChevronLeft size={14} /></button>
      <button disabled={!count} onClick={() => { if (playing) setPlaying(false); else { go(0); setPlaying(true) } }}>
        {playing ? 'Pause' : 'Play from start'}</button>
      <button aria-label="Step forward" disabled={allSteps} onClick={() => { setPlaying(false); useEditor.setState(nextStep) }}><ChevronRight size={14} /></button>
      <button aria-pressed={allSteps} disabled={allSteps} onClick={() => { setPlaying(false); useEditor.setState(showWholeSlide) }}>Show all</button>
    </section>
    {scripted && <p>This slide has {count} scripted steps. Edit them in the deck source.</p>}
    {!scripted && <StepFocus />}
    <div className="step-list">{groups.map((items, n) => <section key={n} className={'step-row' + (over === n ? ' drag-over' : '')}
      data-step-row={n} aria-label={name(n)} aria-current={!allSteps && n === step ? 'step' : undefined}
      onDragOver={e => { if (e.dataTransfer.types.includes(format)) { e.preventDefault(); setOver(n) } }}
      onDrop={e => drop(e, n)} onDragEnd={() => setOver(null)}
      onMouseEnter={() => sendToAgent({ type: 'highlight', refs: items.map(el => el.ref) })}
      onMouseLeave={() => sendToAgent({ type: 'highlight', refs: [] })}>
      <div className="step-header">
        <button draggable={n > 0} onDragStart={e => drag(e, n)} onClick={() => {
          go(n)
          if (items[0]) selectRef(items[0].ref)
        }}>{name(n)}</button>
        {n > 0 && <div>
          <button aria-label={'Move step ' + n + ' earlier'} disabled={n === 1} onClick={() => reorder(n, n - 1)}><ArrowUp size={14} /></button>
          <button aria-label={'Move step ' + n + ' later'} disabled={n === count} onClick={() => reorder(n, n + 1)}><ArrowDown size={14} /></button>
        </div>}
      </div>
      {items.map(el => <button key={el.ref.path!.join('.')} className="step-item" draggable
        data-element-path={el.ref.path!.join('.')} aria-pressed={selected?.range.start === el.range.start}
        onDragStart={e => drag(e, n, el.ref.path)} onClick={() => selectRef(el.ref)}>
        <small>{el.tag}</small> {el.k || el.text.split(/\s+/).slice(0, 6).join(' ') || el.tag}
      </button>)}
    </section>)}</div>
    {!scripted && selected && <section key={selected.ref.path!.join('.')} aria-label="Selected element steps">
      <h2>{selected.k ?? selected.tag}</h2>
      <label>Appears at<select aria-label="Appears at" value={selected.step ?? 0}
        onChange={e => move(selected, Number(e.target.value))}>
        {groups.map((_, n) => <option key={n} value={n}>{name(n)}</option>)}
      </select></label>
      <div className="panel-actions">
        <button onClick={() => perform(elementAction('Appear on a new step'))}>Appear on a new step</button>
        <button disabled={!count} onClick={() => move(selected, Math.max(0, (selected.step ?? count + 1) - 1))}>Appear with previous step</button>
        <button disabled={!selected.step} onClick={() => perform(elementAction('Remove from steps'))}>Remove from steps</button>
        {!!selected.children.length && <button onClick={() => perform(window.slidewright.apply(onePerItem(selected, count),
          'One step per item'))}>One step per item</button>}
      </div>
      {selected.step && <>
        <label>Then hide at step<NumberInput label="Then hide at step" min={selected.step + 1}
          value={selected.stepEnd?.toString() ?? ''} commit={n => {
            if (Number.isSafeInteger(n)) perform(window.slidewright.apply(stepOps(selected, selected.step!, n), 'Change end step'))
          }} /></label>
        {selected.stepEnd && <button onClick={() => perform(window.slidewright.apply(stepOps(selected, selected.step!, 0), 'Remove end step'))}>Remove end step</button>}
        <label>Effect<select aria-label="Effect" value={selected.fx ?? 'fade'} onChange={e => perform(window.slidewright.apply(
          stepOps(selected, selected.step!, selected.stepEnd, e.target.value), 'Change step effect'))}>
          {['fade','rise','zoom','none'].map(fx => <option key={fx}>{fx}</option>)}
        </select></label>
      </>}
    </section>}
  </div>
}
