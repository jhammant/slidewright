import { create } from 'zustand'

/** Present > Record Talk… opens the sheet. */
export const useRecordSheet = create<{ open: boolean }>(() => ({ open: false }))
