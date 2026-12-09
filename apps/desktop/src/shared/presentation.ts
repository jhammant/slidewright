import type { DeckRoute, SlideInfo } from '@slidewright/core'
import type { SlidePatch } from './ipc'
import type { RecordingSettings, RecordingStatus } from './recording'
import type { DeckInk, InkChange, InkCommand, InkMode, InkPageCommand, InkReport } from './ink'

export interface JumpOrigin { id: string; step: number }
export interface Position { slideId: string; index: number; step: number; steps: number }
export interface PresentationState extends Position {
  backTarget?: string
  jumpHistory?: JumpOrigin[]
  blank: boolean
  startedAt: number | null
  pausedAt: number | null
  pausedMs: number
}
export type Navigation = { type: 'next' | 'prev' | 'first' | 'last' } | { type: 'goto'; id: string; step?: number }
export type Action = Navigation | { type: 'blank' | 'pause' | 'reset' }
export type Mark = { type: 'mark'; tool: 'pointer'; phase: 'down' | 'move' | 'up'; x: number; y: number }
export type LinkAction = { type: 'link'; action: 'open' | 'stop' } |
  { type: 'link'; action: 'start'; address?: string } | { type: 'link'; action: 'audience'; enabled: boolean }
export interface LinkStatus {
  addresses: { name: string; address: string }[]
  address?: string
  remoteUrl?: string
  audienceEnabled: boolean
  audienceUrl?: string
  audienceReason?: string
  audienceError?: string
  count: number
}
type RouteCommand = { type: 'route'; id: string } | { type: 'back' }
export type Travel = 'cut' | 'fly'
/** Open or close the Stage's map of the talk; a missing `open` toggles it. */
type MapCommand = { type: 'map'; open?: boolean }
/** Small JSON published by an interactive block, relayed between the Presenter's preview and the Stage. */
export type BlockState = { type: 'blockState'; id: string; state: unknown }
/** The pointer over the Presenter's current preview, as fractions of the slide, drives a lens layer on the Stage. */
export type Lens = { type: 'lens'; point: { x: number; y: number } | null }
/** Record talk: main asks the Slides window to start, pause, resume or stop recording. */
export type RecordCommand = { type: 'record'; action: 'start'; microphone?: string } | { type: 'record'; action: 'pause' | 'resume' | 'stop' }
export type PresenterCommand = RouteCommand | LinkAction | Action | Mark | BlockState | Lens | { type: 'end'; confirm?: boolean } |
  { type: 'record'; action: 'pause' | 'resume' | 'stop' } |
  { type: 'protect'; enabled: boolean } | { type: 'fullscreen'; display: number } | MapCommand | { type: 'travel'; value: Travel } | InkCommand
export interface PresentationDeck {
  notesFormat?: 'html' | 'text'
  id: string
  title: string
  size: { width: number; height: number }
  route?: string
  routes?: DeckRoute[]
  catalogue?: Pick<SlideInfo, 'id' | 'stepCount' | 'title' | 'notes' | 'hidden' | 'excludedRoutes'>[]
  slides: Pick<SlideInfo, 'id' | 'stepCount' | 'title' | 'notes'>[]
  thumbs: Record<string, string>
  source: SlidePatch
  revision: number
  reload: number
}
export interface PresentationPreferences { protected: boolean; supported: boolean }
export interface ConsoleState {
  play: PresentationState
  supportsProtection: boolean
  protected: boolean
  rehearsal: boolean
  displays: { id: number; name: string }[]
  /** How the Stage moves between slides; absent for decks whose player has no map. */
  travel?: Travel
  /** The Stage shows the map of the talk. */
  map?: boolean
  recording?: RecordingStatus
}
export interface PresenterEvents { blockState: BlockState; link: LinkStatus; openLink: null; accent: string; deck: PresentationDeck; state: ConsoleState; thumbs: Record<string, string>; ink: InkChange; inkMode: InkMode }
export interface PresenterAPI {
  connect(): Promise<void>
  command(command: PresenterCommand): Promise<void>
  on<K extends keyof PresenterEvents>(name: K, fn: (data: PresenterEvents[K]) => void): () => void
}
export type PageCommand = RouteCommand | BlockState | Lens | MapCommand | { type: 'travel'; value: Travel } | RecordCommand | { type: 'release' } | { type: 'jump'; id: string; step?: number } | Mark | { type: 'next' | 'prev' } | { type: 'goto'; id: string; step: number } |
  { type: 'blank'; enabled: boolean } | { type: 'sync'; route?: string; source: SlidePatch; revision: number; position: Position & { jumpHistory?: JumpOrigin[] }; blank: boolean } | InkPageCommand
declare global { interface Window { deckReady?: Promise<void> } }
export interface DeckRuntime {
  readonly route?: string
  readonly jumpHistory?: JumpOrigin[]
  restorePosition?(id: string, step: number, history: JumpOrigin[]): void
  readonly backTarget?: string
  setRoute?(id: string): void
  jump?(id: string, step?: number): void
  back?(): void
  readonly count: number
  readonly current: { id: string; index: number; step: number; steps: number }
  goto(target: string | number, step?: number | 'end'): void
  next(): void
  prev(): void
  refresh(): void
  setMode(mode: 'present' | 'edit' | 'print' | 'scroll'): void
  /** Relay state published by the same interactive block in another window. */
  setBlockState?(id: string, state: unknown): void
  readonly travel?: Travel
  setTravel?(value: Travel): void
  readonly mapOpen?: boolean
  map?(open?: boolean): void
  /** Move a lens layer from another window. Null puts it away. */
  setLens?(point: { x: number; y: number } | null): void
  ink?: DeckInk
}
export type PageReport = { type: 'ready' } | BlockState | { type: 'embedFocus'; value: boolean } | { type: 'map'; open: boolean; id: string } |
  { type: 'recording'; event: 'started' | 'paused' | 'resumed' | 'stopped' } | { type: 'recording'; event: 'failed'; message: string } |
  { type: 'recordData'; bytes: Uint8Array } |
  { type: 'blocks'; rects: { x: number; y: number; width: number; height: number }[] } | { type: 'current'; revision: number; current: DeckRuntime['current']; route?: string; backTarget?: string; jumpHistory?: JumpOrigin[] } | InkReport
export interface StageAPI {
  on(fn: (message: PageCommand) => void): void
  report(message: PageReport): void
}
export interface StartOptions { route?: string; fromSlideId?: string; rehearse?: boolean; scroll?: boolean; loopSeconds?: number; record?: RecordingSettings }

declare global { interface Window { deck: DeckRuntime; presenter: PresenterAPI; stageControl?: StageAPI } }
