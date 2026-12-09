import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const title = 'Edit in Slidewright'
const bundleName = title + '.workflow'
const marker = '.slidewright-owner'
const owner = 'app.slidewright.desktop/finder-service\n'

export class WorkflowConflict extends Error {
  constructor(directory) {
    super("A different 'Edit in Slidewright' Quick Action already exists in " + directory + ". Rename it in Finder to install Slidewright’s action.")
  }
}

const finder = 'com.apple.finder'
const finderPath = '/System/Library/CoreServices/Finder.app'
const fileTypes = ['public.folder', 'public.html', 'org.openxmlformats.presentationml.presentation', 'com.adobe.pdf', 'net.daringfireball.markdown']
const refreshServices = () => promisify(execFile)('/System/Library/CoreServices/pbs', ['-update'])
export const servicesDirectory = () => join(homedir(), 'Library/Services')

function xml(value) {
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>'
  if (typeof value === 'number') return '<integer>' + value + '</integer>'
  if (typeof value === 'string') return '<string>' + value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;') + '</string>'
  if (Array.isArray(value)) return '<array>\n' + value.map(xml).join('\n') + '\n</array>'
  // Keys are fixed Automator metadata. Only string values contain the application path.
  return '<dict>\n' + Object.entries(value).map(([key, v]) => '<key>' + key + '</key>' + xml(v)).join('\n') + '\n</dict>'
}

function plist(value) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n' + xml(value) + '\n</plist>\n'
}

export function workflowContents(appPath) {
  if (!isAbsolute(appPath) || /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(appPath)) throw new Error('Choose an absolute application path that can be stored in a plist.')
  const script = "/usr/bin/open -a '" + appPath.replaceAll("'", "'\\''") + "' \"$@\""
  const input = 'com.apple.Automator.fileSystemObject'
  const output = 'com.apple.Automator.nothing'
  const strings = { Container: 'List', Types: ['com.apple.cocoa.string'] }
  const defaults = { inputMethod: 0, CheckedForUserDefaultShell: false, source: '', COMMAND_STRING: '', shell: '/bin/sh' }
  const actionPath = '/System/Library/Automator/Run Shell Script.action'
  const action = {
    AMAccepts: { ...strings, Optional: true }, AMProvides: strings, AMApplication: ['Automator'], AMActionVersion: '2.0.3',
    ActionBundlePath: actionPath, ActionName: 'Run Shell Script', BundleIdentifier: 'com.apple.RunShellScript',
    ActionParameters: { ...defaults, inputMethod: 1, COMMAND_STRING: script, shell: '/bin/zsh' },
    AMParameterProperties: Object.fromEntries(Object.keys(defaults).map(key => [key, {}])),
    arguments: Object.fromEntries(Object.entries(defaults).map(([name, value], i) =>
      [i, { name, 'default value': value, required: '0', type: '0', uuid: String(i) }])),
    'Class Name': 'RunShellScriptAction', CFBundleVersion: '2.0.3', Category: ['AMCategoryUtilities'],
    CanShowSelectedItemsWhenRun: false, CanShowWhenRun: true, UnlocalizedApplications: ['Automator'],
    Keywords: ['Shell', 'Script', 'Command', 'Run', 'Unix'], conversionLabel: 0, isViewVisible: 1,
    location: '309.000000:305.000000', nibPath: actionPath + '/Contents/Resources/Base.lproj/main.nib',
    InputUUID: 'C28B3076-8EAA-4896-B48C-9021229821A7', OutputUUID: 'D1600CA5-A513-4D3C-9C51-C10A62B3BB5D',
    UUID: 'C59DB0B1-12F4-4D49-8659-BB1E2FBA28A3'
  }
  return {
    [marker]: owner,
    'Info.plist': plist({ NSServices: [{ NSMenuItem: { default: title }, NSMessage: 'runWorkflowAsService',
      NSRequiredContext: { NSApplicationIdentifier: finder }, NSSendFileTypes: fileTypes,
      NSIconName: 'NSActionTemplate', NSBackgroundColorName: 'background' }] }),
    'document.wflow': plist({ AMApplicationBuild: '534', AMApplicationVersion: '2.10', AMDocumentVersion: '2',
      actions: [{ action, isViewVisible: true }], connectors: {}, workflowMetaData: {
        workflowTypeIdentifier: 'com.apple.Automator.servicesMenu', serviceInputTypeIdentifier: input, inputTypeIdentifier: input,
        serviceOutputTypeIdentifier: output, outputTypeIdentifier: output, serviceProcessesInput: false, processesInput: false,
        serviceApplicationBundleID: finder, applicationBundleID: finder, serviceApplicationPath: finderPath,
        applicationPath: finderPath, applicationPaths: [finderPath], applicationBundleIDsByPath: { [finderPath]: finder },
        systemImageName: 'NSActionTemplate', useAutomaticInputType: false, presentationMode: 15
      } })
  }
}

async function ownedBundle(bundle) {
  const contents = join(bundle, 'Contents')
  const stamp = join(contents, marker)
  try {
    return (await lstat(bundle)).isDirectory() && (await lstat(contents)).isDirectory() &&
      (await lstat(stamp)).isFile() && await readFile(stamp, 'utf8') === owner
  } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

export async function serviceInstalled(appPath, directory) {
  const bundle = join(directory, bundleName)
  if (!await ownedBundle(bundle)) return false
  const contents = join(bundle, 'Contents')
  try {
    for (const [file, expected] of Object.entries(workflowContents(appPath))) {
      const path = join(contents, file)
      if (!(await lstat(path)).isFile() || await readFile(path, 'utf8') !== expected) return false
    }
    return true
  } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

export async function installService(appPath, directory, refresh = refreshServices) {
  const files = workflowContents(appPath)
  await mkdir(directory, { recursive: true })
  const bundle = join(directory, bundleName)
  const contents = join(bundle, 'Contents')
  let created = false
  try {
    await mkdir(bundle)
    created = true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    if (!await ownedBundle(bundle)) throw new WorkflowConflict(directory)
  }
  if (created) {
    try {
      await mkdir(contents)
      await writeFile(join(contents, marker), files[marker], { flag: 'wx' })
    } catch (error) {
      await rm(bundle, { recursive: true, force: true })
      throw error
    }
  }
  // Publish the service menu declaration after its action is in place.
  for (const file of ['document.wflow', 'Info.plist']) {
    const temp = join(contents, randomUUID() + '.tmp')
    try {
      await writeFile(temp, files[file], { flag: 'wx' })
      await rename(temp, join(contents, file))
    } finally { await rm(temp, { force: true }) }
  }
  await refresh()
}

export async function removeService(directory, refresh = refreshServices) {
  const bundle = join(directory, bundleName)
  if (!await ownedBundle(bundle)) return
  await rm(bundle, { force: true, recursive: true })
  await refresh()
}
