import type { ElementRef } from '@slidewright/core'
import { create } from 'zustand'

interface BlockSheets {
  /** Insert > Web Page… */
  embed: boolean
  /** Edit source for one block. */
  source: { ref: ElementRef; name: string } | null
}
export const useBlockSheets = create<BlockSheets>(() => ({ embed: false, source: null }))
