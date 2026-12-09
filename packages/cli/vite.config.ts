import { defineConfig } from 'vite'

// Core ships TS sources. Bundle them for a plain Node executable.
export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: true,
    target: 'node22',
    rolldownOptions: { input: { cli: 'src/cli.ts', decks: 'src/decks.ts' } }
  }
})
