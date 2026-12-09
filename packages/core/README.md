# @slidewright/core

Read and edit a Slidewright deck, check its files, and assemble a player page. Each edit returns a new document. Keep the previous source string for undo.

```ts
import { assemble, DeckDoc, lintDeck } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'

const files = nodeFiles('./my-deck')
const doc = DeckDoc.parse(await files.read('slides.html'))
const { doc: edited, touched } = doc.apply({
  type: 'setText',
  ref: { slide: 'intro', k: 'title' },
  text: 'Welcome',
})
await files.write('slides.html', edited.source)
console.log(touched, await lintDeck(files))
const page = await assemble(files, {
  assets: 'link', mode: 'edit', baseUrl: '/my-deck/', runtimeUrl: '/player/',
})
```

The main entry point also runs in a browser. Supply a `DeckFiles` adapter for your storage. For a standalone page, pass `assets: 'inline'` and a third argument containing `runtimeJs`, `runtimeCss`, and `defaultThemeCss`. Local URLs in a custom theme resolve relative to its CSS file. For the built-in theme and runtime, provide any referenced assets at their deck-relative paths through the same adapter.

Element paths use DOM element-child indexes, including notes. A key takes precedence over a path. Move indexes describe the final position. A slide move reports the moved id in `touched`. Setting a step replaces its start, end, and effect together. Reordering steps must keep each end after its start. Invalid edits throw `OpError` with a machine-readable `code`.

A run of comments immediately before a slide labels that slide. A blank line ends the run. The optional `SlideInfo.leading` range covers the label and its whitespace up to the opening tag. Moving or deleting the slide includes its label. Duplicating copies only the section, and inserting before a labelled slide places the new section above its label.

Lint reports `step-zero` when an element has `data-s="0"` or `data-s-end="0"`. Steps start at 1 and the element is treated as always visible.

Use `mode: 'scroll'` to assemble a reader. Lint reports `morph-no-shared-keys` when a slide with `data-morph` has no matching content key on its predecessor.

Use `onRoute(slide, id)` to test linear membership and `doc.apply(excludeFromRoute(slide, id, true))` to omit a slide. `updateRoute` edits one manifest definition. The `setSlideLink` operation wraps an element or selected text with an ordinary slide link.
