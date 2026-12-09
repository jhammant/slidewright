#!/usr/bin/env node
import { run } from '../dist/cli.js'

try {
  process.exitCode = await run(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
