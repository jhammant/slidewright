import { useEffect, useState } from 'react'
import { Settings2, Sparkles, MonitorPlay, Puzzle } from 'lucide-react'
import type { ShellInfo } from '../shared/shell'
import type { ClaudeSettings } from '../shared/claude'
import { Settings as ConnectionForm } from './panels/claude/Settings'
import { settingsTabs } from './registry'
import { sendToAgent } from './agent'
import { VoiceLanguage } from './features/voice/VoiceLanguage'
import { VoiceMicrophone } from './features/voice/VoiceMicrophone'
import { CameraSetting } from './features/camera/CameraSetting'

export function useShellInfo() {
  const [info, setInfo] = useState<ShellInfo>()
  useEffect(() => {
    const api = window.slidewright
    function apply(next: ShellInfo) {
      document.documentElement.dataset.platform = next.platform
      document.documentElement.style.setProperty('--system-accent', next.accent)
      sendToAgent({ type: 'accent', color: next.accent })
      setInfo(next)
    }
    void api.shellInfo?.().then(apply)
    return api.on('shellChanged', apply)
  }, [])
  return [info, setInfo] as const
}

function FinderSetting() {
  const [installed, setInstalled] = useState<boolean | null>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const refresh = () => void window.slidewright.finderService().then(value => {
      if (active) setInstalled(value)
    }, e => { if (active) setError(String(e)) })
    refresh()
    window.addEventListener('focus', refresh)
    return () => { active = false; window.removeEventListener('focus', refresh) }
  }, [])
  async function change(enabled: boolean) {
    setBusy(true)
    setError('')
    try { setInstalled(await window.slidewright.finderService(enabled)) }
    catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setError(message.replace(/^Error invoking remote method 'sw:finderService': (?:Error: )?/, ''))
      setInstalled(await window.slidewright.finderService().catch(() => null))
    } finally { setBusy(false) }
  }
  return <><label><input type="checkbox" checked={installed === true} disabled={busy || installed == null}
    onChange={e => void change(e.target.checked)} />Show ‘Edit in Slidewright’ in Finder’s right-click menu</label>
    {installed === null && !error && <p>Available in the installed macOS app.</p>}
    {error && <p role="alert">{error}</p>}</>
}

function ClaudeConnection() {
  const [value, setValue] = useState<ClaudeSettings>()
  const [error, setError] = useState('')
  useEffect(() => { void window.slidewright.claudeSettings().then(setValue, e => setError(String(e))) }, [])
  return value ? <ConnectionForm value={value} saved={setValue} close={() => window.close()} /> :
    <p role="status">{error || 'Loading connection settings…'}</p>
}

function Plugins() {
  const [list, setList] = useState<Awaited<ReturnType<typeof window.slidewright.plugins>>>({ folders: [], plugins: [] })
  const [error, setError] = useState('')
  const update = (action?: 'add' | 'remove', path?: string) =>
    void window.slidewright.plugins?.(action, path).then(setList, e => setError(String(e)))
  useEffect(() => update(), [])
  return <><h2>Installed plug-ins</h2>
    <p>Dialect plug-ins run with full access to your files. Choose only installation folders you trust.</p>
    {list && !list.plugins.length && <p>No plug-ins installed.</p>}
    {list?.plugins.map(p => <p key={p.path}><strong>{p.names.join(', ') || 'Could not load plug-in'}</strong><br />{p.path}
      {p.error && <small role="alert">{p.error}</small>}</p>)}
    {list?.folders.map(path => <button key={path} onClick={() => update('remove', path)}>Remove {path}</button>)}
    <button onClick={() => update('add')}>Add trusted folder…</button>{error && <p role="alert">{error}</p>}</>
}

export function SettingsWindow() {
  const [tab, setTab] = useState(decodeURIComponent(location.hash.slice('#settings/'.length)) || 'General')
  const [info, setInfo] = useShellInfo()
  const [error, setError] = useState('')
  useEffect(() => window.slidewright.on('settingsTab', setTab), [])
  const Extra = settingsTabs[tab]
  const icons = [Settings2, Sparkles, MonitorPlay, Puzzle]
  const tabs = [...new Set(['General','Claude','Presenting','Plug-ins', ...Object.keys(settingsTabs)])]
  function update(work: Promise<ShellInfo>) { setError(''); void work.then(setInfo, e => setError(String(e))) }
  return <main className="settings-window"><div role="tablist" aria-label="Settings tabs">{tabs.map((label, index) => {
    const Icon = icons[index] ?? Puzzle
    return <button key={label} role="tab" aria-selected={label === tab} onClick={() => setTab(label)}><Icon size={20} />{label}</button>
  })}</div><section role="tabpanel" aria-label={tab}>
    {Extra ? <Extra /> : tab === 'General' && info ? <>
      <h2>General</h2>
      <label>Appearance<select value={info.appearance} onChange={e => update(window.slidewright.appearance(e.target.value as ShellInfo['appearance']))}>
        <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
      <label><input type="checkbox" checked={info.reopenDecks} onChange={e => update(window.slidewright.reopenDecks(e.target.checked))} />Reopen decks from last time</label>
      <label><input type="checkbox" checked={info.checkUpdates} onChange={e => update(window.slidewright.checkUpdates(e.target.checked))} />Check for new versions once a day</label>
      {info.platform === 'darwin' && <FinderSetting />}
      <VoiceLanguage />
      <VoiceMicrophone />
      <CameraSetting />
      <div className="folder-setting"><span>New deck folder</span><small>{info.newDeckFolder}</small>
        <button onClick={() => update(window.slidewright.chooseDeckFolder())}>Choose folder…</button></div>
    </> : tab === 'Claude' ? <ClaudeConnection /> : tab === 'Plug-ins' ? <Plugins /> : null}
    {error && <p role="alert">{error}</p>}
  </section></main>
}
