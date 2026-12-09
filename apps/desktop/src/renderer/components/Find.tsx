import { useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { SlideInfo } from '@slidewright/core'
import { useEditor, choose } from '../store'

export function findSlides(slides: SlideInfo[], html: Record<string, string>, query: string, vars: Record<string, string> = {}) {
  const term = query.trim().toLocaleLowerCase()
  if (!term) return []
  return slides.flatMap(slide => {
    // A template is inert, including media and scripts from deck source.
    const fragment = document.createElement('template')
    fragment.innerHTML = html[slide.id] ?? ''
    fragment.content.querySelectorAll('script,style,aside.notes,template').forEach(el => el.remove())
    for (const el of fragment.content.querySelectorAll('[data-var]')) {
      const key = el.getAttribute('data-var')!
      if (Object.hasOwn(vars, key)) el.textContent = vars[key]!
    }
    for (const el of fragment.content.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,div,br')) el.after(' ')
    const text = (fragment.content.textContent ?? '').replace(/\s+/g, ' ').trim()
    const at = text.toLocaleLowerCase().indexOf(term)
    if (at < 0 && !slide.title.toLocaleLowerCase().includes(term)) return []
    return [{ slide, snippet: at < 0 ? '' : text.slice(Math.max(0, at - 30), at + term.length + 45) }]
  })
}
export function Find() {
  const { deck, html } = useEditor()
  const [query, setQuery] = useState('')
  const matches = useMemo(() => findSlides(deck!.slides, html, query, deck!.manifest.vars), [deck?.slides, deck?.manifest.vars, html, query])
  const close = () => useEditor.setState({ find: false })
  const jump = (id: string) => { choose(id); useEditor.setState({ sorter: false }) }
  return <section role="search" className="find-bar" aria-label="Find across slides" onKeyDown={e => {
    if (e.key === 'Escape') { e.stopPropagation(); close() }
  }}>
    <div><Search size={15} /><input autoFocus type="search" id="find-text" aria-label="Find across slides" placeholder="Find in this deck"
      value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && matches[0]) jump(matches[0].slide.id) }} />
      <button aria-label="Close Find" onClick={close}><X size={14} /></button></div>
    {!!query.trim() && <ul>{matches.map(({ slide, snippet }) => <li key={slide.id}><button onClick={() => jump(slide.id)}>
      <strong>{slide.index + 1}. {slide.title}</strong><small>{snippet}</small></button></li>)}
      {!matches.length && <li role="status">No matching slides</li>}</ul>}
  </section>
}
