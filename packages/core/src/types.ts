/**
 * Public types for @slidewright/core. This file is the contract between the core library,
 * the desktop app and plug-ins. See docs/FORMAT.md for the deck format itself.
 */

/** A half-open range of character offsets into the slides.html source. */
export interface SourceRange {
  start: number
  end: number
}

/**
 * Points at one element inside a slide.
 * - `k` set: the element with that data-k in the slide.
 * - `path` set: element-child indexes walked from the slide's <section> (comments and text
 *   nodes are not counted). `[]` is the section itself.
 * When both are set, `k` wins.
 */
export interface ElementRef {
  slide: string
  k?: string
  path?: number[]
}

export interface SlideInfo {
  id: string
  /** Position in the file, 0-based, hidden slides included. */
  index: number
  /** data-title, else the text of the first h1/h2/h3, else the id. */
  title: string
  durationSeconds?: number
  excludedRoutes?: string[]
  hidden: boolean
  /** Classes other than "slide". */
  classes: string[]
  /** Largest data-s / data-s-end on the slide. 0 when it has no steps. */
  stepCount: number
  /** Inner HTML of <aside class="notes">, trimmed. Empty string when there are none. */
  notes: string
  /** The whole <section>...</section>, tags included. */
  range: SourceRange
  /** From the first attached comment to the section start. A blank line breaks attachment. */
  leading?: SourceRange
  /** 1-based line of the opening tag. */
  line: number
}

export interface ElementInfo {
  /** Always carries `path`; carries `k` too when the element has data-k. */
  ref: ElementRef
  tag: string
  k?: string
  /** data-s, when present. */
  step?: number
  /** data-s-end, when present. */
  stepEnd?: number
  fx?: string
  attrs: Record<string, string>
  /** Parsed inline style, property name to value, in source order. */
  style: Record<string, string>
  /** Text content with whitespace collapsed (first 200 characters). */
  text: string
  /** True when the element has no element children (its content is text only). */
  leaf: boolean
  range: SourceRange
  children: ElementInfo[]
}

export interface SlideTextRange {
  /** UTF-16 offsets in the selected element's decoded textContent. */
  start: number
  end: number
  text: string
}

export type Op =
  // slides
  | { type: 'moveSlide'; id: string; toIndex: number }
  | { type: 'duplicateSlide'; id: string; newId?: string }
  | { type: 'deleteSlide'; id: string }
  | { type: 'insertSlide'; html: string; atIndex: number }
  | { type: 'replaceSlide'; id: string; html: string }
  | { type: 'setSlideHidden'; id: string; hidden: boolean }
  | { type: 'setRouteExcluded'; id: string; route: string; exclude: boolean }
  | { type: 'setSlideAttr'; id: string; name: string; value: string | null }
  | { type: 'setSlideClasses'; id: string; classes: string[] }
  | { type: 'setNotes'; id: string; html: string }
  // elements
  | { type: 'setSlideLink'; ref: ElementRef; target: string | null; textRange?: SlideTextRange }
  | { type: 'setText'; ref: ElementRef; text: string }
  | { type: 'setInnerHtml'; ref: ElementRef; html: string }
  | { type: 'setAttr'; ref: ElementRef; name: string; value: string | null }
  | { type: 'setStyle'; ref: ElementRef; props: Record<string, string | null> }
  | { type: 'setStep'; ref: ElementRef; step: number | null; stepEnd?: number | null; fx?: string | null }
  | { type: 'removeElement'; ref: ElementRef }
  | { type: 'duplicateElement'; ref: ElementRef }
  | { type: 'insertElement'; parent: ElementRef; html: string; index: number }
  | { type: 'moveElement'; ref: ElementRef; parent: ElementRef; index: number }
  | { type: 'ensureKey'; ref: ElementRef }
  // steps
  /** `order[i]` is the old step number that becomes step i+1. Must be a permutation of 1..stepCount. */
  | { type: 'reorderSteps'; slide: string; order: number[] }

export type OpType = Op['type']

export type OpErrorCode =
  | 'unknown-slide'
  | 'unknown-element'
  | 'duplicate-id'
  | 'duplicate-key'
  | 'invalid-id'
  | 'invalid-html'
  | 'invalid-step'
  | 'out-of-range'
  | 'not-a-leaf'

export interface ApplyResult {
  /** The new document. The receiver is never changed. */
  doc: DeckDocLike
  /** Slides whose source text changed, was added or was removed. */
  touched: string[]
  /** Ids created by this op (duplicateSlide, insertSlide) or the key made by ensureKey / duplicateElement. */
  created?: { slideId?: string; k?: string }
}

/** The shape of DeckDoc, declared here so types.ts has no import cycle. */
export interface DeckDocLike {
  readonly source: string
  slides(): SlideInfo[]
  slide(id: string): SlideInfo | undefined
  /** The element tree of one slide. The notes <aside> is left out. */
  elements(slideId: string): ElementInfo[]
  element(ref: ElementRef): ElementInfo | undefined
  /** The exact source text of one slide's <section>. */
  slideHtml(id: string): string
  apply(op: Op): ApplyResult
}

export interface DeckRoute {
  id: string
  title: string
  targetMinutes?: number
}

export interface DeckManifest {
  routes?: DeckRoute[]
  format: string
  title: string
  size?: { width: number; height: number }
  theme?: string
  lang?: string
  loop?: boolean
  loopSeconds?: number
  /** How present mode moves between slides: "cut" (the default) or "fly" across a map of the route. */
  travel?: 'cut' | 'fly'
  /** "step" softens earlier click steps on every slide; a slide's data-focus overrides it. */
  focus?: 'step' | 'none'
  vars?: Record<string, string>
  /** Origins whose pages may play in iframe[data-embed], e.g. "https://demo.example.com". */
  embeds?: string[]
  [key: string]: unknown
}

export type LintSeverity = 'error' | 'warning'

export interface LintIssue {
  severity: LintSeverity
  /** Stable machine code, e.g. "duplicate-id", "bad-step", "missing-asset". */
  code: string
  message: string
  file: string
  line?: number
  slide?: string
}

/** File access for a deck folder. Paths are POSIX, relative to the deck folder. */
export interface DeckFiles {
  read(path: string): Promise<string>
  readBytes(path: string): Promise<Uint8Array>
  write(path: string, content: string): Promise<void>
  exists(path: string): Promise<boolean>
  /** Files (not folders) under `dir`, recursive, as deck-relative paths. */
  list(dir: string): Promise<string[]>
}

export interface AssembleOptions {
  route?: string
  mode?: 'present' | 'edit' | 'print' | 'scroll'
  /**
   * 'link': reference theme, runtime, deck.css, deck.js and assets by URL under `baseUrl`.
   * 'inline': put every stylesheet, script and local asset into the page (one self-contained file).
   */
  assets: 'link' | 'inline'
  /** For 'link': URL prefix that serves the deck folder. Default "./". */
  baseUrl?: string
  /** For 'link': URL prefix that serves the runtime and built-in themes. */
  runtimeUrl?: string
  /** Leave speaker notes out of the page. Default false. */
  stripNotes?: boolean
  /** Omit globally hidden slides in portable exports. */
  stripHidden?: boolean
}

/** Text of the files that are not part of the deck folder. Needed for assets: 'inline'. */
export interface AssembleResources {
  runtimeJs: string
  runtimeCss: string
  /** theme.css of the built-in default theme. */
  defaultThemeCss: string
}
