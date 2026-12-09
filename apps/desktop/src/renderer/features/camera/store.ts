import { create } from 'zustand'
import { sendToAgent } from '../../agent'
import { saveUiValue } from '../../../shared/ui-storage'

const key = 'slidewright.camera'

/** The camera chosen in Settings > General, by name. Empty means the system default. */
export function savedCamera() { return localStorage.getItem(key) ?? '' }
export function saveCamera(name: string) { saveUiValue(key, name || null) }

/** Format > Camera > Show camera: the editor's canvas shows the live camera in camera elements. */
export const useCamera = create<{ show: boolean }>(() => ({ show: false }))

export function cameraMessage(show: boolean) {
  return { type: 'showCamera', value: show, ...(show && savedCamera() && { device: savedCamera() }) } as const
}

export function showCamera(show: boolean) {
  useCamera.setState({ show })
  sendToAgent(cameraMessage(show))
}
