import { defineConfig } from '@playwright/test'

// Test windows open off screen and never take focus, so a run does not interrupt whoever is at the
// machine. SLIDEWRIGHT_TEST_SHOW=1 puts them on screen to watch a test.
if (!process.env.SLIDEWRIGHT_TEST_SHOW) process.env.SLIDEWRIGHT_TEST_QUIET = '1'

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 45_000,
  outputDir: './out/test-results',
  reporter: 'line'
})
