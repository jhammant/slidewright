import { useEffect, useState } from 'react'
import { saveUiValue } from '../../../shared/ui-storage'
import { localeKey } from './store'

const name = (tag: string) => new Intl.DisplayNames(undefined, { type: 'language' }).of(tag) ?? tag

/** Settings > General. Hidden where this Mac cannot transcribe speech. */
export function VoiceLanguage() {
  const [locales, setLocales] = useState<{ supported: string[]; default: string }>()
  const [value, setValue] = useState(() => localStorage.getItem(localeKey) ?? '')
  useEffect(() => {
    let active = true
    void (async () => {
      const api = window.slidewright
      if (!api.voiceAvailability || !(await api.voiceAvailability()).available) return
      const result = await api.voiceLocales()
      if (active && 'supported' in result && result.supported.length) setLocales(result)
    })().catch(() => {})
    return () => { active = false }
  }, [])
  if (!locales) return null
  return <label>Voice review language<select value={value || locales.default} onChange={e => {
    const next = e.target.value === locales.default ? null : e.target.value
    saveUiValue(localeKey, next)
    setValue(next ?? '')
  }}>{locales.supported.map(tag => <option key={tag} value={tag}>{name(tag)}</option>)}</select></label>
}
