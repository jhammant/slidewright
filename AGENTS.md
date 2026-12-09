# Slidewright: notes for coding agents

Slidewright is an open-source desktop editor ("PowerPoint for HTML decks") with Claude built
in. The deck format is in `docs/FORMAT.md`; read it before changing anything. It is the
product's contract.

## Layout

```text
docs/FORMAT.md            the deck format (source of truth)
packages/core             TypeScript library: parse slides.html, apply edit operations as
                          minimal text splices, lint, assemble the page. Runs in Node and the browser.
packages/core/src/types.ts  the public API contract. Do not change it without saying so in your final message.
packages/runtime          the player (plain browser JS + CSS, no dependencies) and the default theme
examples/hello-deck       a sample deck that uses every feature of the format
apps/desktop              Electron + React editor (built on core and runtime)
```

## Stack and commands

- Node 22, pnpm 10 workspaces, TypeScript strict, ESM everywhere.
- Tests: Vitest. `pnpm -r test` runs everything; `pnpm --filter @slidewright/core test` runs one package.
- Type check: `pnpm -r typecheck`.
- There is no network in your sandbox. Use only dependencies already in `node_modules`. If you
  need another one, stop and say which and why in your final message.

## Hard rules

- This is a clean-room, public project. Nothing from any proprietary deck engine or company brand
  may appear in this repo: no code, names, colours, fonts or sample content.
- Edits to deck source are text splices that change as few bytes as possible (FORMAT.md
  section 8). Never re-serialise a whole file from a parsed tree.
- Tests follow Arrange, Act, Assert. New behaviour comes with tests.
- No commits, no pushes, no new top-level folders unless the brief names them.
- Plain, readable code. No dead code, no unused exports.
- Sample content is invented and generic (no real companies or people).

## Final message

List files changed, decisions and assumptions, the exact test commands you ran with pass/fail
counts, and anything you could not verify.

## End-to-end tests run quietly

`apps/desktop/playwright.config.ts` sets `SLIDEWRIGHT_TEST_QUIET=1`, so every Electron window a test opens is
invisible, lets clicks through and never becomes the active app (`src/main/quiet.ts`; focus is tracked inside
the app). Keep it that way: tests run beside someone's work. To watch a test, run it with
`SLIDEWRIGHT_TEST_SHOW=1`. A script that launches the app outside Playwright must set
`SLIDEWRIGHT_TEST_QUIET=1` itself. Full screen is a no-op in quiet mode.
