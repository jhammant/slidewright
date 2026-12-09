import { useEffect, useRef, useState } from 'react'
import { perform } from '../commands'

export function TextField({ label, value, commit, className, allowEmpty }: {
  label: string; value: string; commit: (text: string) => Promise<unknown>; className?: string; allowEmpty?: boolean
}) {
  const [draft, setDraft] = useState(value)
  const canceled = useRef(false)
  useEffect(() => setDraft(value), [value])
  return <input aria-label={label} className={className} value={draft} onChange={e => setDraft(e.target.value)}
    onBlur={() => {
      if (canceled.current) { canceled.current = false; return }
      if ((allowEmpty || draft.trim()) && draft !== value) perform(commit(draft))
      else setDraft(value)
    }}
    onKeyDown={e => {
      if (e.key === 'Escape') { canceled.current = true; setDraft(value); e.currentTarget.blur() }
      if (e.key === 'Enter') e.currentTarget.blur()
    }} />
}
