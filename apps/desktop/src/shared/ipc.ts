import type { VoiceRequests, VoiceEvent } from './voice'
import type { HistoryRequests } from './history'
import type { RecentDeck, ShellInfo, MenuCommand, PopupItem } from './shell'
import type { PresentationPreferences, StartOptions } from './presentation'
import type { DeckManifest, ElementRef, LintIssue, Op, SlideInfo } from '@slidewright/core'
import type { GeometryCommit } from './agent-protocol'
import type { ExportFormat, ExportOptions, ExportResult } from './export'
import type { ClaudeEvent, ClaudeRequests } from './claude'
import type { BlockRequests } from './blocks'

export interface SlidePatch {
  order: string[]
  html: Record<string, string>
}

export interface DeckState {
  dialect?: Omit<import('./dialect').DialectDeck['capabilities'], 'newSlideTemplates'> & {
    id: string; name: string; editableSteps: string[]; positioned: string[]; rename: boolean; copy: boolean; templates: boolean
    exportHtml: boolean; notes?: 'text' | 'html'; notesLocation?: string; writeNotes: boolean
    /** The plug-in supplied DialectDeck.routes. */
    routes?: boolean
  }
  stylesheet?: { path: string; source: string | null }
  /** Display-only replacements. patch.html always holds editable source. */
  preview?: Record<string, string>
  id: string
  folder?: string
  revision: number
  reload: number
  manifest: DeckManifest
  slides: SlideInfo[]
  undo: string | null
  redo: string | null
  issues: LintIssue[]
  thumbs: Record<string, string>
  templates: { id: string; title: string; classes: string[] }[]
  patch: SlidePatch
}

export interface AppState {
  recent: RecentDeck[]
  deck: DeckState | null
}

export type Command = string

export type RouteEdit =
  | { type: 'save'; id?: string; title: string; targetMinutes?: number }
  | { type: 'delete' | 'duplicate'; id: string }
  | { type: 'exclude'; id: string; slides: string[]; exclude: boolean }

export interface Requests extends ClaudeRequests, HistoryRequests, BlockRequests, VoiceRequests {
  plugins(action?: 'add' | 'remove', path?: string): Promise<{ folders: string[]; plugins: { path: string; names: string[]; error?: string }[] }>
  finderService(enabled?: boolean): Promise<boolean | null>
  shellInfo(): Promise<ShellInfo>
  reopenDecks(value: boolean): Promise<ShellInfo>
  checkUpdates(value: boolean): Promise<ShellInfo>
  openUpdate(): Promise<void>
  appearance(value: ShellInfo['appearance']): Promise<ShellInfo>
  chooseDeckFolder(): Promise<ShellInfo>
  presentingPreferences(enabled?: boolean): Promise<PresentationPreferences>
  settings(tab?: string): Promise<void>
  menuState(commands: MenuCommand[]): Promise<void>
  nativeMenu(items: PopupItem[], point?: { x: number; y: number }): Promise<string | null>
  confirmDelete(label: string): Promise<boolean>
  shellCommand(id: string): Promise<void>
  editing(source: 'stage' | 'field' | 'styles', value: boolean): Promise<void>
  editsFinished(token: string, error?: string): Promise<void>
  state(): Promise<AppState>
  open(recent?: string): Promise<void>
  importDeck(): Promise<{ folder: string; pdf: boolean; issues: string[] } | null>
  cancelImport(): Promise<void>
  newDeck(): Promise<void>
  sample(): Promise<void>
  runtimeSteps(session: string, reload: number, slide: string, count: number): Promise<void>
  /** Set deck.json "travel": how present mode moves between slides. */
  setTravel(session: string, travel: 'cut' | 'fly'): Promise<void>
  applyDeckStyles(session: string, path: string, original: string | null, css: string): Promise<void>
  applySlideSource(session: string, slide: string, original: string, html: string): Promise<void>
  geometry(session: string, commit: GeometryCommit | GeometryCommit[], label?: string): Promise<ElementRef>
  image(session: string, slide: string, target: ElementRef | null, file?: { name: string; bytes: Uint8Array }): Promise<ElementRef | null>
  exportOptions(id: string): Promise<ExportOptions>
  chooseExportDestination(id: string, format: ExportFormat): Promise<string | null>
  runExport(id: string, options: ExportOptions, acknowledged?: string[]): Promise<ExportResult>
  revealExport(id: string): Promise<void>
  reveal(): Promise<void>
  apply(op: Op | Op[], label: string): Promise<string[]>
  editRoute(session: string, edit: RouteEdit): Promise<string>
  rename(title: string): Promise<void>
  setDeckFocus(session: string, on: boolean): Promise<void>
  undo(): Promise<void>
  redo(): Promise<void>
  insert(template: string, at: number): Promise<string[]>
  copy(ids: string[], elements?: ElementRef[]): Promise<void>
  paste(at: number, target?: { parent: ElementRef; index: number }): Promise<string[] | { elements: ElementRef[] }>
  present(sessionId: string, options: StartOptions): Promise<void>
  editText(action: 'cut' | 'copy' | 'paste' | 'selectAll' | 'delete'): Promise<void>
  copyId(id: string): Promise<void>
}

export type Events = {
  voiceEvent: VoiceEvent
  state: AppState
  slideClipboard: boolean
  recentsChanged: RecentDeck[]
  imported: NonNullable<Awaited<ReturnType<Requests['importDeck']>>>
  command: Command
  shellChanged: ShellInfo
  presentingChanged: PresentationPreferences
  settingsTab: string
  notice: string
  finishEdits: string
  importProgress: string | null
  exportProgress: { id: string; message: string }
  claudeEvent: { deckId: string; event: ClaudeEvent }
}
export interface DesktopAPI extends Requests {
  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void
}
declare global { interface Window { slidewright: DesktopAPI } }
