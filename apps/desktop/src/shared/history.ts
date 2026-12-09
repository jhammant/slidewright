export const versionReasons = {
  open: 'Opened', manual: 'Saved by you', interval: 'Every 5 minutes', close: 'Window closed',
  styles: 'Edited deck styles', claude: "Before Claude's changes", external: 'Before an outside change', restore: 'Before restoring'
} as const
export type VersionReason = keyof typeof versionReasons
export type SlideChange = 'changed' | 'added' | 'removed' | 'unchanged'
export interface VersionSlide { id: string; title: string; status: SlideChange }
export interface VersionInfo {
  id: string
  time: number
  reason: VersionReason
  name?: string
  slideCount: number
  summary: Record<Exclude<SlideChange, 'unchanged'>, number>
}
export interface HistoryRequests {
  historyClose(session: string): Promise<void>
  historyList(session: string): Promise<VersionInfo[]>
  historySlides(session: string, version: string): Promise<VersionSlide[]>
  historySave(session: string, name?: string): Promise<void>
  historyName(session: string, version: string, name: string): Promise<void>
  historyDelete(session: string, version: string): Promise<void>
  historyRestore(session: string, version: string, slide?: string): Promise<string[]>
}
