# Slidewright CLI

Inspect, check or share a deck using Node 22 or later. From a workspace checkout, install with pnpm 10 and build the executable with `pnpm --filter slidewright build`. Use `pnpm slidewright` in place of `slidewright` to run the workspace copy.

```bash
slidewright open examples/tour
slidewright lint examples/tour
slidewright lint examples/tour --json
slidewright info examples/tour
slidewright info examples/hello-deck --route short-walk
slidewright export examples/hello-deck --route short-walk --out short-walk.html
slidewright build examples/tour --out walk.html
slidewright build examples/tour --out speaker-copy.html --keep-notes
slidewright new river-walk --title "River walk"
```

**open** launches the installed editor and opens the given folder, or the current directory when called without arguments. See the [Mac install instructions](../../apps/desktop/README.md#install-on-macos).

**lint** prints issues with the file, line and slide ID when available. JSON output is an array of core lint issues. A lint error sets exit status 1. Warnings alone allow a successful exit.

**info** prints the manifest title, total number of slides, sum of their step counts and hidden slide IDs. With `--route id`, it reports the selected visible slides and their builds, the deck-wide hidden list, and how many otherwise visible slides the route leaves out. Without the flag both totals include hidden slides.

**export** and **build** accept `--route id` to select the initial HTML cut while retaining the other named routes. **build** checks the deck, reports warnings to stderr and writes a single HTML file that opens directly in a browser. It embeds the runtime, theme, deck scripts and local assets and starts in present mode. Hidden slides are omitted. Use `--keep-notes` to include speaker notes. Keep media and fonts inside the deck for offline use. Explicit online URLs or network calls in a custom script still require a connection. Use **File → Export… → PDF…** or **File → Export… → Images…** in the desktop app for rendered exports and visual overflow checks. Open `walk.html?mode=scroll` for a reader or `walk.html?loop=5` for five-second advances. Authored Morph transitions travel with the file.

**new** creates a new folder with the given manifest title, two slides from the default theme, an empty deck stylesheet and an assets folder. An existing folder is preserved.

## Import and export

```bash
slidewright import walk.md --out walk
slidewright import field-notes.pptx --out field-notes --title "Field notes"
```

**import** creates an editable HTML deck in a new or empty folder, lints it and prints any skipped content with its source slide number. Reported omissions allow a successful exit. An unreadable input or occupied destination returns an error.

Markdown (`.md` or `.markdown`) supports a front-matter `title:`. Mix `---` slide dividers with level-one and level-two headings. A level-two heading directly following a level-one heading acts as a subtitle, including across blank lines. Speaker notes begin with `Note: Your words` or a standalone `Note:` or `???` and end at the next slide. Lists, emphasis, links, block quotes, tables, code and safe inline HTML carry across. Images and linked files under the source folder are copied. The report names removed HTML elements and attributes, and skipped images.

For PDFs, use **File → Import…** in the desktop app. Each page becomes a PNG fitted to the first page’s proportions. Its extracted words stay searchable and available to screen readers. Scans are pictures only. PDF links, forms and individual artwork do not become editable objects. The app accepts files up to 200 MB and imports the first 300 pages, with a report for scans and omitted pages.

Choose **Claude → Rebuild this slide as editable** for one page, or **Rebuild all with Claude** in the PDF import report. Claude uses the page picture and words to propose HTML. Review the result before accepting it. Undo restores the original page.

PowerPoint imports preserve slide order, proportions, hidden slides and notes. Text stays editable with its spacing, links and alignment. Shapes keep fills, gradients, outlines and outer shadows. Pictures keep crops and rounded corners, and embedded SVG artwork takes precedence over its preview. The report groups affected slides for each omission. Charts, SmartArt, audio, video and embedded objects get labelled placeholders. Other visual effects are omitted and vertical text is shown horizontally.

Use **build** for portable HTML. In the desktop export sheet, **PowerPoint (pictures)** writes a full-slide PNG per visible slide with speaker notes by default. Select **Add a slide per build** for separate click states. Text stays editable in the original HTML deck.
