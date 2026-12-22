export interface RecentDeck {
  path: string
  title: string
  opened: number
  thumbnail?: string
}
/** A release newer than the running app, and its page on GitHub. */
export interface UpdateNotice {
  version: string
  url: string
}
export interface ShellInfo {
  version: string
  platform: string
  accent: string
  appearance: 'system' | 'dark' | 'light'
  reopenDecks: boolean
  checkUpdates: boolean
  update?: UpdateNotice
  newDeckFolder: string
}
export interface MenuCommand {
  id: string
  label: string
  menu?: string
  accelerator?: string
  enabled: boolean
  checked?: boolean
  toolbar?: boolean
  /** A shorter, sentence-case label for the toolbar button. */
  toolbarLabel?: string
  welcome?: boolean
}
export interface PopupItem {
  id: string
  label: string
  enabled?: boolean
  checked?: boolean
}
export const inspectorTabs = ['Format', 'Steps', 'Slide', 'Claude'] as const
