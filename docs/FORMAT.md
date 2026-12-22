# The Slidewright deck format (version 1)

A deck is a folder of plain web files. Any editor, any person and any coding agent can read
and change it, and git diffs stay small. Slidewright (the app) is one editor for this format;
nothing in the format depends on the app.

## 1. The folder

```text
my-deck/
  deck.json      manifest (required)
  slides.html    the slides, in order (required)
  deck.css       styles for this deck only (optional)
  deck.js        behaviour for this deck only (optional)
  assets/        images, video, fonts used by the deck (optional)
  blocks/        interactive blocks: <name>.js and an optional <name>.css (optional, see section 3.6)
  theme/         a theme kept with the deck (optional, see section 7)
```

The `.slidewright/` folder holds app-private data such as version history and thumbnails. It is safe to ignore in git or delete. Deleting it clears the local history and leaves the deck files intact.

## 2. deck.json

```json
{
  "format": "slidewright/1",
  "title": "Quarterly review",
  "size": { "width": 1920, "height": 1080 },
  "theme": "default",
  "lang": "en",
  "vars": { "customer": "Acme" },
  "routes": [{ "id": "brief", "title": "No demo", "targetMinutes": 25 }]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `format` | yes | Always `slidewright/1` for this version. |
| `title` | yes | The deck's name. Used for the window title, the `<title>` and export file names. |
| `size` | no | The slide's design size in CSS pixels. Default 1920 by 1080. Slides are laid out at this size and scaled to fit the screen or page. |
| `theme` | no | `"default"` (the built-in theme), or a path relative to the deck folder such as `"./theme"`. |
| `lang` | no | Language code for the `<html>` element. Default `en`. |
| `vars` | no | Named text values. See section 6. |
| `routes` | no | Named cuts in menu order. Each has a unique slide-style `id`, a nonempty `title` and optional positive `targetMinutes`. |
| `loop` | no | Set to `true` to start self-playing in present mode. Default `false`. |
| `embeds` | no | Origins whose pages may play in web embeds, such as `["https://demo.example.com"]`. Each entry is exactly an origin: `https://` with one host name (no wildcards, path or credentials), or `http://` on `localhost`, `127.0.0.1` or `[::1]`. See section 3.6. |
| `loopSeconds` | no | Positive seconds between advances, including click steps. Default 5. Saving an interval alone leaves playback manual. |
| `travel` | no | How present mode moves between slides: `"cut"` (the default) shows one slide after another; `"fly"` lays the route out as one map and moves a camera across it (section 5). |
| `focus` | no | `"step"` softens earlier click steps on every slide (section 3.3). A slide's `data-focus` overrides it. `"none"` or absent leaves them sharp. |

Unknown fields are kept untouched by tools.

## 3. slides.html

A fragment (no `<html>`, `<head>` or `<body>`): a flat sequence of slide elements, top to
bottom in presenting order. Comments and whitespace between slides are allowed and preserved.

```html
<section class="slide" data-id="intro" data-title="Why we are here">
  <h1 data-k="title">Why we are here</h1>
  <p data-k="lede">Three things changed this quarter.</p>
  <ul>
    <li data-s="1">Revenue passed plan</li>
    <li data-s="2">Churn halved</li>
    <li data-s="3">Two launches slipped</li>
  </ul>
  <img data-k="chart" src="assets/revenue.png" alt="Revenue by month">
  <aside class="notes">
    <p>Open with the revenue number. Pause before churn.</p>
  </aside>
</section>
```

### 3.1 The slide element

Each slide is a top-level `<section>` whose class list contains `slide`.

| Attribute | Required | Meaning |
| --- | --- | --- |
| `class="slide ..."` | yes | `slide` marks it as a slide. Other classes are for the theme (for example `dark`, `title`, `two-col`). |
| `data-id` | yes | Stable identity. Unique in the deck. Lowercase letters, digits and hyphens, starting with a letter. Does not change when the slide moves. |
| `data-title` | no | The slide's name in the sorter and outline. Tools fall back to the first heading's text. |
| `data-hidden` | no | Present (any value) means the slide is skipped when presenting and exporting. |
| `data-exclude-routes` | no | Whitespace-separated route ids that omit this slide. With no exclusions, every route includes the slide unless it has `data-hidden`. |
| `data-duration-seconds` | no | Positive planned speaking time for the slide. The editor totals timed slides on the chosen route. When this field is absent, a slide’s explicit loop interval times its build count plus one supplies its duration. |
| `data-morph` | no | Presence on the incoming slide enables Morph across its boundary with the preceding slide in source order (or the preceding included slide on a named route), in either direction. |
| `data-morph-ms` | no | Positive duration in milliseconds for that Morph. Default 400. |
| `data-loop-seconds` | no | Positive seconds per advance while looping on this slide. Fractions are allowed. |
| `data-focus` | no | `step` softens earlier click steps on this slide; `none` keeps them sharp even when deck.json `focus` is `"step"`. |

A slide's order is its position in the file. There are no slide numbers in the source; themes
show them with CSS counters or the runtime's `data-n` (section 5).

Only `<section class="slide">` elements, comments and whitespace may sit at the top level.

### 3.2 Elements and keys

Anything inside a slide is ordinary HTML. An element may carry `data-k`, a key that is unique
within its slide (letters, digits, hyphens). Keys give editors and agents a stable handle:
"change `intro/title`" keeps meaning the same element after the slide is rearranged. Editors
add a key the first time they change an element that has none. Keys carry no styling.
Ink drawn while presenting also sticks to the nearest keyed element, so keep keys on the
figures and diagrams a presenter may circle.

To author a Morph, duplicate a slide, keep the keys on the objects you rearrange, and add
`data-morph` to the duplicate. For example, these two sections move the same label on screen.

```html
<section class="slide" data-id="departure">
  <p data-k="marker">Landing</p>
</section>
<section class="slide" data-id="arrival" data-morph>
  <p data-k="marker" style="translate: 300px 80px; color: teal">Landing</p>
</section>
```

Morph matches visible content by key and interpolates its position, size, opacity, colour,
type size and corner radius. Changed text or proportions cross-fade, as do elements unique
to either slide. A key press during the movement lands immediately on the destination.
Its click steps then use their usual reveals. Morph requires adjacent slides in the selected
order. With All slides, an intervening hidden slide breaks adjacency. Static previews and
print captures show the destination immediately.

Two optional attributes are editor hints. Runtimes ignore both.

| Attribute | Editor behaviour |
| --- | --- |
| `data-group="id"` | Elements sharing the same nonempty group id within a slide are selected together. Grouping preserves the original parents, order and layout. |
| `data-locked` | Presence protects the element and its descendants from selection, movement and editing on the stage. Editors can expose it in a layers list for unlocking. |

The ordinary HTML `hidden` attribute hides an element in both the editor and the slide show, including print.

### 3.3 Click steps

An element with `data-s="N"` (N is a whole number, 1 or more) stays hidden until the
presenter's Nth click on that slide. Elements with no `data-s` are visible from the start.

- A slide's step count is the largest `data-s` or `data-s-end` on it. Zero means one click
  moves to the next slide.
- Several elements may share a step; they appear together.
- `data-s-end="M"` (M greater than N) hides the element again at step M.
- `data-fx` picks how it appears: `fade` (default), `rise`, `zoom` or `none`.
- When printing or exporting to PDF every step is shown (elements with `data-s-end` are shown
  too, unless they carry `data-print="hide"`).

For custom animation, the runtime fires a `deck:step` event on the slide element whenever its
step changes (section 5). `deck.js` can listen for it.

**Focus on the current step.** With `data-focus="step"` on a slide (or `"focus": "step"` in
deck.json), earlier steps soften when a later one arrives, so the eye stays on the point being
made: they fade to about half opacity with a 1.5px blur, eased over 250 ms. The newest step is
untouched, and so is a step that contains it. After the last step nothing changes, so the last
step stays the focus. Elements without `data-s` are never softened. With reduced motion the
softening is opacity only, without blur. The runtime marks softened steps with the class
`is-earlier`. Print, PDF, PNG, PowerPoint pictures, scroll view and thumbnails show every step sharp.

```html
<section class="slide" data-id="tides" data-focus="step">
  <ul>
    <li data-s="1">Low water at the gate</li>
    <li data-s="2">Slack water at the bend</li>
    <li data-s="3">High water at the landing</li>
  </ul>
</section>
```

### 3.4 Routes and slide links

Keep slides in source order. Mark an optional demo with `data-exclude-routes="brief keynote"`
to leave it out of those two cuts. A globally hidden slide can serve as an appendix.

```html
<a href="#conclusion">Skip to the conclusion</a>
<a href="#diagram/2">Show the completed diagram</a>
<a href="#@back">Return to the question</a>
<a href="#" data-route="brief">Continue without the demo</a>
```

In present mode a slide link can reach any slide in the page, including a hidden one.
Backspace or the return link restores the previous slide **and build**. Jumps can nest.
Next from an off-route detour resumes at the slide following its origin on the selected
route. When the origin has no successor, Next restores the origin and its saved build.
A route switch keeps the current slide on screen. An empty `data-route` selects
All slides. Hidden sections are omitted from shared HTML and audience copies, so use a
route exclusion for appendices that readers of an exported deck should be able to visit.

### 3.5 Speaker notes

Notes are an `<aside class="notes">` that is a direct child of the slide, by convention its
last child. Its content is simple HTML (paragraphs, lists, emphasis). Notes move with their
slide. They are never shown on the slide, and exports for sharing leave them out unless asked.

### 3.6 Interactive blocks and web embeds

An **interactive block** is an element with `data-block="<name>"`, where the name is a slug
(lowercase letters, digits and hyphens, starting with a letter). Its behaviour lives in
`blocks/<name>.js`, with optional styles in `blocks/<name>.css`.

```html
<div class="tide-count" data-block="tide-count" data-k="posts">
  <span>Posts passed:</span> <output>0</output> <span>of 6</span>
</div>
```

```js
// blocks/tide-count.js, a classic script
deck.block('tide-count', (element, api) => {
  const button = document.createElement('button')
  button.textContent = 'Pass the next post'
  button.addEventListener('click', () => api.setState({ passed: 1 }))
  api.onState(state => { /* show state.passed */ })
  element.append(button)
  return () => { /* optional teardown */ }
})
```

- The markup in slides.html is the block's **static state**. It is what editing, printing,
  PDF, PNG, PowerPoint and thumbnails show, so write it as a sensible still picture.
- The setup function runs once per element, and only when the page is live: present and
  scroll modes, the editor's **Try it**, and the Presenter's current-slide preview. It never
  runs in plain edit mode, print or capture. When the page stops being live the runtime calls
  the teardown functions and restores the element's attributes and children exactly.
- `api` holds `element`, `name`, `id` (`<slide id>/<data-k or index>`), `step` and
  `onStep(fn)` for the slide's current click step, `next()` and `jump(id, step?)`, `state`,
  `setState(json)` and `onState(fn)` for session state, and `onTeardown(fn)`.
- Session state is small JSON (4 KB at most). `setState` emits a bubbling `deck:block-state`
  event, which hosts use to carry it between windows (the Presenter and the Stage). Last
  writer wins. A relayed state calls `onState` without echoing back.
- A block works **only inside its own element**: no changes to other elements, `document`,
  the slide or `deck`, beyond the `api` calls. Build controls from text and DOM calls rather
  than HTML strings. The desktop app blocks network requests from deck scripts except through approved resources (section 4).
- Clicks, keys and focus inside a block operate the block and never advance the slide.
  Escape returns focus to the deck.
- A block that throws during setup keeps its static markup, gets `data-block-error` with the
  message, and logs `Block <name> failed to start`.

A **web embed** shows a live page from another site:

```html
<iframe data-embed src="https://demo.example.com/app" title="Web page from demo.example.com"
  sandbox="allow-scripts allow-same-origin" allow="" referrerpolicy="no-referrer"></iframe>
```

- It plays only when its origin is listed in deck.json `embeds`. Hosts may also ask the person
  presenting; the desktop app asks once per deck folder and origin and lists its answers in
  Settings → Web Pages.
- Only `https:` pages, or `http:` on this computer. No `file:`, `data:` or `javascript:`
  addresses and no credentials in the address.
- The runtime enforces `sandbox="allow-scripts allow-same-origin"` (no top navigation, no
  popups), an empty `allow` and `referrerpolicy="no-referrer"` when it plays one.
- It loads when its slide is one slide away and unloads two slides later. Elsewhere, when the
  origin is not listed or refused, offline, in edit mode and in every export, the frame shows
  a placeholder with the address as a link. Invalid addresses appear as plain text. In the desktop
  Slides window, a valid link asks before opening the address in your browser.

### 3.7 Lens layers

A slide can hold a second picture of itself that shows only through a lens under the pointer:
the query under the dashboard, the wiring under the diagram.

```html
<section class="slide" data-id="tide-map">
  <img data-k="map" src="assets/survey.svg" alt="Survey map of the inlet">
  <div data-lens data-lens-over="map" data-lens-size="320">
    <table>…the tide table, drawn where the map is…</table>
  </div>
</section>
```

- The lens layer is a container element (such as a `div`) marked `data-lens`, and a direct
  child of the slide. A slide shows only its first lens layer.
- It covers the whole slide, or with `data-lens-over="<data-k>"` exactly the box of that keyed
  element on the same slide. Its background is the slide's own unless you give it one.
- `data-lens-size` is the lens diameter in pixels at design size (default 260).
  `data-lens-shape` is `circle` (default) or `square` (rounded corners).
- Presenting, the lens follows the pointer over the slide and has a thin ring. Nothing shows
  when the pointer is off the slide, or while the ink pen is on. `L` switches the lens off and on. On a touch screen,
  drag a finger. A host can move it with `deck.setLens` (section 5).
- The layer is hidden everywhere else: in edit mode (editors show it while it is being edited),
  scroll view, print, PDF, PNG, PowerPoint pictures and thumbnails. It never takes clicks, so a
  click on the slide still advances.
- The runtime sets `--lens-x`, `--lens-y`, `--lens-size` (and `--lens-left`, `--lens-top`,
  `--lens-width`, `--lens-height` for `data-lens-over`) on the layer and the class `lens-on`
  while the lens shows.

### 3.8 Device frames and tilt

A block, web embed, image or video can sit in a device frame and tilt in perspective. Both
are set on the element itself, never on a wrapper, so it stays fully usable: clicks, typing and
playback reach it as before.

```html
<img data-k="app" data-frame="phone" style="--tilt-x: -14deg; --tilt-y: 6deg" src="assets/app.png" alt="The tide app">
```

- `data-frame` is `laptop`, `phone` or `browser` (a browser window). The frame is drawn with
  the element's own border, background and shadow (CSS only), inside the element's box, so the
  element keeps its size. Bezels are measured in hundredths of the element's width
  (the runtime sets `--frame-unit`), so the frame scales with the element.
- The frame takes the element's shape; the runtime never reshapes it. Give a framed element a
  device's shape with an inline `width` and `height`: a laptop whose screen is 16:10 is about
  1.49 times as wide as it is tall (for example 960px by 645px), and a phone whose screen is
  about 9:19.5 is about 2.09 times as tall as it is wide (for example 300px by 626px). A browser
  window can be any shape. Make the device's longer side about as long as the element's longer
  side, where the element was. Give a framed picture or video `object-fit: cover` so it fills the
  screen without stretching, and keep the frame inside the slide with room to spare, or the
  slide edge cuts off its bezel. Choosing a frame in the editor's Format panel does all of this
  and records what it replaced in `data-sw-unframed`, so choosing None puts it back. The
  linter warns about a laptop taller than it is wide and a phone wider than it is tall.
- Colours come from the theme's `--ink` and `--paper`. Override them per deck or element with
  `--frame-bezel`, `--frame-detail`, `--frame-screen` and `--frame-chrome` (the browser bar).
  A framed element's own border, background and box shadow are replaced by the frame's.
- `--tilt-x` turns the element left or right (positive moves the right edge away) and
  `--tilt-y` tips it up or down (positive moves the top edge away). Values are degrees from
  `-30deg` to `30deg`, written as inline custom properties. A tilt is seen from 1.6 times the
  element's mean size (the runtime sets `--frame-depth`), so 10 to 15 degrees reads clearly as
  a turn. A frame or a tilt sets the element's
  `transform`; other transforms on that element are replaced. Moves use `translate`, which
  still works.
- Every export that shows the element draws the frame and tilt as a still.

### 3.9 Camera elements

A **camera element** holds the presenter's live camera while presenting, for a talk that shows you
in the slide:

```html
<div data-camera data-k="camera" data-camera-shape="circle"
  style="position: absolute; right: 64px; bottom: 64px; width: 384px; height: 384px"></div>
```

- Place and size it like any element. Leave it empty: the live picture covers its content.
- `data-camera-shape` is `circle`, `rounded` (the default when absent) or `rectangle`. The runtime
  CSS draws the shape; an inline `border-radius` overrides it.
- The picture is mirrored like a mirror, which is what presenters expect. `data-camera-mirror="off"`
  shows it unmirrored. The picture is cropped to fill the shape.
- The runtime opens the camera only in present mode, when a slide with a camera element is current
  or one slide away, and closes it once none is. The browser asks the person presenting for
  permission the first time. Refused, or with no camera, the element stays an empty shape.
  The live picture shows only on the current slide: with `"travel": "fly"`, slides seen in flight or
  on the map keep the empty shape.
- In edit mode, print, PDF, PNG, PowerPoint pictures and thumbnails it is the still shape (edit mode
  adds a person outline and the label Camera). Hosts that show a copy of the deck to other
  people, such as audience phones, set `data-cameras="off"` (section 5), so the shape stays empty.
- A single-file HTML export uses only standard browser features (`getUserMedia`, `<video>`), so
  it works from an `https:` address in Safari, Firefox and Chrome, each asking for the camera first.
  A browser may refuse the camera to a page opened from a file on disk; the shape then stays empty.

## 4. Styles and scripts

- The theme's CSS loads first, then `deck.css`, then the stylesheets of the blocks the slides
  use. Put one-deck styling in `deck.css`.
- Inline `style` attributes are allowed. Editors use them for position and size changes made by
  dragging (`translate`, `width`, `height`) and for one-off colour and type changes.
- Block scripts run after the runtime and before `deck.js`, each as a classic script, in the
  order the slides first use them. Only blocks used in slides.html load.
- `deck.js` runs after the runtime, as a classic script. It must not add, remove or reorder
  elements inside slides at load time: the source is the truth, and editors map what is on
  screen back to the source by structure. Changing classes, styles and attributes is fine.
  Listen for the runtime's events on `document` (they bubble) and not on individual slides:
  an editor may replace a slide's element when its source changes.
- Asset URLs are relative to the deck folder (`assets/photo.jpg`). Absolute `https:` URLs are
  allowed but make the deck depend on the network. The desktop app asks about each HTTPS asset
  origin when opening a deck. Only allow sites you trust with slide content and speaker notes.
  Approval lasts until the deck closes and is separate from permission to show an embedded page.
  Reopen the deck to review new origins. Remote scripts and direct network connections stay blocked
  for Slidewright decks.

## 5. The assembled page and the runtime contract

To show a deck, a tool assembles one HTML page:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Quarterly review</title>
  <!-- theme CSS, then runtime CSS, then deck.css, then blocks/<name>.css -->
</head>
<body>
  <main class="deck" data-width="1920" data-height="1080">
    <!-- the contents of slides.html, unchanged -->
  </main>
  <script type="application/json" id="deck-manifest">{ ...deck.json... }</script>
  <!-- runtime script, then blocks/<name>.js, then deck.js -->
</body>
</html>
```

The copy of deck.json in `#deck-manifest` is how the runtime reads deck dimensions, variables, loop settings and embed origins.
The assembler adds an empty `srcdoc` to each web embed that lacks one, so the browser loads
nothing until the runtime decides; slides.html keeps its markup.

The runtime (the player script) owns scaling, navigation and steps. Any runtime that follows
this contract works with any editor:

1. It lays `main.deck` out at the design size and scales it to fit the window.
2. It sets `data-n` on each slide included in the current linear route (1, 2, 3 ...) and `data-active` on the
   current slide. It sets `data-step` on each slide to that slide's current step.
3. It marks step elements with the class `is-on` when visible. Runtime CSS hides
   `[data-s]:not(.is-on)`.
4. It never inserts, removes or moves nodes inside a slide, except inside a running interactive
   block, which it restores when the block stops, and the one `<video data-camera-feed>` it adds to
   a camera element while that shows the live camera. It gives each web embed a `srcdoc`
   placeholder until the embed plays.
5. It exposes `window.deck`:

   ```ts
   interface DeckRuntime {
     readonly count: number                       // slides on the current linear route
     readonly route: string                       // empty string for All slides
     readonly routes: { id: string; title: string; targetMinutes?: number }[]
     readonly backTarget: string | undefined      // slide id at the top of the return stack
     readonly jumpHistory: { id: string; step: number }[]  // snapshot, oldest caller first
     restorePosition(id: string, step: number, history: { id: string; step: number }[]): void
     setRoute(id: string): void
     jump(id: string, step?: number): void
     back(): void
     readonly current: { id: string; index: number; step: number; steps: number }
     goto(target: string | number, step?: number | 'end'): void   // slide id or 0-based index
     next(): void
     prev(): void
     setMode(mode: 'present' | 'edit' | 'print' | 'scroll'): void
     refresh(): void                              // re-read the DOM after an editor changed it
     block(name: string, setup: (element: HTMLElement, api: BlockApi) => void | (() => void)): void
     setBlockState(id: string, state: unknown): void  // apply a relayed state without echoing it
     readonly travel: 'cut' | 'fly'                // how present mode moves between slides
     setTravel(value: 'cut' | 'fly'): void         // change it for this showing only
     readonly mapOpen: boolean                     // the map overview is showing
     map(open?: boolean): void                     // open or close the map overview; no argument toggles
     setLens(point: { x: number; y: number } | null): void  // a host's pointer as fractions of the slide, or null
     readonly ink: DeckInk                        // presenter's ink, see below
   }
   ```

   - `present`: keyboard and click navigation on, one slide visible.
   - `edit`: one slide visible, no keyboard or click navigation, hidden slides reachable by
     `goto(id)`. The editor drives everything.
   - `scroll` stacks the visible slides at the width of the viewport. Every step is shown,
     including ended steps. The slide crossing the top of the viewport supplies the hash.
     The browser handles scrolling and printing. Each printed slide occupies one page.
   - `print`: every slide that is not hidden is laid out one per page, all steps shown.
6. It fires bubbling DOM events on the slide element: `deck:slide` (detail `{ id, index }`) when
   a slide becomes current and `deck:step` (detail `{ id, step, steps, direction }`) when its
   step changes. A route change fires bubbling `deck:route` on `main.deck` with detail `{ route }`, and opening or
   closing the map overview fires bubbling `deck:map` there with detail `{ open }`. The return stack emits bubbling `deck:history` on the same element, including when Back consumes a caller at the current position. An off-route slide has current index −1.
7. A block's `setState` fires bubbling `deck:block-state` (detail `{ id, state }`) on the block
   element.
8. Ink: in present mode the presenter can draw over the slides. The runtime draws in one
   `svg.deck-ink` layer outside `main.deck`, holds strokes in memory only and never writes them
   into the deck. A stroke is `{ id, slide, key, colour, points }`: `key` is the `data-k` of the
   element under the start of the stroke (empty for the slide itself), `colour` is 0 for the
   slide's `--accent` or 1 for a colour that contrasts with the slide's background, and `points`
   are x, y pairs as fractions of that element's box. The ink therefore follows the element
   when steps, resizing or a Morph move it, hides while the element is hidden, and appears on
   a Morph destination that has the same key. `deck.ink` has `drawing` and `colour`,
   `set({ drawing?, colour? })`, `pointer(phase, x, y)` (a host drawing for a pointer it tracks,
   in client coordinates), `undo()`, `clearSlide()` and `apply(change)` (a relayed change, not
   echoed). Drawing fires bubbling `deck:ink` on `main.deck` with a change
   (`{ type: 'stroke', stroke }` or `{ type: 'remove', ids }`), and switching the pen or colour
   fires `deck:ink-mode` with `{ drawing, colour }`.
9. The mode can be set at load with the URL query `?mode=present|edit|print|scroll`, and the start
   slide with the hash `#<data-id>` or `#<data-id>/<step>`.

Open `?blocks=live` to run interactive blocks in any mode except print, or `?blocks=static` to
keep them still. A host can set the same switch as `data-blocks="live|static"` on `<html>`.

Camera elements go live in present mode. A host can set `data-cameras="live"` on `<html>` to show
them in edit mode too (the editor's **Show camera**), or `data-cameras="off"` to keep them still in
any mode. `?camera=<name>` or `data-camera-device="<name>"` on `<html>` picks a camera by the name the
browser gives it; otherwise the system default is used.

Open `?route=brief` to start on a named route. On HTTP(S), switching routes updates the current address for sharing or reloading. Scroll, loop, print and slide numbers follow it.
Open `?mode=scroll#arrival` to read from a particular slide. The **Scroll view** link at
the lower right switches modes and keeps the current slide in the address. Hover there or
Tab to the link on a desktop. Touch devices show it directly. A page loaded with a `control`
parameter (a host such as the app's Stage drives it) has no link, so a click near the corner
during a talk cannot change the view. With `control=glance` (the app's live thumbnails) step
effects and the deck's own animations run, but the page never loops.

Open `?loop` to self-play at the deck interval, or `?loop=2.5` to supply seconds in the URL.
A slide override takes precedence over either interval. Each tick advances one step or
slide. After the final step on the last visible slide the first visible slide starts again.
A key press or click on the presentation pauses the loop. Another resumes with a fresh
interval. The pointer disappears after 1.5 seconds of inactivity. Reduced motion suppresses
Morph, step effects and autoplay. Scroll view remains available as a static reading layout.

Keyboard in present mode: Right, Down, Space, PageDown and click go forward; Left, Up, PageUp go
back; Home and End jump; `F` toggles full screen; `N` opens the speaker view (notes, next
slide, timer) in a second window; `M` opens and closes the map of the talk; `L` switches lens layers off and on;
`D` turns the ink pen on and off (while it is on, a click draws instead of advancing), `X` switches the ink colour,
`Z` removes the slide's last stroke and Shift+`Z` clears the slide's ink. Inside an interactive block, keys belong to the block,
except that PageDown and PageUp (what presentation clickers send) still move the deck outside
text fields, and Escape returns focus to the deck.

### Fly across the map

With `"travel": "fly"` in deck.json, present mode lays the slides of the current route on one
plane: in order along a path of rows that snake (left to right, then right to left), with even
gaps, about as many rows as columns. A slide with Morph from the previous slide sits exactly on
it, so the camera stays still while the Morph plays. Off-route slides that a slide link reaches
(an appendix), and off-route slides already visited, form a group below the path. Hidden slides
that nothing links to are not on the map. Switching route lays the path out again.

Next and Previous move the camera to the neighbouring slide in about 700 ms, eased in and out.
A slide link, Back, or a move of more than two slides pulls the camera back a little, crosses
and comes in. Click steps work as before and do not move the camera. With reduced motion the
slides cross-fade instead. Only the slide the camera rests on runs CSS animations; other slides
are still, out of keyboard reach (`inert`), and their audio and video pause. Interactive blocks
keep running as they do on hidden slides in a cut deck, and web embeds load one slide either
side of the current one, as before.

`M`, a pinch out on a trackpad or with two fingers on a touch screen, or `deck.map()` pulls the camera back until the whole map fits,
in any present-mode deck (a deck that cuts lays out the map just for the overview). A thin line
joins the route in order, the current slide is outlined and visited slides are slightly dimmer. The
arrow keys move the outline, Enter or a click flies in to that slide (an off-route slide is a
jump, so Back returns), and `M` or Escape flies back. Next, Previous and other navigation from
the map also fly in. A label names the route and the outlined slide.

Reader (scroll) mode, loop playback, hosts' previews (`?control=preview` or `capture`), edit and
print ignore `travel`; static exports (PDF, PNG and PowerPoint pictures) show each slide alone as
before. A host can override the setting with `?travel=cut` or `?travel=fly`. The runtime marks the
plane with `data-plane` on `<html>` (and `data-overview` while the map shows), each placed slide
with `data-on-map` and the `--map-x` and `--map-y` custom properties, and the camera with
`--camera-x`, `--camera-y` and `--camera-zoom` on `main.deck`. A background on `.deck` itself does
not show on the plane; put backgrounds on slides.

## 6. Vars

`<span data-var="customer"></span>` is filled with `vars.customer` from deck.json when the page
loads. The span's source content is the fallback when the var is missing. This is the only
templating in the format.

## 7. Themes

A theme is a folder:

```text
theme/
  theme.css        required: fonts, colours, type scale, slide layouts
  templates.html   optional: slide elements offered by "New slide" (same rules as slides.html)
  fonts/, assets/  optional files referenced by theme.css
  theme.json       optional: { "name": "...", "version": "..." }
```

`theme.css` styles `.deck`, `.slide` and whatever layout classes it defines. It should set
colours and type through CSS custom properties on `.deck` so decks can adjust them in
`deck.css`. Brand themes can be kept private and referenced by path.

## 8. Rules tools must keep

1. Edits change as few bytes of the source as possible. Untouched slides keep their exact text,
   including whitespace and comments.
2. `data-id` values never change once given, and duplicates get a new unique id.
3. Moving a slide moves everything between its opening and closing tags, and nothing else.
4. A tool that does not understand something leaves it alone.

## 9. Checking a deck

A deck is valid when: deck.json parses and has `format` and `title`; slides.html holds only
slide sections at the top level; every slide has a unique, well-formed `data-id`; keys are
unique within their slide; `data-s` and `data-s-end` are whole numbers of 1 or more with
`data-s-end` greater than `data-s`; each slide has at most one notes element and it is a direct
child; local asset paths exist. `slidewright lint` reports each problem with its file, line and
slide id. Every `data-block` names a slug whose `blocks/<name>.js` exists; a script in
`blocks/` that no slide uses is a warning. Embed addresses must be `https:` (or `http:` on
this computer) without credentials; an origin missing from `embeds` or a missing `sandbox` is
a warning. A second or nested lens layer on a slide, a `data-lens-over` that names no element
on the slide, an unknown `data-lens-shape`, `data-frame` or `data-focus`, and a tilt outside
±30 degrees are warnings. `data-camera-shape` other than `circle`, `rounded` or `rectangle`, and
`data-camera-mirror` other than `on` or `off`, are warnings. Route ids must be unique, every referenced route must exist, and every named route must include at least one visible slide. `travel`, when present, is `"cut"` or `"fly"`.

## Tool files

These files are optional and non-normative. The desktop editor keeps a throttled snapshot of
the current selection in `.slidewright/context.json` while a deck is open. A local editing
session can read `deckTitle`, `slideId`, `slideTitle`, `elementRef`, `outerHTML` (up to 2 KB)
and an ISO 8601 `timestamp`. Selection fields may be null. The editor removes the snapshot
when the deck closes. Ignore `.slidewright/` in version control.
