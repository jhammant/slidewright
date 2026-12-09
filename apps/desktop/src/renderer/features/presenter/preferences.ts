import { saveUiValue } from '../../../shared/ui-storage'
import { useEffect, useState } from 'react'

const key = 'presenter.notesSize'
const readSize = () => Math.max(16, Math.min(44, 2 * Math.round((Number(localStorage.getItem(key)) || 24) / 2)))

export function useNotesSize() {
  const [size, setSize] = useState(readSize)
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === key) setSize(readSize()) }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  function update(size: number) {
    const value = Math.max(16, Math.min(44, size))
    saveUiValue(key, String(value))
    setSize(value)
  }
  return [size, update] as const
}
