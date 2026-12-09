import type { ToAgent } from '../shared/agent-protocol'

let send: ((message: ToAgent) => void) | undefined

export function connectAgent(transport: (message: ToAgent) => void) {
  send = transport
  return () => { if (send === transport) send = undefined }
}

export function sendToAgent(message: ToAgent) { send?.(message) }
