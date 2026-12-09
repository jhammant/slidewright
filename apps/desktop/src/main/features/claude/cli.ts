import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { atomicWrite } from '../../files'
import type { ClaudeBackend, Emit, RunRequest, RunResult } from './backend'
import type { Billing } from '../../../shared/claude'
import { quote } from './handoff'

const exec = promisify(execFile)
const loginHelp = 'Run claude once in a terminal to sign in, then try again.'
const executable = async (path: string) => {
  try { await access(path, constants.X_OK); return isAbsolute(path) && (await stat(path)).isFile() } catch { return false }
}
const shellLookup = async () => {
  if (process.platform === 'win32') {
    return (await exec('where.exe', ['claude.exe'], { timeout: 5000 })).stdout.trim().split(/\r?\n/)[0] ?? ''
  }
  const { stdout } = await exec(process.env.SHELL || '/bin/sh', ['-lic', 'command -v claude'], { timeout: 5000 })
  return stdout.trim().split(/\r?\n/).at(-1) ?? ''
}

export async function discoverCli(override: string, lookup = shellLookup, exists = executable, home = homedir()) {
  if (override) {
    const path = override.startsWith('~/') ? join(home, override.slice(2)) : override
    return await exists(path) ? path : ''
  }
  const shell = await lookup().catch(() => '')
  for (const path of [shell, ...(process.platform === 'win32' ? [join(home, '.local/bin/claude.exe')] : []), join(home, '.claude/local/claude'), join(home, '.local/bin/claude'),
    '/opt/homebrew/bin/claude', '/usr/local/bin/claude']) {
    if (path && await exists(path)) return path
  }
  return ''
}

export async function testCli(path: string) {
  const detected = await discoverCli(path)
  if (!detected) return { detected, version: 'Claude Code was not found.' }
  try {
    const { stdout } = await exec(detected, ['--version'], { timeout: 5000 })
    return { detected, version: stdout.trim().slice(0, 160) }
  } catch { return { detected, version: 'Could not run Claude Code. Check the executable path.' } }
}

export function guardedTools(cwd: string, guard: string) {
  const command = ['env', 'ELECTRON_RUN_AS_NODE=1', quote(process.execPath), quote(guard), quote(cwd)].join(' ')
  return ['--restricted', '--safe-mode', '--disable-slash-commands', '--no-chrome', '--permission-mode', 'acceptEdits', '--tools', 'Read,Edit,Write,Glob,Grep', '--strict-mcp-config',
    '--settings', JSON.stringify({ hooks: { PreToolUse: [
      { matcher: '.*', hooks: [{ type: 'command', command }] }
    ] } })]
}

export function cliArgs(request: RunRequest, guard: string) {
  return ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    ...guardedTools(request.cwd, guard), '--append-system-prompt', request.system,
    ...(request.model ? ['--model', request.model] : []),
    ...(request.conversation.sessionId ? ['--resume', request.conversation.sessionId] : [])]
}

const verbs: Record<string, string> = { Read: 'Reading', Edit: 'Editing', Write: 'Writing', Glob: 'Listing', Grep: 'Searching' }
export class StreamParser {
  sessionId?: string
  result?: string
  error?: string
  private blocks = new Map<number, { name: string; json: string }>()
  private streamed = false
  /** Claude Code says which key it used: 'none' means the signed-in Claude plan. */
  private billing: Billing = 'unknown'
  private toolIds = new Set<string>()
  constructor(private emit: Emit) {}

  line(raw: string) {
    let m
    try { m = JSON.parse(raw) } catch { return }
    if (!m || typeof m !== 'object') return
    if ((m.type === 'result' || (m.type === 'system' && m.subtype === 'init')) && typeof m.session_id === 'string') this.sessionId = m.session_id
    if (m.type === 'system' && m.subtype === 'init' && typeof m.apiKeySource === 'string') this.billing = m.apiKeySource === 'none' ? 'plan' : 'key'
    const e = m.event
    if (m.type === 'stream_event' && e) {
      if (e.type === 'message_start') { this.streamed = false; this.blocks.clear() }
      if (e.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
        this.blocks.set(e.index, { name: e.content_block.name, json: '' })
        this.toolIds.add(e.content_block.id)
      }
      if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && typeof e.delta.text === 'string') {
        this.emit({ type: 'text', text: e.delta.text }); this.streamed = true
      }
      const block = this.blocks.get(e.index)
      if (block && e.delta?.type === 'input_json_delta') block.json += e.delta.partial_json
      if (block && e.type === 'content_block_stop') {
        let input
        try { input = JSON.parse(block.json) } catch { /* still show the tool name */ }
        this.activity(block.name, input)
        this.blocks.delete(e.index)
      }
    }
    if (m.type === 'assistant' && Array.isArray(m.message?.content)) {
      for (const block of m.message.content) {
        if (block?.type === 'text' && !this.streamed && typeof block.text === 'string') this.emit({ type: 'text', text: block.text })
        if (block?.type === 'tool_use' && !this.toolIds.has(block.id)) this.activity(block.name, block.input)
      }
    }
    if (m.type !== 'result') return
    this.result = typeof m.result === 'string' ? m.result : ''
    if (m.is_error) this.error = this.result || 'Claude Code reported an error.'
    if (typeof m.total_cost_usd === 'number') this.emit({ type: 'cost', usd: m.total_cost_usd, billing: this.billing })
    if (m.usage) this.emit({ type: 'usage', input: m.usage.input_tokens ?? 0, output: m.usage.output_tokens ?? 0 })
  }

  private activity(name: string, input?: { file_path?: string; path?: string }) {
    const file = input?.file_path ?? input?.path
    if (Object.hasOwn(verbs, name)) this.emit({ type: 'activity', text: verbs[name] + (typeof file === 'string' ? ' ' + basename(file) : ' files') })
  }
}

export class ClaudeCodeBackend implements ClaudeBackend {
  id = 'claude-code'
  constructor(private path: string, private guard: string) {}
  async available() { return { ok: await executable(this.path), detail: this.path || 'Claude Code was not found.' } }
  async run(req: RunRequest, emit: Emit, signal: AbortSignal): Promise<RunResult> {
    try {
      let prompt = req.prompt
      for (const [index, doc] of (req.documents ?? []).entries()) {
        const file = 'sources/attachment-' + (index + 1) + '.pdf'
        await atomicWrite(req.cwd, file, doc.bytes)
        prompt += '\nAttached PDF: ' + file + ' (' + doc.name + ')'
      }
      for (const image of req.images) {
        await atomicWrite(req.cwd, image.file, image.bytes)
        prompt += '\nRendered slide PNG: ' + image.file
      }
      signal.throwIfAborted()
      const child = spawn(this.path, cliArgs(req, this.guard), { cwd: req.cwd, shell: false, env: {
        ...process.env, DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
      } })
      let timer: NodeJS.Timeout | undefined
      const abort = () => { child.kill(); timer = setTimeout(() => child.kill('SIGKILL'), 1200); timer.unref() }
      signal.addEventListener('abort', abort, { once: true })
      const parser = new StreamParser(emit)
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', line => {
        parser.line(line)
        if (parser.sessionId) req.conversation.sessionId = parser.sessionId
      })
      let stderr = ''
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-8192) })
      child.stdin.on('error', () => { /* close/error carries the process outcome */ })
      const closed = new Promise<number | null>((resolve, reject) => {
        child.once('error', reject); child.once('close', resolve)
      })
      child.stdin.end(prompt)
      try {
        const code = await closed
        signal.throwIfAborted()
        if (code !== 0 || parser.error || parser.result === undefined) {
          const auth = /not logged in|authenticate|sign in|login|\/login/i.test(stderr + (parser.error ?? ''))
          throw new Error((auth ? 'Claude Code needs a login.' : 'Claude Code did not finish successfully.') + ' ' + loginHelp)
        }
        emit({ type: 'done' })
        return { summary: parser.result, sessionId: parser.sessionId }
      } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); lines.close() }
    } catch (error) {
      const message = signal.aborted ? 'Stopped.' : error instanceof Error ? error.message : 'Claude Code failed. ' + loginHelp
      emit({ type: 'error', text: message })
      throw new Error(message)
    }
  }
}
