import { installService, servicesDirectory, WorkflowConflict } from './finder-service.mjs'
import { execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function installLocal(build, folder, services, refresh) {
  await access(join(build, 'Contents/MacOS/Slidewright')).catch(() => { throw new Error('Build the app first with pnpm --filter @slidewright/desktop package.') })
  await mkdir(folder, { recursive: true })
  const temp = await mkdtemp(join(folder, '.slidewright-install-'))
  const dest = join(folder, 'Slidewright.app')
  const staged = join(temp, 'Slidewright.app')
  const previous = join(temp, 'previous.app')
  let previousInTemp = false
  try {
    execFileSync('/usr/bin/ditto', [build, staged])
    try {
      await rename(dest, previous)
      previousInTemp = true
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    try { await rename(staged, dest) } catch (error) {
      if (previousInTemp) {
        await rename(previous, dest)
        previousInTemp = false
      }
      throw error
    }
    previousInTemp = false
  } finally {
    if (!previousInTemp) await rm(temp, { recursive: true, force: true })
  }
  if (services) {
    try { await installService(dest, services, refresh) }
    catch (error) {
      if (!(error instanceof WorkflowConflict)) throw error
      console.warn(error.message)
    }
  }
  return dest
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'darwin') throw new Error('install:local requires macOS.')
  const arch = process.arch === 'arm64' ? 'mac-arm64' : 'mac'
  const build = fileURLToPath(new URL('../release/' + arch + '/Slidewright.app', import.meta.url))
  const installed = await installLocal(build, join(homedir(), 'Applications'), servicesDirectory())
  console.log('Installed ' + installed)
}
