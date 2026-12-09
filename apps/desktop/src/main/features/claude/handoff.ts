import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

export const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'"

export function terminalCommand(cli: string, deck: string, system: string, prompt: string, tools: string[] = []) {
  return ['#!/bin/sh', 'set -eu', 'rm -f -- "$0"', 'rmdir -- "$(dirname "$0")" || true',
    'cd -- ' + quote(deck), 'exec ' + [cli, ...tools, '--append-system-prompt', system, '--', prompt].map(quote).join(' '), ''].join('\n')
}
export async function openTerminal(cli: string, deck: string, system: string, prompt: string, tools: string[] = []) {
  if (process.platform === 'win32') {
    if (!cli.toLowerCase().endsWith('.exe')) throw new Error('Choose the native Claude Code .exe in Settings.')
    // Start-Process takes one Windows command line. Pass it as data in the environment
    // so the request is never parsed as PowerShell or cmd.exe source.
    const arg = (text: string) => '"' + text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"'
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Start-Process -FilePath $env:SW_TERMINAL_CLI -WorkingDirectory $env:SW_TERMINAL_DECK -ArgumentList $env:SW_TERMINAL_ARGS'],
    { env: { ...process.env, SW_TERMINAL_CLI: cli, SW_TERMINAL_DECK: deck,
      SW_TERMINAL_ARGS: [...tools, '--append-system-prompt', system, '--', prompt].map(arg).join(' ') } })
    return
  }
  if (process.platform !== 'darwin') {
    const child = spawn('x-terminal-emulator', ['-e', cli, ...tools, '--append-system-prompt', system, '--', prompt],
      { cwd: deck, detached: true, stdio: 'ignore' })
    await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
    child.unref()
    return
  }
  const dir = await mkdtemp(join(tmpdir(), 'slidewright-terminal-'))
  try {
    const path = join(dir, 'Continue in Claude Code.command')
    await writeFile(path, terminalCommand(cli, deck, system, prompt, tools), { mode: 0o700, flag: 'wx' })
    await promisify(execFile)('/usr/bin/open', ['-a', 'Terminal', path])
  } catch (error) { await rm(dir, { recursive: true, force: true }); throw error }
}
