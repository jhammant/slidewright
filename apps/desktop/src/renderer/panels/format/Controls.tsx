import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

export function Field({ label, children, reset }: { label: string; children: ReactNode; reset?: () => void }) {
  return <div className="format-field"><span>{label}</span><div>{children}
    {reset && <button className="reset" aria-label={'Reset ' + label.toLowerCase()} title={'Reset ' + label.toLowerCase()} onClick={reset}><RotateCcw size={13} /></button>}
  </div></div>
}

export function NumberInput({ label, value, unit, commit, preview, min, max, step = 1 }: {
  label: string; value: string; unit?: string; min?: number; max?: number; step?: number
  commit: (value: number) => void; preview?: (value: number | null) => void
}) {
  const number = parseFloat(value)
  const formatted = Number.isFinite(number) ? String(Math.round(number * 100) / 100) : ''
  const [draft, setDraft] = useState(formatted)
  const dirty = useRef(false)
  useEffect(() => { setDraft(formatted); dirty.current = false }, [formatted])
  function valid(raw: string) {
    const n = Number(raw)
    return raw !== '' && Number.isFinite(n) && (min === undefined || n >= min) && (max === undefined || n <= max)
  }
  return <input type="number" aria-label={label} title={unit ? label + ' (' + unit + ')' : label}
    placeholder={value} value={draft} min={min} max={max} step={step}
    onChange={e => { const raw = e.target.value; dirty.current = true; setDraft(raw); preview?.(valid(raw) ? Number(raw) : null) }}
    onBlur={() => {
      if (dirty.current && valid(draft) && draft !== formatted) commit(Number(draft))
      else { preview?.(null); setDraft(formatted) }
      dirty.current = false
    }} onKeyDown={e => {
      if (e.key === 'Escape') { dirty.current = false; e.currentTarget.blur() }
      if (e.key === 'Enter') e.currentTarget.blur()
    }} />
}

// The native colour input takes sRGB hex. Chromium supplies computed CSS colours as rgb()/rgba().
function hex(value: string) {
  const parts = value.match(/^rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/)
  return parts ? '#' + parts.slice(1, 4).map(n => Number(n).toString(16).padStart(2, '0')).join('') :
    /^#[\da-f]{6}$/i.test(value) ? value : '#000000'
}
export function Colour({ label, value, swatches, commit, preview }: {
  label: string; value: string; swatches: Record<string, string>; commit: (v: string) => void; preview: (v: string | null) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => { if (picker.current) picker.current.value = hex(value) }, [value])
  const commitRef = useRef(commit)
  commitRef.current = commit
  useEffect(() => {
    const input = picker.current!
    const change = () => commitRef.current(input.value)
    input.addEventListener('change', change)
    return () => input.removeEventListener('change', change)
  }, [])
  return <div className="colours">{value === 'Mixed' && <span>Mixed</span>}
    <input type="color" ref={picker} aria-label={label} title={value} defaultValue={hex(value)} onInput={e => preview(e.currentTarget.value)}
      onBlur={() => preview(null)} />
    {Object.entries(swatches).map(([name, color]) => <button key={name} className="swatch" title={name}
      aria-label={label + ' ' + name} style={{ background: color }} onClick={() => commit('var(' + name + ')')} />)}
  </div>
}

export function Opacity({ value, commit, preview }: {
  value: string; commit: (n: number) => void; preview: (n: number | null) => void
}) {
  const [draft, setDraft] = useState(value)
  const pending = useRef<string | null>(null)
  useEffect(() => { setDraft(value); pending.current = null }, [value])
  function finish() {
    if (pending.current !== null && pending.current !== value) commit(Number(pending.current))
    else preview(null)
    pending.current = null
  }
  return <div className="opacity"><input type="range" aria-label="Opacity" min="0" max="1" step=".01" value={draft === 'Mixed' ? '.5' : draft}
    onChange={e => { setDraft(e.target.value); pending.current = e.target.value; preview(Number(e.target.value)) }}
    onPointerUp={finish} onKeyUp={finish} onBlur={() => { if (pending.current !== null) finish() }}
    onPointerCancel={() => { pending.current = null; setDraft(value); preview(null) }}
    onKeyDown={e => {
      if (e.key === 'Escape') { pending.current = null; setDraft(value); preview(null) }
    }} /><output>{draft === 'Mixed' ? 'Mixed' : Math.round(Number(draft) * 100) + '%'}</output></div>
}
