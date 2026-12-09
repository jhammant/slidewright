import Anthropic from '@anthropic-ai/sdk'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiBackend } from '../src/main/features/claude/api'
import type { RunRequest } from '../src/main/features/claude/backend'
import { ClaudeCodeBackend, cliArgs, discoverCli, StreamParser } from '../src/main/features/claude/cli'
import { executeTool } from '../src/main/features/claude/editor-tool'
import { quote, terminalCommand } from '../src/main/features/claude/handoff'
import { costLine, type ClaudeEvent } from '../src/shared/claude'

const fixture = resolve('src/main/features/claude/__fixtures__/claude-code-stream.sample.jsonl')
const guard = resolve('src/main/features/claude/guard.cjs')
let root: string
let req: RunRequest
let events: ClaudeEvent[]
const emit = (event: ClaudeEvent) => events.push(event)
const signal = () => new AbortController().signal
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sw-backend-'))
  req = { cwd: root, system: 'Format rules', prompt: "Tighten 'this' $(touch unexpected)", scope: { kind: 'deck' },
    model: 'claude-opus-5-5', conversation: { history: [] }, images: [] }
  events = []
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('parses the complete recorded stream once, including tools, accounting, session and result', async () => {
  const parser = new StreamParser(emit)
  const sample = (await readFile(fixture, 'utf8')).trimEnd().split('\n')
  for (const line of sample) parser.line(line)

  expect(sample).toHaveLength(88)
  expect(parser.sessionId).toBe('00000000-0000-4000-8000-000000000010')
  expect(parser.result).toContain('I shortened')
  expect(events.flatMap(e => e.type === 'text' ? [e.text] : []).join('')).toContain(parser.result)
  expect(events).toContainEqual({ type: 'activity', text: 'Editing slides.html' })
  expect(events.filter(e => e.type === 'activity' && e.text === 'Editing slides.html')).toHaveLength(1)
  expect(events).toContainEqual({ type: 'cost', usd: 0.00133702, billing: 'plan' })
  expect(events).toContainEqual({ type: 'usage', input: 6, output: 624 })
})

it('says who pays: the Claude plan when Claude Code used no key, the key otherwise', () => {
  const cost = (init: object) => {
    const seen: ClaudeEvent[] = []
    const parser = new StreamParser(event => seen.push(event))
    parser.line(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', ...init }))
    parser.line(JSON.stringify({ type: 'result', result: 'ok', total_cost_usd: 0.1359 }))
    return seen.find(event => event.type === 'cost')
  }
  expect(cost({ apiKeySource: 'none' })).toEqual({ type: 'cost', usd: 0.1359, billing: 'plan' })
  expect(cost({ apiKeySource: 'ANTHROPIC_API_KEY' })).toEqual({ type: 'cost', usd: 0.1359, billing: 'key' })
  expect(cost({})).toEqual({ type: 'cost', usd: 0.1359, billing: 'unknown' })
  expect(costLine(0.1359, 'plan')).toBe('Included in your Claude plan: no charge. ($0.14 at API prices.)')
  expect(costLine(0.1359, 'key')).toBe('$0.14, charged to your API key.')
  expect(costLine(0.0013, 'unknown')).toBe('About $0.0013 at API prices.')
})

it('skips malformed JSON, new events and incomplete records', () => {
  const parser = new StreamParser(emit)
  for (const line of ['{', 'null', '42', '{"type":"new"}', '{"type":"stream_event","event":{}}']) parser.line(line)
  parser.line('{"type":"assistant","message":{"content":[{"type":"text","text":"Finished"}]}}')
  expect(events).toEqual([{ type: 'text', text: 'Finished' }])
})

it('discovers an override, then the login shell, then executable fallbacks in order', async () => {
  const lookup = vi.fn(async () => '/shell/claude')
  const found = vi.fn(async () => true)
  expect(await discoverCli('/custom', lookup, found)).toBe('/custom')
  expect(lookup).not.toHaveBeenCalled()
  expect(await discoverCli('', lookup, found)).toBe('/shell/claude')
  const exists = vi.fn(async (p: string) => p === '/usr/local/bin/claude')
  expect(await discoverCli('', lookup, exists, '/home/test')).toBe('/usr/local/bin/claude')
  expect(exists.mock.calls.flat()).toEqual(['/shell/claude', '/home/test/.claude/local/claude', '/home/test/.local/bin/claude',
    '/opt/homebrew/bin/claude', '/usr/local/bin/claude'])
})

it('passes model and resume as arguments and sends user text exclusively over stdin', async () => {
  req.conversation.sessionId = 'session-123'
  const args = cliArgs(req, guard)
  expect(args).toContain('--strict-mcp-config')
  expect(args).toContain('Read,Edit,Write,Glob,Grep')
  expect(args.slice(-4)).toEqual(['--model', req.model, '--resume', 'session-123'])
  expect(args.join(' ')).not.toContain(req.prompt)
  expect(args).not.toContain('--bare')
  const stub = join(root, 'cli stub')
  await writeFile(stub, '#!/bin/sh\ncat > received\ncat ' + quote(fixture), { mode: 0o700 })

  await new ClaudeCodeBackend(stub, guard).run(req, emit, signal())

  expect(await readFile(join(root, 'received'), 'utf8')).toBe(req.prompt)
  await expect(readFile(join(root, 'unexpected'))).rejects.toThrow()
  expect(events.at(-1)).toEqual({ type: 'done' })
})

it('explains CLI authentication failures and kills the subprocess on Stop', async () => {
  const stub = join(root, 'cli')
  await writeFile(stub, '#!/bin/sh\necho "Not logged in" >&2\nexit 1', { mode: 0o700 })
  const backend = new ClaudeCodeBackend(stub, guard)
  await expect(backend.run(req, emit, signal())).rejects.toThrow(/Run claude once in a terminal/)
  await writeFile(stub, '#!/bin/sh\nexec sleep 90')
  const controller = new AbortController()
  const running = backend.run(req, emit, controller.signal)
  setTimeout(() => controller.abort(), 30)
  await expect(running).rejects.toThrow('Stopped')
})

const editor = (input: unknown) => executeTool(root, 'str_replace_based_edit_tool', input)
it('views ranges, backs up overwritten files, inserts after a line and replaces exactly one match literally', async () => {
  const path = 'assets/text.txt'
  const create = { command: 'create', path, file_text: 'one\r\ntwo\r\none\r\n' }
  await editor(create)
  await editor({ ...create, file_text: 'rewritten' })
  const [backup] = await readdir(join(root, '.editor-backups'))
  expect(await readFile(join(root, '.editor-backups', backup!, path), 'utf8')).toBe(create.file_text)
  await editor(create)
  expect(await editor({ command: 'view', path, view_range: [2, 2] })).toBe('2\ttwo')
  const replace = { command: 'str_replace', path, new_str: '$&' }
  await expect(editor({ ...replace, old_str: 'absent' })).rejects.toThrow('No matching')
  await expect(editor({ ...replace, old_str: 'one' })).rejects.toThrow('Multiple')
  await editor({ ...replace, old_str: 'two' })
  await editor({ command: 'insert', path, insert_line: 1, insert_text: 'inserted' })
  expect(await readFile(join(root, path), 'utf8')).toBe('one\r\ninserted\r\n$&\r\none\r\n')
  expect(await executeTool(root, 'list_files', {})).toBe(path)
  await expect(executeTool(root, 'list_files', { arbitrary: true })).rejects.toThrow()
})

it('confines editor and list operations, including a symlink used as a parent', async () => {
  await symlink(tmpdir(), join(root, 'link'))
  for (const path of ['../outside', '%2e%2e%2foutside', '/etc/hosts', 'link/outside', '.claude/settings.json']) {
    await expect(editor({ command: 'create', path, file_text: 'no' })).rejects.toThrow()
    await expect(executeTool(root, 'list_files', { path })).rejects.toThrow()
  }
})

it('quotes every hand-off argument across shell expansion, spaces, quotes and newlines', async () => {
  const system = "Don't rewrite.\nKeep ids."
  const prompt = req.prompt + '\n`touch unexpected`'
  const stub = join(root, "cli ' substitute")
  await writeFile(stub, '#!/bin/sh\npwd > original-dir\nprintf "%s\\0" "$@" > args', { mode: 0o700 })
  const commandDir = await mkdtemp(join(root, 'terminal-'))
  const path = join(commandDir, 'open.command')
  await writeFile(path, terminalCommand(stub, root, system, prompt))
  await promisify(execFile)('/bin/sh', [path])
  expect((await readFile(join(root, 'args'), 'utf8')).split('\0')).toEqual(['--append-system-prompt', system, '--', prompt, ''])
  expect((await readFile(join(root, 'original-dir'), 'utf8')).trim()).toContain(root.split('/').at(-1))
  await expect(readFile(join(root, 'unexpected'))).rejects.toThrow()
})

// Exercise the installed SDK's real stream accumulator and serializer with local SSE responses.
function sse(reason: string, tool = false) {
  const usage = { input_tokens: 4, output_tokens: 2 }
  const block = tool ? { type: 'tool_use', name: 'list_files', id: 'tool-1', input: {} } : { type: 'text', text: '', citations: [] }
  const records = [
    { type: 'message_start', message: { id: 'm', model: req.model, type: 'message', role: 'assistant', content: [], stop_reason: null, usage } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta: tool ? { type: 'input_json_delta', partial_json: '{}' } : { type: 'text_delta', text: 'Updated.' } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: reason }, usage }, { type: 'message_stop' }
  ]
  return new Response(records.map(r => 'event: ' + r.type + '\ndata: ' + JSON.stringify(r) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } })
}

it('sends the required beta request, streams text, and carries complete tool history into a follow-up', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(sse('tool_use', true))
    .mockResolvedValueOnce(sse('end_turn')).mockResolvedValueOnce(sse('end_turn'))
  const backend = new ApiBackend(async () => new Anthropic({ apiKey: 'unit-test', fetch }))
  req.images = [{ file: 'intro.png', bytes: Buffer.from([0, 1]) }]

  await backend.run(req, emit, signal())
  await backend.run({ ...req, prompt: 'Once more' }, emit, signal())

  const init = fetch.mock.calls[0]![1]!
  const body = JSON.parse(String(init.body))
  expect(new Headers(init.headers).get('anthropic-beta')).toContain('server-side-fallback-2026-07-01')
  expect(body).toMatchObject({ model: 'claude-opus-5-5', stream: true, max_tokens: 64000, thinking: { type: 'adaptive' }, output_config: { effort: 'high' },
    cache_control: { type: 'ephemeral' }, fallbacks: 'default', tools: [
      { name: 'str_replace_based_edit_tool', type: 'text_editor_20250728' }, { name: 'list_files', eager_input_streaming: true }
    ] })
  for (const field of ['temperature', 'top_p', 'top_k', 'budget_tokens', 'tool_choice']) expect(body).not.toHaveProperty(field)
  expect(body.messages[0].content.at(-1)).toMatchObject({ type: 'image', source: { media_type: 'image/png' } })
  const history = JSON.parse(String(fetch.mock.calls[2]![1]!.body)).messages
  expect(history.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user'])
  expect(history[1].content[0]).toMatchObject({ type: 'tool_use', id: 'tool-1' })
  expect(history[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tool-1' })
  expect(events).toContainEqual({ type: 'text', text: 'Updated.' })
})

it.each([['refusal', 'declined'], ['max_tokens', 'output limit']])('handles %s before executing any tool', async (reason, message) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(sse(reason!, true))
  const backend = new ApiBackend(async () => new Anthropic({ apiKey: 'unit-test', fetch }))
  await expect(backend.run(req, emit, signal())).rejects.toThrow(message)
  expect(events.some(e => e.type === 'activity')).toBe(false)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('the CLI pre-tool hook restricts reads and edits to ordinary paths in the working copy', async () => {
  const check = (name: string, file: string) => new Promise<number | null>((done, fail) => {
    const child = spawn(process.execPath, [guard, root], { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('error', fail); child.on('close', done)
    child.stdin.end(JSON.stringify({ tool_name: name, tool_input: { file_path: file } }))
  })
  await symlink(tmpdir(), join(root, 'outside'))
  expect(await check('Edit', 'slides.html')).toBe(0)
  for (const file of ['../slides.html', join(root, 'outside', 'slides.html'), '.claude/settings.json']) {
    expect(await check('Edit', file)).toBe(2)
  }
  expect(await check('Bash', 'slides.html')).toBe(2)
})

it('returns fresh working-copy renders and lint results in the matching tool_result', async () => {
  const first = await sse('tool_use', true).text()
  const records = first.replace('"name":"list_files"', '"name":"render_slides"')
    .replace('"partial_json":"{}"', '"partial_json":' + JSON.stringify('{"ids":["s-1"]}'))
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(records, { headers: { 'content-type': 'text/event-stream' } }))
    .mockResolvedValueOnce(sse('end_turn'))
  req.render = vi.fn(async () => ({ images: [{ file: 's-1.png', bytes: Buffer.from('fresh') }],
    issues: [{ slide: 's-1', severity: 'error' as const, message: 'Content overflows the slide.' }] }))
  await new ApiBackend(async () => new Anthropic({ apiKey: 'unit-test', fetch })).run(req, emit, signal())
  const body = JSON.parse(String(fetch.mock.calls[1]![1]!.body))
  expect(req.render).toHaveBeenCalledWith(['s-1'])
  expect(body.tools.at(-1).name).toBe('render_slides')
  const result = body.messages.at(-1).content[0]
  expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'tool-1' })
  expect(result.content[0].text).toContain('Content overflows')
  expect(result.content.at(-1).source.data).toBe(Buffer.from('fresh').toString('base64'))
})
