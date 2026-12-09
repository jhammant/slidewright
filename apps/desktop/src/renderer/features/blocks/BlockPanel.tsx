import type { ElementInfo } from '@slidewright/core'
import { openAsk } from '../ask/AskBar'
import { perform } from '../../commands'
import { useEditor } from '../../store'
import { useBlockSheets } from './state'

/** Try it lets the author operate blocks and embeds on the canvas. Web pages ask for permission first. */
export async function setTrying(value: boolean) {
  const { deck } = useEditor.getState()
  if (value && deck?.manifest.embeds?.length && await window.slidewright.allowEmbeds(deck.id)) {
    // The page's frame-src comes with the page, so a new answer needs a fresh canvas.
    useEditor.setState(s => ({ previewVersion: s.previewVersion + 1 }))
  }
  useEditor.setState({ tryBlocks: value })
}

/** The Format panel's section for an interactive block or a web page embed. */
export function BlockPanel({ el }: { el: ElementInfo }) {
  const trying = useEditor(s => s.tryBlocks)
  const name = el.attrs['data-block']
  const embed = el.tag === 'iframe' && Object.hasOwn(el.attrs, 'data-embed')
  if (name === undefined && !embed) return null
  return <section aria-label={embed ? 'Web page' : 'Interactive block'}><h2>{embed ? 'Web page' : 'Interactive block · ' + name}</h2>
    {embed && <p className="block-address">{el.attrs.src}</p>}
    <label className="check"><input type="checkbox" checked={trying} onChange={e => perform(setTrying(e.target.checked))} /> Try it</label>
    {name !== undefined && <div className="panel-actions">
      <button onClick={() => useBlockSheets.setState({ source: { ref: el.ref, name } })}>Edit source</button>
      <button onClick={() => openAsk('Change this block…')}>Change this block…</button></div>}
  </section>
}
