# How the desktop app is put together

The app is Electron + React + TypeScript in `apps/desktop`, built with electron-vite. It edits
native decks and HTML decks opened by an installed dialect. Core edits a canonical fragment. Each dialect maps those edits to the original files and supplies the page and runtime. See [Writing a dialect](DIALECTS.md).

## Principles

1. **The files are the truth.** The app holds no private copy of a deck. The session stages edits against the dialect’s physical files and saves by atomic rename. A deck edited in the app, in a text editor and by a coding agent at the same time
   stays one deck.
2. **The deck runs in a box.** Deck pages (and their `deck.js`) load from their own origin in an
   iframe with no access to Node, the app or other decks. The editor never reaches into that
   page's DOM directly; it talks to a small script inside it.
3. **Preview according to the runtime.** Native decks patch changed slides. A dialect can request a page reload with slide, step and element selection restored.

## Processes

```text
main process                         renderer (React)                deck page (iframe)
------------------------------       -----------------------------   ---------------------------
DeckSession per open deck:           UI: navigator, stage, notes,    assembled page + runtime
  DeckDoc (current source)           inspector, panels               + editor agent script
  undo / redo stacks                 Zustand store mirrors session
  save queue (atomic writes)         state pushed from main
  file watcher (chokidar)                 |  window.slidewright (preload, typed IPC)
deck:// protocol handler                  |  postMessage  <------------->  editor agent
thumbnailer (hidden window)
menus, dialogs, export, Claude
```

### Main process (`src/main`)

- `DeckSession` detects the dialect, opens its file inventory, holds the current
  `DeckDoc`, applies ops, keeps undo and redo stacks of physical file revisions (with a label per entry), queues
  saves (write to a temp file, then rename), and watches the folder. A change on disk that the
  app did not make becomes an undoable "Changed outside Slidewright" entry and refreshes the
  preview (slide patches for `slides.html`; a full preview reload for CSS, JS, theme or manifest).
- On first change in a session it copies the original files named by the dialect’s watch list to
  `.slidewright/backup/<timestamp>/`.
- `deck://<session-id>/` protocol (privileged, standard, secure):
  - `/__page?mode=edit|present|print|scroll` returns the dialect’s assembled page, plus the
    editor agent when `mode=edit` or the control script for a managed Stage or Presenter preview;
  - `/__runtime/*` serves the files of `@slidewright/runtime`;
  - `/__editor/agent.js` serves the built editor agent;
  - other paths serve confined local files or resources explicitly resolved by the trusted dialect.
- Thumbnails: one hidden window per session loads the page in edit mode with all steps shown,
  visits each slide whose source hash changed, captures it, and stores a PNG under
  `.slidewright/thumbs/`. The renderer gets `thumb://` style URLs via the same protocol
  (`/__thumb/<slide-id>?v=<hash>`).
- IPC is one typed contract in `src/shared/ipc.ts` (channel names, request and response types),
  implemented with `ipcMain.handle` and exposed by the preload as `window.slidewright`.
  `contextIsolation` on, `sandbox` on, `nodeIntegration` off.

### Claude editing

Each document window owns its Claude conversation, working copies, render queue and selection bridge. Provider credentials and connection preferences belong to the application. Each chat snapshots the session into `.slidewright/ai/<id>/work/` and copies the deck’s local assets. The headless CLI resumes its session in this directory. The API backend streams Messages and executes the text editor and directory listing tools locally. The renderer receives normalized events, review data and thumbnail URLs. Scope PNGs and review thumbnails are rendered in sandboxed windows using `/__ai/<id>/__page` and the working copy’s own resources.

A proposal compares the starting snapshot with the linted working copy. Accept rechecks live bytes in the session queue, validates the selected combination, and applies core slide operations and file changes together. Undo and redo retain the previous session sources, including sidecars. Conflicts carry a fingerprint of the live version so a second external edit requires a fresh choice. Closing a conversation disposes its working copy. Terminal hand-off opens the guarded working copy. The user brings terminal changes back through the same check and review path.

Each Claude request owns a lazy hidden capture window. Checks on native decks patch changed slide elements and refresh the runtime. Resource changes, deck scripts and foreign runtimes load a fresh document in that window. Cancellation destroys the window immediately.

Both backends receive scoped slide renders. Whole-deck requests receive a labelled contact sheet. The API has a local `render_slides` tool. During a CLI turn, the app watches `shots/REQUEST` for newline-separated slide ids and publishes fresh PNGs and `shots/report.json` before removing the request. After an edit, the app checks slide identity, lint and rendered overflow, with up to two repair turns. Scope, image count and provider-reported tokens appear in the conversation.

Interactive blocks are part of the working copy: `blocks/*` is copied with the assets, shown in the review and accepted like other files. **Interactive block…** and **Change this block…** are scoped to one slide (the second to one block element) and use their own prompt templates. When a proposed slide contains `data-block`, the check also loads `/__ai/<id>/__page` with blocks live in the capture window, steps through the changed slides and reports `data-block-error`, console errors and policy violations as problems for the repair turns. The review shows such slides in a live frame as well as the still render.

Alternatives have independent conversations and working copies. Choosing one promotes its existing proposal. Reviews and likely questions use disposable copies. New-deck creation starts with a temporary session, an editable outline and per-slide renders. Only explicit acceptance creates the chosen deck folder. Template sources for these actions live under `main/features/claude/prompts/`.

### Renderer (`src/renderer`)

- A Zustand store holds what main last sent: manifest, `SlideInfo[]`, current slide, selection,
  undo/redo labels, lint issues, thumbnails versions.
- The renderer never edits the document itself. It calls `window.slidewright.apply(op, label)`
  and receives the new state plus a preview patch. Passing an array applies the whole batch to
  a working document before publishing one undo entry. Gesture commits resolve the target in
  the session queue and group key assignment with the final style. An image import groups the
  copied asset and its source reference in the same history entry.
- Layout: toolbar; left navigator (thumbnails; a full-window grid "sorter" view); centre stage
  (the iframe) with the notes editor below; right side panel with tabs (Slide, Format, Steps,
  Claude). Panels are registered in one list so features add a tab without touching the layout.
- Before and after pictures share one component (`components/Compare.tsx`): the Claude review, the
  three options, voice review proposals and version history. The After picture sits under the Before
  picture, which is clipped at a divider (`role="slider"`); a switch remembered in UI storage
  (`slidewright.compare.mode`) sets them side by side instead. **Open large** shows the same comparison
  at the stage's fitted size with live pages: the deck at its origin, a Claude working copy under
  `/__ai/<id>/` and history under `/__history/<version>/`. A native deck's review opens them at the
  slide's last click step, as its thumbnails show it.
- Live thumbnails (`features/thumbs/`): after the pointer rests on a thumbnail for 300 ms, one
  iframe loads `/__page?mode=present&control=glance&blocks=static#<id>` over it. `control=glance`
  injects the presentation control script (clicks and keys are held back, a black cover until the
  editor says where to go) and tells the runtime not to loop; step effects and deck animations run.
  The editor sends `jump` with the step under the pointer and removes the frame when the pointer
  leaves. **Preview Steps** plays the steps once at one per second from the page's ready message.

### Editor agent (`src/agent`, built as one classic script)

Runs inside the deck page in edit mode. It is the only code that touches the deck's DOM.

- Receives from the editor: `goto`, `patch` (ordered slide ids plus HTML for changed slides; it
  swaps those `<section>` elements and calls `deck.refresh()`), `select`, `beginTextEdit`,
  `showAllSteps`, `previewStyle` (temporary inline styles while a control is being dragged).
- Sends to the editor: `ready`, `hover` and `select` (an `ElementRef`, the element's rectangle
  in stage coordinates, tag, text, whether it is a text leaf or an image, and the computed type
  and colour styles the inspector shows), `textCommit`, `moveCommit` / `resizeCommit`,
  `contextMenu`, and key presses the editor owns (undo, redo, delete, arrows, escape).
- Draws the selection box and handles in its own layer outside `main.deck`, so nothing is ever
  added inside a slide.
- Computes an `ElementRef` from a DOM element as: the slide's `data-id`, the chain of
  element-child indexes from the `<section>`, and `data-k` when present. This matches how `core`
  addresses elements because browsers and parse5 build the same tree.

Messages are a typed union in `src/shared/agent-protocol.ts`, sent with `postMessage` and
checked against the expected origin on both sides.

## Where features live

```text
apps/desktop/src/
  shared/        ipc.ts, agent-protocol.ts (types only, imported by all three sides)
  main/          index.ts, session.ts, protocol.ts, thumbs.ts, menu.ts, features/<name>/
  preload/       index.ts
  agent/         index.ts (editor agent)
  renderer/      App.tsx, store.ts, components/, panels/<name>/, features/<name>/
```

A feature (export, Claude, importers) owns a folder under `main/features/` and, when it has UI,
one under `renderer/panels/` or `renderer/features/`, and registers its IPC handlers and its
panel in one line each.

## Presentation windows

Each document owns its Stage and Presenter through `src/main/features/present/`. A shared service routes verified Presenter and Stage messages and ends the previous presentation before another document starts. The Stage is a
sandboxed deck page with a narrow preload for reporting runtime positions and receiving page
commands. The protected Presenter uses a separate IPC interface and two noninteractive deck
iframes. Only controlled pages receive `/__present/control.js`. The script uses the public
runtime API, patches changed slide sections and keeps annotations outside the deck. Resource
changes reload the pages at their retained position. Rehearsal runs the same navigation model
with the Presenter’s current preview as its only stage. In a loop the Stage runtime owns the timer and sends the usual slide and step reports. During Morph it reports the destination as soon as navigation starts. Controlled previews disable the playback clock and visual effects.

With `"travel": "fly"` the Stage page shows the route as one map (FORMAT.md section 5). The Stage URL carries `travel` so the Presenter’s **Fly across the map** switch survives reloads, and the control script relays the player’s `deck:map` event so main knows when the map is open: Escape on the Stage then closes the map instead of leaving full screen, and **View → Map** (enabled for whichever window has focus while presenting) toggles it. In the editor, **View → Map** loads `/__page?mode=present&control=map&blocks=static` over the stage; the same control script opens the player’s map and posts the slide it closes on, which the renderer selects.

Interactive blocks run on the Stage and in the Presenter’s current preview (`?blocks=live`); the next preview stays still. The control script reports `deck:block-state` events, and main validates them (slide/key id, JSON of 4 KB or less) before relaying them to the other window, which applies them with `deck.setBlockState` without echoing. The current preview reports block rectangles so the pointing layer can leave holes over them. On a slide with a lens layer, hovering over the current preview sends the pointer as fractions of the slide, at most every 40 ms, to the preview itself and through main (which checks both values lie in 0 to 1) to the Stage, which calls `deck.setLens`; leaving the preview or the slide sends `null`.

Ink is drawn by the runtime in the Stage or, for the Presenter's pen, in the current preview through `deck.ink.pointer`. Each page's control script reports `deck:ink` changes. Main checks them (`shared/ink.ts`: well-formed ids, at most 2,000 points per stroke and 2,000 strokes per talk), keeps the talk's strokes and relays each change to the other window without echoing it. A reloaded Stage or Presenter gets every stroke back. Main also owns the pen and colour, reported by the Stage's keys or set by the Presenter and the Present menu, and ends the strokes with the presentation. Main also handles Page Down, Page Up and Escape for the Stage while a web embed has focus, because those keys never reach the deck page.

Web embeds are granted per deck folder and origin in `embeds.json` in user data (`features/embeds/`). For a native deck, the protocol adds to `frame-src` only the origins that deck.json lists and the user allowed; a deck with no granted origins gets the unchanged policy. The window’s frame navigation guard admits `about:srcdoc` and allowed embeds only, and `connect-src` and `script-src` never change.

The native Stage reports its route, slide id, build and jump origin. The Presenter uses the
route index for the counter and the full slide catalogue for detours and notes. Route choices
in the editor belong to the document window. Route definitions and slide exclusions belong
to the deck and participate in the same file history as other source edits.

### Camera and recorded talks

The runtime turns camera elements into live pictures in present mode (`syncCameras` in
`runtime.js`); the editor's **Show camera** sets `data-cameras="live"` on the canvas page. Each
document partition answers permission requests through `features/present/media.ts`: a deck page
gets the camera only when its deck contains a camera element, and the microphone only in the Slides
window while it records. The app's own pages may list device names. Settings stores the chosen
camera's name in shared UI storage and main passes it to the Slides window as `?camera=`.

**Record Talk…** starts a presentation whose Slides window, and only that window, has Chromium's
`CanvasDrawElement` feature (HTML-in-canvas). Its URL carries `record=<width>x<height>`. The control
script (`src/agent/record.ts`) moves `main.deck` into a `<canvas layoutsubtree>` sized to the
recording, draws it every frame with `drawElementImage` (which ignores the deck's own fit transform,
so the picture is the design size scaled to the output) and fits the canvas to the window, so the
audience sees the same frames. `canvas.captureStream(30)` plus the microphone feed a `MediaRecorder`
writing fragmented MP4 (H.264 and AAC) with a key frame every second. The page hands each one-second
fragment to main through the Stage preload, and `features/present/record.ts` appends it to
`.slidewright/recordings/talk-<time>.mp4`. The state machine in `shared/recording.ts` follows the
page's reports. Stop and End wait up to three seconds for the last fragment, then the file is moved
where the user saves it. An interrupted recording stays in the folder, and opening the deck offers
it. Canvas children are not hit-tested, so slide content is not clickable on a recording Stage;
cross-origin frames (web embeds) are not painted by `drawElementImage`.

### Presentation links

The Presenter’s **Turn On** action creates a Node HTTP server owned by that presentation. It binds port zero on one selected private IPv4 Wi-Fi or Ethernet interface. The listener checks the numeric Host and port and the peer’s subnet on each request. Tests select IPv4 loopback with the desktop fixture switch. Turn Off, changing networks, destroying the presenting document and ending playback close the listener and its connections.

Each start generates independent 128-bit URL-safe secrets. The only resources are `GET /r/<token>`, `GET /a/<token>`, their respective `/events` streams and `POST /r/<token>/command`. The POST accepts a JSON object with `type` equal to `next`, `prev` or `blank` and uses the same command path as the Presenter. Both streams send an immediate JSON snapshot and subsequent Stage or Presenter updates. The remote snapshot contains the position, count, titles, plain-text notes, elapsed milliseconds, running and blank flags. The audience snapshot contains the selected route, public slide ID and build. A hidden slide sends an empty ID so the phone holds the last public slide.

Enabling audience access builds a notes-stripped single-file export from the current deck revision. Main removes notes and hidden sections from the exported markup, grants CSP nonces to the packaged scripts and adds the follow control. Source edits suspend the served copy until its replacement is ready. Revoking audience access closes its streams and rotates its token. The HTTP handlers serve prepared pages from memory. They never resolve a request path to a file. Responses disable caching and referrers. The pages restrict scripts by nonce, embedded media to data URLs and connections to their own origin. Commands have a 1 KiB body limit, the two roles share a 24-stream cap and slow clients reconnect with a fresh position.

## Desktop shell

Main registers one `DocumentWindow` per editor WebContents ID. A welcome window has no session. Opening resolves the folder’s real path, focuses an existing owner, reuses the initiating welcome window, or creates a document window. Finder, the CLI, recent documents, imports and newly created decks go through this rule. Target selection is serialized so overlapping requests for a folder produce one session.

Finder open-file events, startup arguments and second-instance requests use the same target resolver. Arguments and relative `SLIDEWRIGHT_OPEN` paths resolve against the launching process’s working directory. The resolver requires an absolute, NUL-free path and follows it to its real filesystem target. A folder opens as a deck. For `.html` and `.htm`, the nearest enclosing open deck takes precedence. Otherwise, installed dialects probe up to four parent directories starting with the file’s containing folder, stopping before the home directory or filesystem root. A recognized folder opens in its own editor. The editor matches the deck-relative HTML path against the dialect’s watch list. A single section with a known slide ID selects that slide. With zero or one section, a filename matching a slide ID is a fallback, except for `index` and `slides`. A loose HTML file shows a one-line File → Import hint. PowerPoint, PDF and Markdown files go to the File → Import handler with the source already chosen. Multiple launch targets run in order. Finder and File → Import share a per-window queue from the source picker through opening the result. Success, cancellation and failure all release the next request.

Each document owns a `DeckSession`, thumbnailer, history preview, Claude feature, presentation controller, pending edits and close operation. Typed IPC resolves the sender’s registered window and checks its main frame and editor origin. A window’s Chromium partition serves only its own deck and Claude draft. Its Stage, Presenter and hidden renderers use that partition. The PDF reader has a separate partition that serves the bundled PDF viewer. The shared Settings window receives preferences and connection requests. Trusted UI pages synchronize source drafts and shell preferences through the profile across partitions.

The renderer sends its command labels and enablement to its document window. Main builds the application menu from the active window’s cached commands. The active window is the focused editor; with no window of the app focused (another app is in front) it is the editor used most recently, so the Dock menu and `slidewright open` act on the right deck. While Settings, Stage or Presenter has focus there is no active window and document commands are disabled, so a shortcut typed there never edits a deck (`WindowRegistry.active`). Native context menus return to their initiating window. macOS maintains the Window menu from the native window titles. Recent documents and window bounds live in Electron user data. Recents use the first slide’s existing thumbnail.

When a window opens, the packaged app asks GitHub for the tag of the latest release if the General preference allows it and a day has passed since it last asked (`main/update-check.ts`). The time is saved before the request, so a failure also waits a day. If the preferences file exists but cannot be read, the check stays off for that run, so it neither overrides the user’s choice nor replaces the file with defaults. The notice links to a release page built from the checked tag, never to an address in the answer. Development runs and tests make no request.

Slide and element copies put the selection type, the selected HTML and the bytes of its referenced local assets on the system clipboard. Paste reserves asset filenames in the receiving deck and records the markup edits and newly created files together in its undo history.

A renderer feature can export a default `Contributions` object from `renderer/features/<name>/contributions.ts` or `.tsx`. The registry discovers it at build time. Set a command’s `menu` to `Present` or `Claude`, or set `welcome` or `toolbar` for a launcher or toolbar action. The Play split button and Present menu dispatch `presentStart`, `presentCurrent`, `presentLoop`, `presentScroll` and `rehearse` to the presentation controller. Cmd+K dispatches `claude` to the scoped prompt. A welcome action supplies an `enabled` function that permits a closed deck. A `settings` map supplies components keyed by tab name, including `Presenting` and `Plug-ins`.

Closing a document checks for a running Claude request and an unapplied styles draft, finishes focused edits, drains document writes and closes its auxiliary windows. Quit bounds its wait for in-flight opens, flushes UI drafts while the windows are available, then takes a snapshot of open folders and closes documents in turn. A refusal stops quit. After the last document closes, Quit attempts to save recents and the folder list for the next ordinary launch. Metadata write failures are logged and the app exits. Explicit opens, the test environment and the General preference can skip restoration. Per-folder bounds take precedence over a cascade from the focused document or the last used size.

Development loads the player, editor and presentation agents, Claude guard and tour from `out/resources`. The packaged app loads them from `Contents/Resources/slidewright`, outside the application ASAR.

## Speech helper

`slidewright-speech` runs Apple's on-device SpeechAnalyzer on macOS 26 or later. The helper holds audio and transcripts in memory. It writes protocol messages to stdout and never saves or uploads a recording or transcript. macOS manages the language models and may download a missing model. If the reservation limit blocks installation, the helper releases its other locale reservations and retries once. Only microphone capture needs a privacy prompt. [Apple’s speech permission guide](https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition)

`check` returns one object with `available` and, when unavailable, a reason of `needs-macos-26` or `unsupported-device`. `locales` returns BCP 47 tags in `supported`, `installed` and `default`. `devices` returns the audio inputs (built-in, USB, Bluetooth, virtual and Continuity microphones) as `devices: [{ id, name }]`, where `id` is the AVCaptureDevice unique ID, plus the `default` input's ID (empty when there is none). It needs neither macOS 26 nor microphone permission. Use `listen` for the default microphone or `file <audio-file>` for a recording. Both accept `--locale <tag>`. `listen --device <id>` captures from that microphone, or from the system default when it is not connected; `file` ignores `--device`.

| JSON-line event | Fields | Meaning |
| --- | --- | --- |
| `preparing` | `progress` | Model installation fraction, from 0 to 1. |
| `ready` | `locale, device?` | The selected transcriber is ready. When listening, `device` is the name of the microphone in use. |
| `started` | `at` | Unix epoch milliseconds at audio time zero. |
| `level` | `rms` | Microphone level from 0 to 1, about five updates per second. |
| `partial` | `text, start, end?` | Replaces the pending text. Word timings supply the start when available. The end is present only when the last text has a timing. |
| `final` | `text, start, end, words` | Commits the text and clears the partial. Each word carries its own `text, start, end`. |
| `paused`, `resumed` | — | Microphone input to the analyzer stopped or resumed. The timeline includes the pause. |
| `error` | `code, message` | Terminal failure with a nonzero exit status. |
| `stopped` | — | Last line on clean exit. Any remaining partial is emitted as a final first. |

Transcript and word text is trimmed. Audio offsets are seconds from audio time zero, rounded to milliseconds. A microphone that supplies no audio buffers within three seconds of startup produces `no-input`.

Send `pause`, `resume` or `stop` as individual stdin lines during listening. Closing stdin, SIGINT and SIGTERM also stop capture and drain results. The main-process wrapper in `features/voice/speech.ts` validates each event and bounds shutdown to three seconds.

The desktop build and macOS packaging scripts build the helper. An optional compile failure skips the helper and leaves typed notes available. To require a successful build, run `node apps/desktop/scripts/build-speech.mjs --require` from the repo root. Append `arm64 x64` for a universal binary. Development loads it from `apps/desktop/out/resources/speech/`, and packaged builds use `Contents/Resources/slidewright/speech/`. The wrapper reports a missing binary so the editor can fall back to typed notes. To test recognition with a local synthesized recording, build the helper and run `SLIDEWRIGHT_SPEECH_REAL=1 pnpm --filter @slidewright/desktop test tests/speech.test.ts`.

### Voice review data flow

The main process owns a review (`features/voice/review.ts`, one per document window, one listening
across the app). It starts the helper, adds each `final` to the session against one clock (seconds
after the review's `origin`; a helper's word times are shifted by its `started.at`), and saves the
session, debounced, to `voice-review/<sha256 of the deck folder>.json` in the user-data folder.
While the review is listening or paused, the renderer sends the agent `pointing`; a click in the deck
page then posts `pin` instead of selecting, and the renderer records it with the active slide and
step. Slide and step changes are recorded as visits. Badges are drawn in the agent's overlay from the
`pins` message, never in deck markup. `buildNotes` in `shared/voice-review.ts` is a pure function from
the session to notes. **Make these changes** sends the notes as `claudeAsk(…, 'voice-review')`; the
turn uses whole-deck scope plus a full-size render of each noted slide, and reads Claude's last lines
as one outcome per note (`Review.outcomes`). Pause stops the helper so the microphone is released,
and resume starts a fresh one on the same clock. Choosing another microphone while listening
(`voiceMicrophone`) does both in one serial step; while paused it only changes what Resume uses. The
renderer keeps the chosen microphone's ID and name in `slidewright.voice.microphone`, and the
review's state carries the name the helper reported in `ready`.

