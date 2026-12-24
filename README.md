# Slidewright

A desktop editor for presentations written in HTML, with Claude built in.

If you build your decks with Claude, they come out as HTML, and you have probably missed
PowerPoint: a slide sorter, clicking on a heading to change it, dragging a picture, a presenter
view. Slidewright gives those back without taking the deck out of HTML. The deck stays a folder of
plain files that you, a text editor, git and Claude can all read and change.

![The Slidewright editor with the sample deck open](docs/images/editor.png)

## What it does

- **Edit on the slide.** Click to select, double-click to change text, drag to move, pull a handle
  to resize. Every change is a small edit to the deck's HTML, and every change can be undone.
- **Sort slides.** Reorder, duplicate, hide and delete slides in the navigator. Rest the pointer on a
  thumbnail and it plays; move across it to step through its clicks.
- **Builds.** Put elements on clicks and step through them in the editor.
- **Present.** A Slides window to share in Teams, Meet or Zoom, and a Presenter window with your
  notes, the next click and a timer. Duplicate a slide and enable Morph to move matching
  elements between layouts. Share a scrolling reader or loop the deck on an event screen.
  All three work in a single-file HTML export. Hard-copy exports show static slides.
  The Presenter is hidden from screen sharing by default.
- **Routes.** Keep a demo cut, a shorter talk and optional asides in one deck. Choose a named route for
  playback or export, switch it mid-talk, and follow a slide link to an appendix and back.
- **The talk as a map.** Set a deck to fly and the camera travels from slide to slide across one big
  map. Press **M** for the whole talk, then fly to any slide.
- **Lens, frames and focus.** Put a second layer under a diagram and a lens that follows the pointer
  shows it. Put a block, picture or video in a laptop, phone or browser frame and tilt it. Soften
  earlier steps so the room stays on the one you are describing.
- **Draw while you present.** Press **D** and draw on the slide, from the Slides window or the
  Presenter. A stroke belongs to what it was drawn on, so it follows that element through a later
  step, a Morph or a flight across the map. Ink is never written into the deck.
- **You in the slide, and recorded talks.** Insert a camera element and your live camera shows in it while
  you present. Present → Record Talk… plays the talk as usual and saves the slides, your ink, your camera and
  your voice as an MP4 video, with no screen-recording permission.
- **Phone remote.** Turn it on for a talk and your phone becomes the clicker, with your notes and
  the timer; a second code lets the room follow the slides on their own devices. Local network
  only, and off until you switch it on.
- **Several decks at once.** Each deck has its own window. Copy slides and elements between them.
- **Import and export.** Import Markdown or PowerPoint as editable HTML. Import PDF pages as searchable slides and ask Claude to rebuild them as editable HTML. Export PowerPoint pictures with notes, PDF, PNG images, or one self-contained HTML file (Package in the toolbar).
- **Saving.** Every change is written to the deck's files as you make it; the status bar says Saved. Save (⌘S) keeps a named version you can go back to.
- **Ask Claude.** Select a slide or an element and say what you want. Claude works on a copy,
  looks at a render of its own result, and shows you a before and after: drag the divider across one
  picture, or set the two side by side. Nothing changes until you
  accept, and accepting is one undo. It can also draft a first version from your description, offer three
  versions of a slide, review a deck, write speaker notes, draw a diagram and translate a deck.
  Add in the toolbar asks Claude to put something new on the current slide: a chart, a quote, a picture.
- **Interactive blocks and web pages.** Put a live thing on a slide (a calculator, a counter, a
  small simulation) that you operate during the talk without the slide moving on. Build one with
  Claude, edit its HTML, CSS and script yourself, or embed a page from a site you allow. Exports
  show its still picture.
- **Review by voice.** Talk through the deck and click what you mean; Claude turns your notes into changes you approve.
- **Open other kinds of deck.** reveal.js decks open as they are. A plug-in can teach Slidewright
  another HTML deck format.

## Install on a Mac

Download the latest `Slidewright-<version>-arm64.dmg` (Apple silicon) or `-x64.dmg` (Intel) from
[Releases](https://github.com/jhammant/slidewright/releases), open it and drag **Slidewright** to
Applications. Release builds are signed with a Developer ID and notarised by Apple. macOS 13 or
later; voice review needs macOS 26 or later.

Open the app and choose **Open Sample Deck** for a ten-slide tour, or **Open Deck…** for a deck
folder of your own. You can also drop a deck folder on the Dock icon.

From the first release after 0.1.1, the installed app asks GitHub for the latest version number at most
once a day, and tells you on the welcome screen and in the Help menu when there is a newer one. No deck
content or personal identifiers are included in the request, though GitHub sees your IP address, as any
website does. Slidewright never downloads or installs the update automatically. To stop the check, turn off
**Settings → General → Check for new versions once a day**.

### Build it yourself

You need Node 22 or later and pnpm 10 (and Xcode's command-line tools for the speech helper).

```bash
pnpm install
pnpm --filter @slidewright/desktop package
pnpm --filter @slidewright/desktop install:local
```

That puts **Slidewright** in `~/Applications`. A build you make yourself carries an ad-hoc
signature, so the first time you open it macOS may ask you to approve it under **System Settings →
Privacy & Security → Open Anyway**. `scripts/package-release.mjs` makes a signed, notarised build
if you have your own Developer ID.

## From the command line

```bash
pnpm slidewright new ./my-talk --title "My talk"   # start a deck
pnpm slidewright open ./my-talk                    # open it in the app
pnpm slidewright lint ./my-talk                    # check it
pnpm slidewright build ./my-talk --out talk.html   # one HTML file to send
pnpm slidewright info ./my-talk                    # slides, builds and notes at a glance
```

## Claude

Slidewright uses Claude in one of two ways, chosen under **Settings → Claude**:

- **Claude Code.** If the `claude` command is installed and signed in, Slidewright uses it. No key
  is needed, and nothing is charged on top of your Claude plan: requests count towards the plan's
  usage. After each request the chat says so ("Included in your Claude plan: no charge") and shows
  what the same request would have cost at API prices, for scale.
- **An Anthropic API key**, stored encrypted on your Mac (the encryption key is held by the macOS
  keychain). Requests are charged to that key.

Either way, Slidewright sends the slides you choose (their HTML and a rendered image) and anything
you attach, and only to Anthropic. Claude's edits land in a working copy inside the deck's
`.slidewright` folder; the deck itself changes only when you accept them.

When you are working in Claude Code beside the app, the slide and element you have selected are
written to `<deck>/.slidewright/context.json`, so "make this one shorter" in the terminal can mean
the thing you are looking at.

## The deck format

A deck is a folder:

```text
my-talk/
  deck.json     title, size, theme
  slides.html   one <section class="slide"> per slide
  deck.css      optional styles
  deck.js       optional script
  assets/       images, video, fonts
```

Slides are ordinary HTML. A few attributes carry what an editor needs: `data-id` names a slide,
`data-k` names an element, `data-s` puts an element on a click, and `<aside class="notes">` holds
the speaker notes. The full reference is in [docs/FORMAT.md](docs/FORMAT.md).

## Other deck formats

Slidewright opens a reveal.js deck (`index.html` with `.reveal .slides`) without converting it.
Support for another format is a small plug-in called a dialect: it says how to recognise a deck,
where the slides live, and how to build the page. See [docs/DIALECTS.md](docs/DIALECTS.md).

## Working on Slidewright

```bash
pnpm install
pnpm --filter @slidewright/desktop dev        # run the app from source
pnpm test                                     # unit tests for every package
pnpm typecheck
pnpm --filter @slidewright/desktop test:e2e   # drives the real app; needs a desktop session
pnpm --filter @slidewright/runtime test:browsers  # the exported deck in Chromium, WebKit and Firefox
```

`test:browsers` is not part of `pnpm test`. It exports a copy of `examples/hello-deck` as one HTML
file (flying between slides, with an extra slide of device-shaped frames, tilts and a camera element) and
presents it in Playwright's Chromium, WebKit and Firefox, from `file://` and from
`http://127.0.0.1`. For each browser it checks flying and the map, the lens, focus, frames, the
camera element, ink, keys and print, prints one line per feature, and fails on any console error.
Frame boxes must match Chromium's within 3 pixels, and the laptop and phone screens must keep their 16:10 and 9:19.5 shapes. Screenshots go outside the repo, to
`slidewright-browsers` in the system temp folder or a folder you name after the command. Install
the browsers once with `pnpm --filter @slidewright/runtime exec playwright install chromium webkit
firefox`; a browser that is missing is skipped with a message.

The workspace has four parts: `packages/core` (reading and editing decks), `packages/runtime` (the
player inside every deck), `packages/cli` and `apps/desktop` (the Electron app).
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how they fit together.

## More

- [Desktop guide](apps/desktop/README.md)
- [Presenting](docs/PRESENTING.md)
- [Review by voice](docs/VOICE-REVIEW.md)
- [Command-line guide](packages/cli/README.md)
- [Deck format](docs/FORMAT.md)
- [Writing a dialect](docs/DIALECTS.md)

## Licence

MIT. See [LICENSE](LICENSE).
