import { lintSlideSource } from '@slidewright/core'
import { useEffect, useRef, useState } from 'react'
import { activeDoc } from '../../elements'
import { useEditor } from '../../store'
import { useBlockSheets } from './state'

type Part = 'markup' | 'style' | 'script'
const labels: Record<Part, string> = { markup: 'Markup', style: 'Style', script: 'Script' }

/** Edit source: a block's markup, blocks/<name>.css and blocks/<name>.js, applied as one undo. */
export function BlockSource() {
  const target = useBlockSheets(s => s.source)
  const dialog = useRef<HTMLDialogElement>(null)
  const [part, setPart] = useState<Part>('markup')
  const [original, setOriginal] = useState<Record<Part, string> | null>(null)
  const [draft, setDraft] = useState<Record<Part, string> | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!target) return
    const sheet = dialog.current!
    if (sheet.showModal) sheet.showModal(); else sheet.open = true
    const { deck } = useEditor.getState()
    const el = activeDoc()?.element(target.ref)
    setPart('markup'); setProblems([]); setOriginal(null); setDraft(null)
    if (deck && el) void window.slidewright.blockSource(deck.id, target.name).then(files => {
      const source = { markup: activeDoc()!.source.slice(el.range.start, el.range.end), style: files.style, script: files.script }
      setOriginal(source); setDraft(source)
    }, e => setProblems([String(e)]))
    return () => sheet.close?.()
  }, [target])
  if (!target) return null
  const close = () => useBlockSheets.setState({ source: null })
  async function apply() {
    const { deck, active } = useEditor.getState()
    const doc = activeDoc()
    const el = doc?.element(target!.ref)
    if (!deck || !active || !doc || !el || !draft || !original || busy) return
    const html = doc.source.slice(0, el.range.start) + draft.markup + doc.source.slice(el.range.end)
    const issues = lintSlideSource(html, active).filter(i => i.severity === 'error').map(i => i.message)
    if (!draft.markup.includes('data-block="' + target!.name + '"')) issues.push('Keep data-block="' + target!.name + '" on the block.')
    setProblems(issues)
    if (issues.length) return
    const { script, style } = { script: 'blocks/' + target!.name + '.js', style: 'blocks/' + target!.name + '.css' }
    const files: Record<string, string | null> = {}
    if (draft.script !== original.script) files[script] = draft.script
    if (draft.style !== original.style) files[style] = draft.style || null
    setBusy(true)
    try {
      await window.slidewright.applyBlockFiles(deck.id, html === doc.source ? [] : [{ type: 'replaceSlide', id: active, html }],
        'Edit block ' + target!.name, files)
      close()
    } catch (e) { setProblems([e instanceof Error ? e.message : String(e)]) }
    finally { setBusy(false) }
  }
  const text = draft?.[part] ?? ''
  return <dialog className="export-sheet block-source" ref={dialog} aria-labelledby="block-source-title" onCancel={close}
    onKeyDown={e => { e.stopPropagation(); if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void apply() } }}>
    <h1 id="block-source-title">Edit Source · {target.name}</h1>
    <div role="tablist" aria-label="Block files">{(Object.keys(labels) as Part[]).map(name =>
      <button key={name} role="tab" aria-selected={part === name} onClick={() => setPart(name)}>{labels[name]}</button>)}</div>
    <div className="source-code"><pre aria-hidden="true">{text.split('\n').map((_, i) => i + 1).join('\n')}</pre>
      <textarea aria-label={'Block ' + labels[part].toLowerCase()} spellCheck={false} wrap="off" value={text} readOnly={!draft || busy}
        onChange={e => { setProblems([]); setDraft({ ...draft!, [part]: e.target.value }) }} /></div>
    <small>{part === 'markup' ? 'The resting state: what print, PDF and thumbnails show.' : part === 'style' ? 'blocks/' + target.name + '.css' :
      'blocks/' + target.name + '.js · call deck.block("' + target.name + '", (el, api) => { … })'}</small>
    {!!problems.length && <ul role="alert" aria-label="Source problems">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
    <div className="panel-actions"><button onClick={close}>Cancel</button>
      <button className="primary" disabled={busy || !draft} onClick={() => void apply()}>Apply</button></div>
  </dialog>
}
