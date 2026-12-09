import { defineConfig } from 'vitest/config'

// The renderer tests drive real file sessions and take a few seconds when the whole
// workspace runs at once, so they get more than the 5 second default.
export default defineConfig({ test: { include: ['tests/**/*.test.{ts,tsx}'], testTimeout: 30_000 } })
