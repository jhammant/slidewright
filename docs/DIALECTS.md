# Editing another HTML deck format

A dialect lets the desktop editor change a deck in place and preview it with the author's runtime. Open the deck folder, or choose its `index.html`. Detection tries installed dialects in descending priority. Equal priorities keep registration order. Slidewright has priority 0 and reveal.js has priority −1, so a folder containing a native deck and a generated Reveal page opens the native source.

## Installation and trust

Put an ES module at `<userData>/dialects/<installation>/index.mjs`, or use Settings → Plug-ins → Add trusted folder to choose the directory containing `index.mjs`. Its default export is one dialect or an array. Give each dialect a unique lowercase id. Settings lists the installation path, dialect names and loading errors. A new installation participates the next time a deck opens. Restart the app after changing an installed module to clear Node's module cache.

**Installing a dialect grants its code full main-process access under your account.** Review the module and its imports before trusting the folder. The loader searches the profile and explicitly configured installations. It excludes open and recent deck folders, checks installation paths for links and rejects installations inside recognized decks. Opening a deck never grants its local JavaScript plug-in privileges.

The page returned by the plug-in runs in a sandboxed Chromium frame on its own `deck://` origin. The editor validates the frame and origin for messages. A page can load local assets or ask the trusted dialect for a specific shared asset through `resolve`. Implement an explicit mapping for shared resources. Returning an arbitrary file for a URL supplied by the page would give the page access to that file. A dialect can declare HTTPS origins for its linked scripts, styles, fonts and media.

## Public API

The declarations live in `apps/desktop/src/shared/dialect.ts`. `DeckFiles`, `DeckManifest`, `DeckRoute` and `LintIssue` come from `@slidewright/core`.

```ts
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
  page(mode: 'edit' | 'present' | 'print', ctx: { source: string; baseUrl: string; runtimeUrl: string }): Promise<string>
  /** Exact HTTPS origins needed by linked scripts, styles or media. Each requires approval when the deck opens. */
  resourceOrigins?: string[]
  /** Rewrite a slide for display only. */
  previewHtml?(slideHtml: string): string
  /** Fallback for missing relative resources. Only trusted plug-ins may return external files. */
  resolve?(urlPath: string): Promise<{ file: string } | { body: Uint8Array | string; type: string } | undefined>
  notes?: { format: 'html' | 'text'; location?: string; read(slideId: string, source: string): Promise<string>; write?(slideId: string, value: string): Promise<void> }
  /** Opt in to named routes and slide links. See "Routes and links" below. */
  routes?: { read(): Promise<DeckRoute[]>; write(routes: DeckRoute[]): Promise<void> }
  setTitle?(title: string): Promise<void>
  lint?(source: string): Promise<LintIssue[]>
  /** route names a cut to open on. A dialect that supplies routes should honour it. */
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
```

## Implementing a dialect

1. In `detect`, inspect a cheap structural marker using `dir.exists` or `dir.read`. In `open`, read the title, design dimensions in CSS pixels and any metadata needed for the adapter. The path hint identifies the directory being opened. Working copies receive their own directory.
2. Return a canonical fragment from `slides.read`. Each top-level `section.slide` needs a unique `data-id` matching `[a-z][a-z0-9-]*`. Preserve the child structure, including author-owned wrapper elements. Core addresses an element by `data-k` when available and by its element-child indexes otherwise. Whitespace and comments do not count as children.
3. In `slides.write`, map the fragment back to the original file ranges. Preserve the surrounding page, scripts, unknown attributes, comments and untouched whitespace. Use the supplied `DeckFiles.write` for every write, including notes and title edits. The session stages changes, records the original physical bytes for undo, checks for intervening disk edits and saves by atomic rename. It can open an adapter against an in-memory transaction, a live folder or a Claude working copy. Read the current bytes when composing successive writes.
4. Put the primary slide file first in `slides.watch`, followed by metadata, external notes and other files the dialect reads. The session can refresh its page when a sidecar changes. `copyFiles` lists the complete portable working set, including the runtime, styles, fonts and media. Omit it when copying cannot reproduce the deck. Claude editing, rendering and translate-as-copy use that inventory. Describe it always creates a native deck.
5. Assemble `page` from `ctx.source`, which can be newer than the saved files. Resolve deck-relative URLs against `ctx.baseUrl`. It points at a private URL prefix during Claude review. A runtime or shim may use `ctx.runtimeUrl` for the bundled player.
6. Use `preview: 'reload'` for runtimes that recreate slide DOM. The editor keeps the previous iframe while loading the replacement and restores the slide, step and selection. With `'patch'`, the editor can replace and reorder direct slide children and call `refresh()`. Optional `previewHtml` rewrites just the displayed patch. Source operations and Claude continue to see the original fragment.
7. Set `contentRoot` to restrict hit testing to one source subtree and `runtimeNodes` to exclude injected chrome and its descendants. The source wrapper keeps its index. Runtime-only siblings contribute no indexes. Set `move: 'left-top'` for positioned elements whose offsets are CSS coordinates. Dragging and resizing use design pixels. The inspector protects positions already present when the session opened.
8. Use `steps: 'readonly'` for scripted builds. The runtime supplies the active count. Supply `stepInfo` to make counts available before rendering and to allow attribute editing on individual slides. A count of two means arrival plus two advances. Set `stepsValidFrom: 0` when the source uses an explicit zero for arrival.
9. `notes.format` selects HTML paragraphs and lists or literal plain text. A reader without a writer makes the field read-only. Set `notes.location` to tell the author where to make changes. The Presenter also respects the format. Supply `exportHtml` only when the dialect can produce a shareable single file.
10. Supply `routes` to give the deck named cuts and slide links. Without it the editor shows no route controls, no **Link to slide…**, no route in Export or the Presenter, and no **Make a shorter cut…**. With it all of them work as they do for a native deck (see [Presenting](PRESENTING.md#choose-a-cut-of-the-talk)):
    - `read` returns the routes in menu order, each `{ id, title, targetMinutes? }` with the rules of `deck.json`: a unique slide-style `id` (`[a-z][a-z0-9-]*`), a nonempty `title` and an optional positive `targetMinutes`. The session rejects a list that breaks them. Keep any other properties you return. They come back unchanged in `write`.
    - `write` receives the complete new list. Store it through the supplied `DeckFiles`, in a file listed in `slides.watch`, so that save, conflict detection and undo cover it. An absent `targetMinutes` means none. Change as few bytes as you can. A separate file such as `cuts.json` lets Claude's reviews show the route change apart from the slide edits.
    - Membership is not part of the list. A slide left out of a route carries `data-exclude-routes="id id"` on its top-level `section.slide` in the fragment `slides.read` returns and `slides.write` receives. Links are ordinary anchors in that fragment (FORMAT.md section 3.4). Core edits both, including the cleanup when a route is deleted, so `slides.write` must keep those attributes.
    - Opting in is a promise that `page` implements the routes part of the runtime contract below, in every mode.

## Runtime contract

The complete contract is in [the format specification, section 5](FORMAT.md#5-the-assembled-page-and-the-runtime-contract).

```ts
interface DeckRuntime {
  readonly count: number
  readonly current: { id: string; index: number; step: number; steps: number }
  goto(target: string | number, step?: number | 'end'): void
  next(): void
  prev(): void
  setMode(mode: 'present' | 'edit' | 'print'): void
  refresh(): void
}
```

Expose this object as `window.deck`. For asynchronous initialization, set `window.deckReady` to a promise that resolves when navigation works. The page must scale the stage to fit its viewport. Use `main.deck` or mark the parent of the rendered horizontal sections with `data-deck-stage`. Each rendered section carries its editor id and the `slide` class.

Use zero-based indexes and step zero for arrival. Mark the current group with `data-active`, expose its step in `data-step` and number visible slides with `data-n`. Update cue visibility when navigating. Dispatch bubbling `deck:slide` events with `{ id, index }` and `deck:step` events with `{ id, step, steps, direction }`. Stage listens for changes the author's runtime initiates. Presenter can also drive that runtime by id. Honor the initial mode and slide/step hash, keep hidden slides reachable in edit mode, and skip them when presenting.

### Routes and links

A dialect that supplies `routes` must also give `window.deck` these members. The bundled runtime implements all of them.
Read routes, membership and links from the page itself: the route list from data the page embeds, membership from
`data-exclude-routes` on each section and links from anchors.

```ts
interface DeckRoutes {
  readonly route: string                                   // current route id, '' for All slides
  readonly routes: { id: string; title: string; targetMinutes?: number }[]  // copies, in menu order
  readonly backTarget: string | undefined                  // id of the slide at the top of the return stack
  readonly jumpHistory: { id: string; step: number }[]     // copy of the return stack, oldest caller first
  setRoute(id: string): void
  jump(id: string, step?: number): void
  back(): void
  restorePosition(id: string, step: number, history: { id: string; step: number }[]): void
}
```

- **On the route.** A slide is on the current route when it has no `data-hidden` and, unless the route is `''`, its `data-exclude-routes` tokens do not include the route id. A hidden slide is on no route, including All slides. `count` is the number of slides on the route. Number them 1, 2, 3 … in source order with `data-n`, and remove `data-n` from the rest. While a route is selected, mark every slide that is not on it with `data-off-route`. Remove the attribute when the route is `''`.
- **Indexes.** `current.index`, numeric `goto(index)` and the `index` of `deck:slide` count slides on the current route. A slide off the route has index −1. In present mode `goto(id)` moves only to a slide on the route. In edit mode it reaches any slide.
- **`setRoute(id)`** ignores an id that is not in `routes` and an id equal to the current route. Otherwise it changes the route, renumbers the slides and keeps the current slide and step on screen, even when the slide is now off the route. It dispatches bubbling `deck:route` on the stage element (`main.deck` or `[data-deck-stage]`) with detail `{ route }`. On `http:` and `https:` pages it also replaces the address so `?route=<id>` matches, and removes the parameter for `''`.
- **`jump(id, step = 0)`** moves to any slide in the page, including a hidden or off-route one, after pushing `{ id, step }` of the current position onto the return stack. It does nothing when the id is unknown or the target is the current position. `back()` pops the top entry and restores that slide at its saved step. It does nothing when the stack is empty. Each change to the stack, including the pop that `next()` makes below, dispatches bubbling `deck:history` on the stage element with no detail. Jumps nest.
- **`backTarget`** is the id at the top of the stack, or `undefined` when it is empty. `jumpHistory` returns a fresh array.
- **`restorePosition(id, step, history)`** replaces the stack with the entries of `history` whose slide exists, clamping each step to that slide's builds, then shows `id` at `step` and dispatches `deck:history`. The Stage calls it after a reload to put back a detour.
- **Next and Prev.** On a slide on the route, `next()` plays the slide's remaining builds and then moves to the next slide on the route. On a slide off the route with a caller on the stack, `next()` pops the caller and moves to the first slide on the route after the caller in source order. When none follows, it restores the caller at its saved step. Without a caller (a talk started on an omitted slide), `next()` moves to the first slide on the route after the current one in source order. `prev()` steps back through builds, then to the last build of the previous slide on the route in source order.
- **Links in present mode.** A click on an `a[href]` inside the current slide is handled, and its default prevented, when the anchor has a `data-route` attribute (`setRoute` with its value, empty for All slides), when `href` is `#@back` (`back()`), or when `href` is `#<slide-id>` or `#<slide-id>/<step>` for a slide in the page (`jump`). Other anchors behave normally. Backspace calls `back()` when the stack is not empty.
- **`?route=<id>`.** At load, a known id in the query selects that route before the first slide is shown. An unknown or missing id means All slides. Honour it in every mode: in present mode it sets the order, in edit mode it sets numbering and `count` while `goto(id)` still reaches every slide, and in print mode it lays out only the slides on that route, one per page with all builds shown. A start hash `#<id>` or `#<id>/<step>` picks the first slide shown when that slide is on the route, or any slide in edit mode. Otherwise the page starts on the route's first slide. The desktop app loads `?mode=present&control=stage&route=<id>` for the Stage, and `?mode=edit&route=<id>` to capture PDF and PNG pages of a route. For a single-file export, `exportHtml({ route })` should open on that route when the address has no `?route=`.

Edit mode gives control of navigation to the editor. The editor shows each slide whole by default, as PowerPoint's Normal view does: it sets `data-steps="all"` on the document element and calls `goto(id, 'end')`. A runtime that builds steps by script should go to the slide's last step for `'end'`, and keep showing every build while `data-steps="all"` is set. Thumbnails, Claude's renders and comparison pages (`?mode=edit&steps=all`, which arrives with the attribute already set) use the same view. When someone previews a step, the editor removes the attribute and calls `goto(id, step)`. Present mode enables the author's navigation. Print mode lays out visible slides for paper. Desktop PDF and PNG exports for foreign decks capture their rendered states in a sandboxed window, including scripted builds. The resulting PDF slide pages are images. Notes pages contain text.

## Minimal installation

This example edits `cards.html`, a fragment of canonical sections, and uses the bundled runtime. Save the module as `index.mjs` in a trusted installation folder.

```javascript
export default {
  id: 'cards',
  name: 'Cards',
  priority: 5,
  async detect(dir) {
    return dir.exists('cards.html')
  },
  async open(dir) {
    return {
      title: 'Cards',
      size: { width: 1280, height: 720 },
      slides: {
        watch: ['cards.html'],
        read: () => dir.read('cards.html'),
        write: source => dir.write('cards.html', source)
      },
      capabilities: { preview: 'patch', move: 'translate', steps: 'attributes' },
      async page(mode, { source, baseUrl, runtimeUrl }) {
        return `<!doctype html><html data-mode="${mode}"><head>
          <base href="${baseUrl}"><link rel="stylesheet" href="${runtimeUrl}runtime.css">
          <title>Cards</title></head><body>
          <main class="deck" data-width="1280" data-height="720">${source}</main>
          <script src="${runtimeUrl}runtime.js"></script></body></html>`
      }
    }
  }
}
```

## Worked example — routes in a plug-in

`apps/desktop/tests/fixtures/routes-plugin/index.mjs` is a complete, invented example. Its slides are a fragment in
`talk.html`, its cuts are a JSON array in `cuts.json`, and its page uses a small player of its own instead of the bundled
runtime. The adapter adds three things to an ordinary dialect:

```javascript
const readCuts = async files => await files.exists('cuts.json') ? JSON.parse(await files.read('cuts.json')) : []

// inside open(files):
slides: { read: () => files.read('talk.html'), write: source => files.write('talk.html', source), watch: ['talk.html', 'cuts.json'] },
routes: {
  read: () => readCuts(files),
  write: routes => files.write('cuts.json', JSON.stringify(routes, null, 2) + '\n')
},
async copyFiles() { return (await files.exists('cuts.json')) ? ['talk.html', 'cuts.json'] : ['talk.html'] },
```

`page` embeds the current list as `<script type="application/json" id="cuts">` so the player can expose `routes`, and
`exportHtml({ route })` puts `data-route="<id>"` on the stage as the player's default when the address names none. The
player in the same file implements every member above in about a hundred lines. `tests/dialect-routes-ui.test.tsx` runs
one script of Stage commands, link clicks and route switches against both that player and the bundled runtime and
expects the same reports, so a new player can be checked the same way.

## Worked example — reveal.js

The built-in adapter recognizes an `index.html` with a `.slides` container inside `.reveal`. It uses core's HTML parser to locate each direct section and its original character offsets. Reading adds the canonical class and synthesizes stable ids for anonymous slides in memory. Editing or moving such a slide persists its id. If Reveal uses a repeated or noncanonical `data-id`, the adapter preserves that value for the author’s scripts and persists a separate editor identity in `data-slidewright-id` when needed. Undo restores the original file, including quoting and the absence of an id. Reordering exchanges complete section ranges while leaving the document around them in place.

The page retains its configuration script and Reveal runtime. The shim expects the initialized runtime at `window.Reveal` and waits for Reveal readiness. Ordinary local script and stylesheet paths resolve inside the deck. HTTPS resources still require network access. The adapter reads numeric width and height from a literal `Reveal.initialize` configuration and otherwise uses Reveal's 960 × 700 design size. A computed configuration can supply different dimensions at runtime.

A vertical stack occupies one navigator tile. The sorter moves the entire stack. Steps visit each vertical member in order and advance through its fragments. Equal explicit fragment indexes share a click. Unindexed fragments use document order after the indexed groups. The bridge maps these states to `Reveal.slide(h, v, f)` and reports changes from `Reveal.getIndices()`. Fragment editing is read-only. The notes field edits the first member's `aside.notes` for a stack and the section's own notes for a flat slide.

Reveal uses reload preview and translate gestures. Print pages activate Reveal's `print-pdf` query before initialization. Single-file HTML sharing is available for self-contained input. Decks with linked runtime or media use PDF or PNG export, or can be shared as folders. The worked example copies statically referenced local resources for Claude. A deck that computes resource names in scripts needs a dialect that can enumerate those files.

The tests use a small, explicitly named Reveal API stand-in. The editor does not bundle reveal.js.
