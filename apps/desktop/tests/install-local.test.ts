import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serviceInstalled } from '../scripts/finder-service.mjs'
import { expect, it, vi } from 'vitest'

it.skipIf(process.platform !== 'darwin')('installs and replaces a local app, preserving the installed copy when a build is missing', async () => {
  const { installLocal } = await import(new URL('../scripts/install-local.mjs', import.meta.url).href)
  const root = await mkdtemp(join(tmpdir(), 'sw-install-'))
  const build = join(root, 'build', 'Slidewright.app')
  const executable = 'Contents/MacOS/Slidewright'
  const applications = join(root, 'Applications')
  const services = join(root, 'Services')
  const refresh = vi.fn(async () => {})
  try {
    await mkdir(join(build, 'Contents/MacOS'), { recursive: true })
    await writeFile(join(build, executable), 'first')
    const target = await installLocal(build, applications, services, refresh)
    expect(await readFile(join(target, executable), 'utf8')).toBe('first')
    expect(await serviceInstalled(target, services)).toBe(true)
    await rm(join(services, 'Edit in Slidewright.workflow'), { recursive: true })
    await writeFile(join(build, executable), 'second')
    await installLocal(build, applications, services, refresh)
    await expect(installLocal(join(root, 'missing'), applications)).rejects.toThrow('Build the app first')
    expect(await readFile(join(target, executable), 'utf8')).toBe('second')
    expect(await serviceInstalled(target, services)).toBe(true)
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.skipIf(process.platform !== 'darwin')('finishes installing the app and reports a Finder workflow name conflict', async () => {
  const { installLocal } = await import(new URL('../scripts/install-local.mjs', import.meta.url).href)
  const root = await mkdtemp(join(tmpdir(), 'sw-install-'))
  const build = join(root, 'build/Slidewright.app')
  const services = join(root, 'Services')
  const existing = join(services, 'Edit in Slidewright.workflow')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await mkdir(join(build, 'Contents/MacOS'), { recursive: true })
    await writeFile(join(build, 'Contents/MacOS/Slidewright'), 'updated app')
    await mkdir(existing, { recursive: true })
    await writeFile(join(existing, 'keep'), 'personal action')

    const installed = await installLocal(build, join(root, 'Applications'), services, vi.fn())

    expect(await readFile(join(installed, 'Contents/MacOS/Slidewright'), 'utf8')).toBe('updated app')
    expect(await readFile(join(existing, 'keep'), 'utf8')).toBe('personal action')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("A different 'Edit in Slidewright' Quick Action already exists"))
  } finally { warn.mockRestore(); await rm(root, { recursive: true, force: true }) }
})
