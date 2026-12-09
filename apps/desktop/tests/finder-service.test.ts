import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installService, removeService, serviceInstalled, workflowContents } from '../scripts/finder-service.mjs'

const appPath = `/Applications/Jon's "Slides" & <Decks> $(date).app`
const name = 'Edit in Slidewright.workflow'
let directory: string
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'sw-services-')) })
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

it.skipIf(process.platform !== 'darwin')('builds two macOS plists with one Finder service and one shell action', () => {
  const files = workflowContents(appPath)
  const parse = (input: string) => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], { input, encoding: 'utf8' }))

  const info = parse(files['Info.plist'])
  const workflow = parse(files['document.wflow'])

  expect(info.NSServices).toEqual([{ NSMenuItem: { default: 'Edit in Slidewright' }, NSMessage: 'runWorkflowAsService',
    NSRequiredContext: { NSApplicationIdentifier: 'com.apple.finder' }, NSIconName: 'NSActionTemplate',
    NSBackgroundColorName: 'background', NSSendFileTypes: ['public.folder', 'public.html',
      'org.openxmlformats.presentationml.presentation', 'com.adobe.pdf', 'net.daringfireball.markdown'] }])
  expect(workflow).toMatchObject({ AMApplicationVersion: '2.10', AMDocumentVersion: '2',
    workflowMetaData: { workflowTypeIdentifier: 'com.apple.Automator.servicesMenu',
      serviceInputTypeIdentifier: 'com.apple.Automator.fileSystemObject', serviceOutputTypeIdentifier: 'com.apple.Automator.nothing',
      serviceProcessesInput: false, serviceApplicationBundleID: 'com.apple.finder',
      serviceApplicationPath: '/System/Library/CoreServices/Finder.app', presentationMode: 15 } })
  expect(workflow.actions).toHaveLength(1)
  const action = workflow.actions[0].action
  expect(action).toMatchObject({ ActionBundlePath: '/System/Library/Automator/Run Shell Script.action',
    ActionName: 'Run Shell Script', BundleIdentifier: 'com.apple.RunShellScript', 'Class Name': 'RunShellScriptAction',
    AMAccepts: { Types: ['com.apple.cocoa.string'] }, AMProvides: { Types: ['com.apple.cocoa.string'] },
    ActionParameters: { shell: '/bin/zsh', inputMethod: 1 }, arguments: expect.any(Object) })
  expect(new Set([action.InputUUID, action.OutputUUID, action.UUID]).size).toBe(3)
  const script = action.ActionParameters.COMMAND_STRING
  expect(script).toBe("/usr/bin/open -a '/Applications/Jon'\\''s \"Slides\" & <Decks> $(date).app' \"$@\"")
  const selection = ['/tmp/space here', "/tmp/two'$*.md"]
  // Substitute a printing command for open so the real shell can verify the argv boundaries.
  const printed = execFileSync('/bin/zsh', ['-fc', script.replace('/usr/bin/open', "printf '%s\\0'"), 'workflow', ...selection])
  expect(printed.toString().split('\0')).toEqual(['-a', appPath, ...selection, ''])
})

it('installs, retargets and removes only the named workflow and refreshes after each change', async () => {
  const sibling = join(directory, 'Another.workflow')
  const refresh = vi.fn(async () => {})
  await mkdir(sibling)
  await writeFile(join(sibling, 'keep'), 'original')
  expect(await serviceInstalled(appPath, directory)).toBe(false)

  await installService(appPath, directory, refresh)
  expect(await serviceInstalled(appPath, directory)).toBe(true)
  const moved = '/Users/example/Applications/Slidewright.app'
  await installService(moved, directory, refresh)
  expect(await serviceInstalled(appPath, directory)).toBe(false)
  expect(await serviceInstalled(moved, directory)).toBe(true)
  await removeService(directory, refresh)

  expect(await serviceInstalled(moved, directory)).toBe(false)
  expect(await readdir(directory)).toEqual(['Another.workflow'])
  expect(await readFile(join(sibling, 'keep'), 'utf8')).toBe('original')
  expect(refresh).toHaveBeenCalledTimes(3)
})

it('refuses a linked Contents directory without overwriting a sibling', async () => {
  const sibling = join(directory, 'Another.workflow')
  await mkdir(sibling)
  await mkdir(join(directory, name))
  await symlink(sibling, join(directory, name, 'Contents'))

  await expect(installService(appPath, directory, async () => {})).rejects.toThrow(/A different.*Quick Action already exists/)

  expect(await readdir(sibling)).toEqual([])
})

it('preserves an unmarked same-named workflow even if its plists match the generated ones', async () => {
  const contents = join(directory, name, 'Contents')
  const files = workflowContents(appPath)
  const refresh = vi.fn(async () => {})
  await mkdir(contents, { recursive: true })
  await writeFile(join(contents, 'Info.plist'), files['Info.plist'])
  await writeFile(join(contents, 'document.wflow'), files['document.wflow'])

  const installed = await serviceInstalled(appPath, directory)
  await expect(installService('/Moved.app', directory, refresh)).rejects.toThrow("A different 'Edit in Slidewright' Quick Action already exists")
  await removeService(directory, refresh)

  expect(installed).toBe(false)
  expect(await readdir(contents)).toEqual(['Info.plist', 'document.wflow'])
  for (const file of ['Info.plist', 'document.wflow'] as const) expect(await readFile(join(contents, file), 'utf8')).toBe(files[file])
  expect(refresh).not.toHaveBeenCalled()
})
