import { FilePlus2, FolderOpen, GalleryHorizontalEnd, Presentation, Sparkles } from 'lucide-react'
import icon from '../../../../build/icon-1024.png'
import { useEditor } from '../../store'
import { command, perform } from '../../commands'
import { registry } from '../../registry'

export function Welcome({ version, update }: { version?: string; update?: string }) {
  const recent = useEditor(s => s.recent)
  const commands = registry().filter(c => ['blankDeck','describe','open-deck','importDeck','sample'].includes(c.id) || c.welcome)
  return <main className="welcome"><section className="welcome-launch">
    <img className="app-icon" src={icon} alt="" /><h1>Slidewright</h1><small>Version {version}</small>
    {update && <p className="update-notice">Slidewright {update} is available. <button onClick={() => perform(window.slidewright.openUpdate())}>Get it on GitHub</button></p>}
    <div className="welcome-actions">{commands.map(c => {
      const Icon = c.id === 'blankDeck' ? FilePlus2 : c.id === 'describe' ? Sparkles : c.id === 'open-deck' ? FolderOpen : GalleryHorizontalEnd
      return <button key={c.id} disabled={!c.enabled} onClick={() => perform(command(c.id))}><Icon size={18} />{c.label}</button>
    })}</div>
  </section><section className="recent"><h2>Recent decks</h2>
    {recent.length ? <ul>{recent.map(r => <li key={r.path}><button onClick={() => perform(window.slidewright.open(r.path))}>
      {r.thumbnail ? <img alt="" src={'app://editor/__recent?path=' + encodeURIComponent(r.path) + '&v=' + r.thumbnail} /> : <Presentation size={32} />}
      <span><strong>{r.title}</strong><small title={r.path}>{r.path}</small>{r.opened > 0 ? <time dateTime={new Date(r.opened).toISOString()}>{new Date(r.opened).toLocaleDateString()}</time> : <small>Previously opened</small>}</span>
    </button></li>)}</ul> : <p>Open a deck folder to see it here.</p>}
  </section></main>
}
