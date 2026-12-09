import type { DeckFiles, DeckManifest, DeckRoute, LintIssue } from '@slidewright/core'

/** Trusted main-process extension. Both probes receive a confined, deck-relative file API. */
export interface Dialect {
  id: string
  name: string
  /** Higher runs first. Slidewright has priority zero. Equal priorities retain registration order. */
  priority?: number
  detect(dir: DeckFiles, hint: { path: string }): Promise<boolean>
  open(dir: DeckFiles, hint: { path: string }): Promise<DialectDeck>
}

export interface DialectDeck {
  title: string
  size: { width: number; height: number }
  /** Editable deck-relative CSS file. Set only when the deck permits creating or editing it. */
  stylesheet?: string
  /** Optional native metadata, e.g. durationMinutes. */
  manifest?: DeckManifest
  /** All writes must use the supplied DeckFiles so save, conflict detection and undo are atomic per file.
   * read returns top-level section.slide elements with stable data-id values.
   * watch lists the source and metadata files that must be reread on external changes. */
  slides: { read(): Promise<string>; write(source: string): Promise<void>; watch: string[] }
  /** Assemble the current canonical section.slide fragment with the deck's own runtime and window.deck. */
  page(mode: 'edit' | 'present' | 'print' | 'scroll', ctx: { source: string; baseUrl: string; runtimeUrl: string }): Promise<string>
  /** HTTPS origins needed by linked scripts, styles or media in the sandboxed page. */
  resourceOrigins?: string[]
  /** Rewrite a slide for display only. */
  previewHtml?(slideHtml: string): string
  /** Fallback for missing relative resources. Only trusted plug-ins may return external files. */
  resolve?(urlPath: string): Promise<{ file: string } | { body: Uint8Array | string; type: string } | undefined>
  notes?: { format: 'html' | 'text'; location?: string; read(slideId: string, source: string): Promise<string>; write?(slideId: string, value: string): Promise<void> }
  /** Opt in to named routes and slide links. read returns the routes in menu order. write receives the complete list
   * and stores it through the supplied DeckFiles in a file listed in slides.watch. Membership stays data-exclude-routes
   * on each section.slide, so the page must implement the routes part of the window.deck contract. */
  routes?: { read(): Promise<DeckRoute[]>; write(routes: DeckRoute[]): Promise<void> }
  setTitle?(title: string): Promise<void>
  lint?(source: string): Promise<LintIssue[]>
  /** route names a cut to open on; a dialect that supplies routes should honour it. */
  exportHtml?(options: { stripNotes: boolean; present?: boolean; route?: string }): Promise<string>
  /** Complete portable inventory, relative to dir. Omit when working copies are unsupported. */
  copyFiles?(): Promise<string[]>
  /** Plain-text editing conventions for Claude. */
  claudeNotes?: string
  /** Optional per-slide override. count excludes the arrival state. */
  stepInfo?(slideId: string): Promise<{ count: number; editable: boolean }>
  capabilities: {
    /** Reload runtimes that rebuild slide content on navigation. */
    preview: 'patch' | 'reload'
    /** Gestures commit CSS translate offsets or positioned left/top coordinates, in design pixels. */
    move: 'translate' | 'left-top'
    /** Attribute steps use data-s/data-s-end. Scripted steps are navigable and read-only. */
    steps: 'attributes' | 'readonly'
    /** Editable subtree in the rendered slide. Paths retain source wrapper indexes. */
    contentRoot?: string
    /** Runtime-only subtrees omitted from hit testing and source paths. */
    runtimeNodes?: string[]
    newSlideTemplates?(): Promise<{ name: string; html: string }[]>
    /** Lowest authored data-s value. Zero means on arrival. Defaults to one. */
    stepsValidFrom?: 0 | 1
    /** A short limitation shown in the slide inspector. */
    description?: string
  }
}
