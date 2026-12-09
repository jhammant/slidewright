import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const out = join(desktop, 'out')
const source = join(desktop, 'native/speech')
const destination = join(out, 'resources/speech/slidewright-speech')
const args = process.argv.slice(2)
const targets = new Set(args.filter(arg => arg !== '--require'))
if (!targets.size) targets.add(process.arch)
const archName = { arm64: 'arm64', x64: 'x86_64' }

if (process.platform !== 'darwin' || spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status !== 0) {
  console.error('Speech helper requires macOS and swiftc. Typed notes are available.')
  process.exit(args.includes('--require') ? 1 : 0)
}
for (const target of targets) {
  if (!Object.hasOwn(archName, target)) throw new Error('Unknown speech build architecture: ' + target)
}
const arches = [...targets].map(target => archName[target])
const sources = readdirSync(source).filter(name => name.endsWith('.swift')).sort().map(name => join(source, name))
const previous = statSync(destination, { throwIfNoEntry: false })
if (previous && [...sources, fileURLToPath(import.meta.url)].every(path => statSync(path).mtimeMs < previous.mtimeMs)) {
  const existing = spawnSync('xcrun', ['lipo', '-archs', destination], { encoding: 'utf8' })
  if (existing.status === 0 && existing.stdout.trim().split(/\s+/).sort().join() === [...arches].sort().join()) process.exit(0)
}

mkdirSync(join(out, 'resources/speech'), { recursive: true })
const temp = mkdtempSync(join(out, 'speech-build-'))
function build() {
  const slices = []
  for (const arch of arches) {
    const binary = join(temp, arch)
    const compile = spawnSync('xcrun', ['swiftc', '-O', '-swift-version', '6', '-parse-as-library', '-target', arch + '-apple-macos13',
      '-module-name', 'SlidewrightSpeech', '-module-cache-path', join(out, 'speech-module-cache'), ...sources, '-o', binary], { encoding: 'utf8' })
    if (compile.error) throw compile.error
    if (compile.status !== 0) {
      if (args.includes('--require')) {
        process.stderr.write(compile.stderr)
        process.exitCode = compile.status || 1
      } else {
        const lines = compile.stderr.trim().split(/\r?\n/)
        const firstError = lines.find(line => /error:/i.test(line)) || lines[0] || 'swiftc failed'
        console.error("Speech helper skipped: this Xcode's SDK is too old or could not compile the helper. " + firstError)
        rmSync(destination, { force: true })
      }
      return
    }
    if (compile.stderr) process.stderr.write(compile.stderr)
    slices.push(binary)
  }
  const binary = slices.length === 1 ? slices[0] : join(temp, 'universal')
  if (slices.length > 1) execFileSync('xcrun', ['lipo', '-create', ...slices, '-output', binary], { stdio: 'inherit' })
  renameSync(binary, destination)
}

try {
  build()
} finally {
  rmSync(temp, { recursive: true, force: true })
}
