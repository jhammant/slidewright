import type { ElementRef, SlideTextRange } from '@slidewright/core'
import type { SlidePatch } from './ipc'

export interface Selection {
  linkText?: SlideTextRange
  members?: Selection[]
  ref: ElementRef
  slideRect?: { x: number; y: number; width: number; height: number }
  rect: { x: number; y: number; width: number; height: number }
  tag: string
  text: string
  leaf: boolean
  image: boolean
  editable: boolean
  inlineBox: boolean
  offset: { x: number; y: number }
  styles: Record<string, string>
  swatches: Record<string, string>
}

export interface Layer {
  ref: ElementRef
  name: string
  hidden: boolean
  locked: boolean
  children: Layer[]
}

/** A voice review pin, drawn as a numbered badge on its slide. */
export interface PinMark { n: number; slide: string; ref?: ElementRef; point: { x: number; y: number } }

export const forwardedPointers = ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'click', 'dblclick', 'contextmenu'] as const
export type ForwardedPointer = typeof forwardedPointers[number]

export type ToAgent =
  | { type: 'pointing'; value: boolean }
  | { type: 'pins'; pins: PinMark[]; focus?: number }
  | { type: 'selectAll' }
  | { type: 'nudge'; key: string; shift: boolean }
  | { type: 'selectRefs'; refs: ElementRef[]; toggle?: boolean; fromLayers?: boolean }
  | { type: 'formatText'; action: 'bold' | 'italic' | 'underline' }
  | { type: 'accent'; color: string }
  | { type: 'finishTextEdit'; token: number }
  /** 'end' shows the slide whole: its last step, for runtimes that build steps by script. */
  | { type: 'goto'; id: string; step: number | 'end' }
  | ({ type: 'patch' | 'source' } & SlidePatch)
  | { type: 'select'; ref: ElementRef | null }
  | { type: 'beginTextEdit'; ref: ElementRef }
  | { type: 'showAllSteps'; value: boolean }
  /** Run interactive blocks and web embeds on the canvas so the author can operate them. */
  | { type: 'tryBlocks'; value: boolean }
  /** Show the live camera in camera elements on the canvas, from the camera named in Settings when there is one. */
  | { type: 'showCamera'; value: boolean; device?: string }
  | { type: 'dimSteps'; value: boolean }
  | { type: 'highlight'; refs: ElementRef[] }
  | { type: 'dropTarget'; x: number; y: number; token: number }
  | { type: 'previewStyle'; ref: ElementRef; props: Record<string, string | null> }
  /** A pointer event the editor received for the preview (see renderer/stage-input), in the preview's coordinates. */
  | { type: 'pointer'; event: ForwardedPointer; x: number; y: number; pointer: number; button: number; buttons: number; detail: number;
      shift: boolean; alt: boolean; ctrl: boolean; meta: boolean }
  /** Measure the device-shaped box for an element (the agent answers with frameCommit). */
  | { type: 'frameShape'; ref: ElementRef; frame: string }

export type FromAgent =
  | { type: 'pin'; ref: ElementRef | null; tag?: string; label: string; point: { x: number; y: number } }
  | { type: 'unpin'; n: number }
  | { type: 'layers'; slide: string; root: ElementRef; layers: Layer[] }
  | { type: 'moveMany'; moves: Extract<GeometryCommit, { type: 'moveCommit' }>[] }
  | { type: 'ready' }
  | { type: 'runtimeError'; message: string }
  | { type: 'stepCount'; id: string; count: number }
  | { type: 'editing'; value: boolean }
  | { type: 'editFinished'; token: number }
  | { type: 'hover' | 'select'; selection: Selection | null; fromLayers?: boolean }
  | ({ type: 'textCommit'; ref: ElementRef } & ({ text: string } | { html: string }))
  | { type: 'contextMenu'; x: number; y: number; selection: Selection | null; fromLayers?: boolean }
  | { type: 'key'; key: string; mod: boolean; shift: boolean }
  | { type: 'fileDrag' }
  | { type: 'dropTarget'; ref: ElementRef | null; token: number }
  | { type: 'frameCommit'; ref: ElementRef; frame: string; width: number; height: number; offset: { x: number; y: number } }
  | GeometryCommit

export type GeometryCommit =
  | { type: 'moveCommit'; ref: ElementRef; inlineBox?: boolean; duplicate?: boolean; x: number; y: number }
  | { type: 'resizeCommit'; ref: ElementRef; inlineBox?: boolean; offset?: { x: number; y: number }; width: number; height: number }
