import type { PresenterCommand } from '../../../shared/presentation'

export function presenterKey(key: string, digits: string, slides: readonly { id: string }[]) {
  let command: PresenterCommand | undefined
  if (/^\d$/.test(key)) return { digits: digits + key, handled: true, command }
  if (key === 'Enter' && digits) {
    const slide = slides[Number(digits) - 1]
    if (slide) command = { type: 'goto', id: slide.id }
  } else {
    switch (key.toLowerCase()) {
      case 'arrowright': case 'arrowdown': case ' ': case 'pagedown': case 'enter': command = { type: 'next' }; break
      case 'arrowleft': case 'arrowup': case 'pageup': case 'backspace': command = { type: 'prev' }; break
      case 'home': command = { type: 'first' }; break
      case 'end': command = { type: 'last' }; break
      case 'b': case '.': command = { type: 'blank' }; break
      case 'm': command = { type: 'map' }; break
      case 'escape': command = { type: 'end', confirm: true }; break
      default: return { digits: '', handled: false, command }
    }
  }
  return { digits: '', handled: true, command }
}
