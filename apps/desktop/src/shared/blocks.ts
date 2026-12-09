import type { ElementRef, Op } from '@slidewright/core'

/** A remembered answer to "This deck wants to show pages from …". */
export interface EmbedDecision { folder: string; origin: string; allowed: boolean }

export interface BlockSource { script: string; style: string }

export interface BlockRequests {
  /** Ask about origins the deck declares but this computer has not answered. True when anything was answered. */
  allowEmbeds(session: string): Promise<boolean>
  insertEmbed(session: string, slide: string, url: string): Promise<ElementRef>
  blockSource(session: string, name: string): Promise<BlockSource>
  /** Apply ops and change blocks/<name>.js|css files as one undo. A null value removes the file. */
  applyBlockFiles(session: string, ops: Op[], label: string, files: Record<string, string | null>): Promise<void>
  /** Delete, and offer to remove block files that no slide uses any more, as one undo. */
  applyDelete(session: string, ops: Op[], label: string): Promise<void>
  embedPermissions(revoke?: { folder: string; origin: string }): Promise<EmbedDecision[]>
}

export const blockFile = /^blocks\/[a-z][a-z0-9-]*\.(?:js|css)$/
