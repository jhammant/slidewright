/** Only the trusted editor UI shares these values across its isolated Chromium partitions. */
export function isUiKey(key: string) {
  return key === 'presenter.notesSize' || key === 'slidewright.claude.data-notice.v1' || key === 'slidewright.voice.locale' ||
    key === 'slidewright.voice.microphone' || key === 'slidewright.compare.mode' || key === 'slidewright.camera' ||
    key.startsWith('slidewright:source:') || key.startsWith('slidewright:styles:')
}

declare global {
  interface Window { saveUiValue?(key: string, value: string | null): void }
}

export function saveUiValue(key: string, value: string | null) {
  if (window.saveUiValue) window.saveUiValue(key, value)
  else if (value === null) localStorage.removeItem(key)
  else localStorage.setItem(key, value)
}
