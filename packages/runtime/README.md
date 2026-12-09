# Slidewright player

Load the default theme, `src/runtime.css` and the deck's CSS in that order. Place the classic script `src/runtime.js` after `main.deck` and `#deck-manifest`, before the optional `deck.js`. The player reads the manifest, fits the stage to the viewport, fills named text variables and handles navigation. The [deck format](../../docs/FORMAT.md) describes the assembled page.

## Driving a deck

An editor with same-origin access can use `iframe.contentWindow.deck` as soon as the runtime script has executed.

| Member | Behavior |
| --- | --- |
| `count` | Number of slides included in the selected route. |
| `current` | Snapshot with `id`, zero-based visible `index`, current `step` and total `steps`. Step zero is the opening frame. A hidden slide has index −1. An empty deck has an empty ID and index −1. |
| `goto(target, step?)` | Jump to an ID or visible index. The step defaults to zero, clamps to the available range, and accepts `'end'`. Unknown targets leave the position intact. |
| `next()`, `prev()` | Move by one cue. Crossing a boundary lands on the next slide's opening frame or the previous slide's last step. |
| `route`, `routes`, `setRoute(id)` | Read the selected id and available definitions, or switch cuts. The empty id selects All slides. Listen for the bubbling `deck:route` event. |
| `jumpHistory`, `restorePosition(id, step, history)` | Capture the nested callers and restore a live presentation after a page reload. |
| `jump(id, step?)`, `back()`, `backTarget` | Visit a slide by id, even a hidden appendix, and return to the saved build. The return target is the origin slide id. |
| `setMode(mode)` | Choose `'present'`, `'edit'`, `'print'` or `'scroll'`. |
| `travel`, `setTravel(value)` | Read or change how present mode moves between slides, `'cut'` or `'fly'` (deck.json `travel`, or `?travel=`). |
| `mapOpen`, `map(open?)` | Read, open or close the map overview of the whole talk; no argument toggles. Listen for the bubbling `deck:map` event with `{ open }`. |
| `ink` | The presenter's ink: `drawing`, `colour`, `set({ drawing?, colour? })`, `pointer(phase, x, y)`, `undo()`, `clearSlide()` and `apply(change)`. Changes fire bubbling `deck:ink` and `deck:ink-mode` on `main.deck`. See the [deck format](../../docs/FORMAT.md), section 5. |
| `refresh()` | Re-read slides, steps, variables and dimensions after editing. The current slide keeps its position by ID and its step is clamped. If removed, its former visible index selects the replacement where possible. |

Slide elements emit bubbling `deck:slide` events with `{ id, index }` when selected and `deck:step` with `{ id, step, steps, direction }` when their step changes. Direction is 1 for forward and −1 for backward. Read `deck.current` for the initial position in a deck script.

## Modes

The player checks `?mode=`, then `data-mode` on the HTML element, then defaults to `present`. An initial hash such as `#landmarks/2` selects a slide and step. In present mode the hash follows navigation.

- **Present.** Click, Space, Right, Down or Page Down advance. Left, Up and Page Up go back. Home opens the first slide and End shows the final slide's last step. F toggles full screen. N opens the speaker window with notes, the next title, elapsed time, a clock and navigation controls. M shows the map of the talk. D turns the ink pen on and off, X switches its colour, Z removes the slide's last stroke and Shift+Z clears the slide.
- **Scroll.** Open `?mode=scroll#landmarks` or use the lower-right **Scroll view** link. All visible slides fit the page width with all cues revealed. Scrolling updates the hash. **Slide view** returns to presenting at the current slide.
- **Loop playback.** Open `?loop=3` for three seconds per step or slide. Use `loopSeconds` in the manifest for a default and `data-loop-seconds` on a slide to override it. A key or click pauses or resumes. Set `loop` to `true` for automatic startup.
- **Morph.** Put `data-morph` on a changed copy of the preceding slide. Shared `data-k` values pair the elements in both directions. `data-morph-ms` overrides the 400 ms duration. Reduced motion disables Morph and loop playback.
- **Fly across the map.** Set `travel` to `"fly"` in the manifest. The route becomes one map of snaking rows and the camera glides between slides, pulling back for long hops. M (or a trackpad pinch out) shows the whole map: arrows move the outline, Enter or a click flies there, M or Escape flies back. Loop, scroll, preview and print ignore it. Reduced motion cross-fades.
- **Edit.** Use the API to navigate, including `goto(id)` for hidden slides. Set `document.documentElement.dataset.steps = 'all'` to view all cues. Remove that attribute to restore the current step.
- **Print.** Each visible slide occupies one design-sized page. All cues print, including ended cues. Use `data-print="hide"` for temporary material to leave out. Browser printing from present mode uses the same page layout.

The runtime preserves slide nodes, including text nodes. For an empty `data-var` span, its substituted text is rendered by CSS from `data-deck-value`. A span with a plain-text fallback updates its existing text node. Missing variables keep their source content.

The [sample deck](../../examples/hello-deck/) demonstrates all eight built-in layouts, step effects and a deck-specific animation.
