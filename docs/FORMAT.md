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

A slide's order is its position in the file. There are no slide numbers in the source; themes
show them with CSS counters or the runtime's `data-n` (section 5).

Only `<section class="slide">` elements, comments and whitespace may sit at the top level.

### 3.2 Elements and keys

Anything inside a slide is ordinary HTML. An element may carry `data-k`, a key that is unique
within its slide (letters, digits, hyphens). Keys give editors and agents a stable handle:
"change `intro/title`" keeps meaning the same element after the slide is rearranged. Editors
add a key the first time they change an element that has none. Keys carry no styling.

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
  than HTML strings. Deck scripts cannot reach the network (the app's page policy blocks it).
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
  a placeholder with the address as a link.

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
  allowed but make the deck depend on the network.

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
   block, which it restores when the block stops. It gives each web embed a `srcdoc`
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
   step changes. A route change fires bubbling `deck:route` on `main.deck` with detail `{ route }`. The return stack emits bubbling `deck:history` on the same element, including when Back consumes a caller at the current position. An off-route slide has current index −1.
7. A block's `setState` fires bubbling `deck:block-state` (detail `{ id, state }`) on the block
   element.
8. The mode can be set at load with the URL query `?mode=present|edit|print|scroll`, and the start
   slide with the hash `#<data-id>` or `#<data-id>/<step>`.

Open `?blocks=live` to run interactive blocks in any mode except print, or `?blocks=static` to
keep them still. A host can set the same switch as `data-blocks="live|static"` on `<html>`.

Open `?route=brief` to start on a named route. On HTTP(S), switching routes updates the current address for sharing or reloading. Scroll, loop, print and slide numbers follow it.
Open `?mode=scroll#arrival` to read from a particular slide. The **Scroll view** link at
the lower right switches modes and keeps the current slide in the address. Hover there or
Tab to the link on a desktop. Touch devices show it directly. A page loaded with a `control`
parameter (a host such as the app's Stage drives it) has no link, so a click near the corner
during a talk cannot change the view.

Open `?loop` to self-play at the deck interval, or `?loop=2.5` to supply seconds in the URL.
A slide override takes precedence over either interval. Each tick advances one step or
slide. After the final step on the last visible slide the first visible slide starts again.
A key press or click on the presentation pauses the loop. Another resumes with a fresh
interval. The pointer disappears after 1.5 seconds of inactivity. Reduced motion suppresses
Morph, step effects and autoplay. Scroll view remains available as a static reading layout.

Keyboard in present mode: Right, Down, Space, PageDown and click go forward; Left, Up, PageUp go
back; Home and End jump; `F` toggles full screen; `N` opens the speaker view (notes, next
slide, timer) in a second window. Inside an interactive block, keys belong to the block,
except that PageDown and PageUp (what presentation clickers send) still move the deck outside
text fields, and Escape returns focus to the deck.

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
a warning. Route ids must be unique, every referenced route must exist, and every named route must include at least one visible slide.

## Tool files

These files are optional and non-normative. The desktop editor keeps a throttled snapshot of
the current selection in `.slidewright/context.json` while a deck is open. A local editing
session can read `deckTitle`, `slideId`, `slideTitle`, `elementRef`, `outerHTML` (up to 2 KB)
and an ISO 8601 `timestamp`. Selection fields may be null. The editor removes the snapshot
when the deck closes. Ignore `.slidewright/` in version control.
