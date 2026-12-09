import type { PdfPage } from 'slidewright/decks'

export type PdfRequest = { kind: 'open'; bytes: Uint8Array } | { kind: 'page'; number: number }
export type PdfReply = { kind: 'document'; totalPages: number; title?: string } | { kind: 'page'; page: PdfPage }
  | { kind: 'error'; reason: 'password' | 'empty' | 'damaged' }

export interface PdfBridge {
  listen(handler: (request: PdfRequest) => void): void
  reply(result: PdfReply): void
}
