#!/usr/bin/env node
// Builds a Developer ID signed, notarized DMG for a public release.
//
//   SLIDEWRIGHT_SIGN_IDENTITY="Your Name (TEAMID)" \
//   APPLE_API_KEY=/path/AuthKey_XXXX.p8 APPLE_API_KEY_ID=XXXX APPLE_API_ISSUER=<issuer uuid> \
//   node scripts/package-release.mjs [arm64] [x64]
//
// Everyday builds (`pnpm package:arm64`) stay ad-hoc signed and need none of this.
// Set SKIP_NOTARIZE=1 to sign without notarizing, to check the app before uploading it.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const identity = process.env.SLIDEWRIGHT_SIGN_IDENTITY
if (!identity) {
  console.error('Set SLIDEWRIGHT_SIGN_IDENTITY to a Developer ID Application identity, for example "Your Name (TEAMID)".')
  process.exit(2)
}
const notarize = process.env.SKIP_NOTARIZE !== '1'
for (const name of notarize ? ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'] : []) {
  if (!process.env[name]) { console.error('Set ' + name + ' for notarization, or SKIP_NOTARIZE=1.'); process.exit(2) }
}
const requested = process.argv.slice(2).filter(arch => arch === 'arm64' || arch === 'x64')
const archs = requested.length ? requested : [process.arch === 'arm64' ? 'arm64' : 'x64']

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
run('node', ['scripts/build-speech.mjs', '--require', ...archs])
run('pnpm', ['exec', 'electron-vite', 'build'])
run('pnpm', ['exec', 'electron-builder', '--mac', 'dmg', ...archs.map(arch => '--' + arch),
  '-c.mac.identity=' + identity, '-c.mac.hardenedRuntime=true', '-c.mac.notarize=' + notarize,
  '-c.mac.entitlements=build/entitlements.mac.plist', '-c.mac.entitlementsInherit=build/entitlements.mac.plist'])

// The app inside is signed, notarized and stapled by now. Do the same for the disk image itself, so the
// download opens without a warning even before the app is copied out of it.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
for (const arch of archs) {
  const dmg = 'release/Slidewright-' + version + '-' + arch + '.dmg'
  run('codesign', ['--force', '--timestamp', '--sign', 'Developer ID Application: ' + identity, dmg])
  if (!notarize) continue
  run('xcrun', ['notarytool', 'submit', dmg, '--key', process.env.APPLE_API_KEY, '--key-id', process.env.APPLE_API_KEY_ID,
    '--issuer', process.env.APPLE_API_ISSUER, '--wait'])
  run('xcrun', ['stapler', 'staple', dmg])
}
