import { useEffect, useRef, useState } from 'react'
import { readableNotes as notesText, type SlideInfo } from '@slidewright/core'
import { useEditor } from '../store'
import { perform } from '../commands'

export { notesText }
export function notesHtml(value: string) {
  const output: string[] = []
  let list = false
  for (const raw of value.split('\n')) {
    const line = raw.trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const bullet = /^[-*] /.test(line)
    if (!bullet && list) output.push('</ul>')
    if (bullet && !list) output.push('<ul>')
    list = bullet
    if (line) output.push(bullet ? '<li>' + line.slice(2) + '</li>' : '<p>' + line + '</p>')
  }
  if (list) output.push('</ul>')
  return output.join('')
}

export function Notes({ slide }: { slide: SlideInfo }) {
  const caps = useEditor(s => s.deck?.dialect)
  const plain = caps?.notes === 'text'
  const readOnly = caps?.writeNotes === false
  const [value, setValue] = useState(() => plain ? slide.notes : notesText(slide.notes))
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef<string | null>(null)
  function save() {
    clearTimeout(timer.current)
    if (pending.current === null) return
    const html = plain ? pending.current : notesHtml(pending.current)
    pending.current = null
    perform(window.slidewright.apply({ type: 'setNotes', id: slide.id, html }, 'Edit notes'))
  }
  useEffect(() => {
    if (pending.current === null) setValue(plain ? slide.notes : notesText(slide.notes))
  }, [slide.notes, plain])
  useEffect(() => () => save(), [slide.id])
  return <label className="notes"><span>Speaker notes</span>
    {readOnly && <small>{caps?.notesLocation ? 'Read-only notes in ' + caps.notesLocation : 'This dialect does not support writing speaker notes.'}</small>}
    <textarea readOnly={readOnly} aria-label="Speaker notes" value={value} placeholder={readOnly ? '' : plain ? 'Add notes' : 'Add notes. Start a line with - for a bullet.'}
      onBlur={save} onChange={e => {
        pending.current = e.target.value
        setValue(e.target.value)
        clearTimeout(timer.current)
        timer.current = setTimeout(save, 450)
      }} />
  </label>
}
