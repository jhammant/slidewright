import { useEffect, useRef, type CSSProperties } from 'react'
import { perform } from '../../commands'
import { useEditor } from '../../store'
import { ask, useChat } from './chat'
import { Compare } from '../../components/Compare'

export function Options() {
  const { options, optionScope: scope, busy, lines } = useChat()
  const deck = useEditor(s => s.deck)!
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal?.() }, [])
  if (!scope || !options) return null
  const id = scope.kind === 'element' ? scope.ref.slide : scope.kind === 'slides' ? scope.ids[0]! : ''
  const size = deck.manifest.size!
  const page = (work?: string) => 'deck://' + deck.id + (work ? '/__ai/' + work : '') + '/__page?mode=edit&steps=all#' + id
  const compare = (label: string, work: string) => <div className="option-preview"><Compare title={label} size={size}
    before={{ label: 'Original', name: 'Original ' + id, placeholder: 'Rendering…',
      image: deck.thumbs[id] && 'deck://' + deck.id + '/__thumb/' + id + '?v=' + deck.thumbs[id] }}
    after={{ label, name: label, page: page(work) }} large={{ before: page() }} /></div>
  const frame = (label: string) => <div className="option-preview">
    <iframe sandbox="allow-scripts allow-same-origin" title={label} src={page()} />
  </div>
  return <dialog ref={dialog} className="claude-options" aria-label="Slide options" onCancel={e => e.preventDefault()}
    style={{ '--slide-ratio': size.width / size.height } as CSSProperties}>
    <header><h2>Slide options</h2>{busy ? <button onClick={() => perform(window.slidewright.claudeStop(deck.id))}>Stop</button> :
      <button onClick={() => perform(window.slidewright.claudeDiscardOptions(deck.id).then(() =>
        useChat.setState(state => ({ options: undefined, open: Boolean(state.review || state.terminal) }))))}>Discard options</button>}</header>
    {busy && <small>{lines.filter(line => line.kind === 'activity').at(-1)?.text}</small>}
    <div className="option-grid"><article><h3>Original</h3>{frame('Original slide')}</article>
      {options.map(({ label, review }) => <article key={review.version}><h3>{label}</h3>{compare(label, review.id)}
        {!!review.problems?.length && <div className="option-problems" aria-label="Preview issues" tabIndex={0}>{review.problems.map((p, i) => <p key={i}>{p}</p>)}</div>}
        <div className="claude-buttons"><button disabled={busy} onClick={() => perform(window.slidewright.claudePick(deck.id, review.version).then(p =>
          useChat.setState({ review: { ...p, problems: review.problems }, options: undefined })))}>Pick {label}</button>
        <button disabled={busy} onClick={() => void ask('More like ' + label, scope, 'options', review.version)}>More like this</button></div></article>)}
      {busy && options.length < 3 && <p role="status">Preparing alternatives · {options.length} of 3 ready</p>}</div>
  </dialog>
}
