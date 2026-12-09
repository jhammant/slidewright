import Anthropic from '@anthropic-ai/sdk'
import type { BetaMessageParam, BetaToolResultBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages'
import type { ClaudeBackend, Emit, RunRequest, RunResult } from './backend'
import { renderInput } from './visual'
import { executeTool } from './editor-tool'

function apiParameters(req: RunRequest, messages: BetaMessageParam[]) {
  return {
    model: req.model || 'claude-opus-5-5', system: req.system, messages, max_tokens: 64000,
    thinking: { type: 'adaptive' as const }, output_config: { effort: 'high' as const }, cache_control: { type: 'ephemeral' as const },
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const,
    tools: [
      { type: 'text_editor_20250728' as const, name: 'str_replace_based_edit_tool' as const },
      { name: 'list_files', description: 'List deck-relative files recursively under a directory in the working copy.',
        eager_input_streaming: true, input_schema: { type: 'object' as const, properties: { path: { type: 'string' } }, additionalProperties: false } },
      ...(req.render ? [{ name: 'render_slides', description: 'Inspect fresh working-copy slide images, lint issues and overflow.',
        input_schema: { type: 'object' as const, properties: { ids: { type: 'array', items: { type: 'string' } } },
          required: ['ids'], additionalProperties: false } }] : [])
    ]
  }
}

function apiError(error: unknown) {
  if (error instanceof Anthropic.AuthenticationError) return 'Anthropic rejected the API key. Update it in Claude settings.'
  if (error instanceof Anthropic.PermissionDeniedError) return 'This account does not have permission for this request.'
  if (error instanceof Anthropic.NotFoundError) return 'The selected Claude model is unavailable to this account.'
  if (error instanceof Anthropic.RateLimitError) return 'Anthropic rate-limited this account. Try again later.'
  if (error instanceof Anthropic.APIConnectionError) return 'Could not connect to Anthropic.'
  if (error instanceof Anthropic.APIError) return 'Anthropic could not complete this request' + (error.status ? ' (HTTP ' + error.status + ')' : '') + '.'
  return error instanceof Error ? error.message : 'The API request failed.'
}

export class ApiBackend implements ClaudeBackend {
  id = 'api-key'
  constructor(private connect: () => Promise<Anthropic | undefined>) {}
  async available() {
    const ok = Boolean(await this.connect())
    return { ok, detail: ok ? 'API key configured' : 'Enter an Anthropic API key in Settings.' }
  }
  async run(req: RunRequest, emit: Emit, signal: AbortSignal): Promise<RunResult> {
    // Commit only protocol-complete turns. An interrupted tool call must never leave
    // a dangling tool_use in the history sent with the next user request.
    const messages = [...req.conversation.history]
    // Place the scoped source directly beside its render without charging for the HTML twice.
    let prompt = req.prompt
    for (const image of req.images) if (image.html) prompt = prompt.replace(image.html, () => '[See ' + image.file + ' below]')
    messages.push({ role: 'user', content: [
      { type: 'text', text: prompt },
      ...(req.documents ?? []).map(doc => ({ type: 'document' as const, title: doc.name, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: doc.bytes.toString('base64') } })),
      ...req.images.flatMap(image => [
        { type: 'text' as const, text: [image.file, image.html].filter(Boolean).join('\n') },
        { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: image.bytes.toString('base64') } }
      ])
    ] })
    try {
      const client = await this.connect()
      if (!client) throw new Error('Enter an Anthropic API key in Settings.')
      for (;;) {
        signal.throwIfAborted()
        const stream = client.beta.messages.stream(apiParameters(req, messages), { signal })
        stream.on('text', text => emit({ type: 'text', text }))
        const response = await stream.finalMessage()
        emit({ type: 'usage', input: response.usage.input_tokens, output: response.usage.output_tokens })
        messages.push({ role: 'assistant', content: response.content })
        if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') {
          const message = response.stop_reason === 'refusal' ? 'Claude declined this request. Try a different instruction.'
            : 'Claude reached the output limit. Ask for a smaller change.'
          const skipped = response.content.filter(b => b.type === 'tool_use').map(b => ({
            type: 'tool_result' as const, tool_use_id: b.id, is_error: true, content: 'The response stopped before this tool could run.'
          }))
          if (skipped.length) messages.push({ role: 'user', content: skipped })
          req.conversation.history = messages
          throw new Error(message)
        }
        if (response.stop_reason === 'end_turn') {
          req.conversation.history = messages
          emit({ type: 'done' })
          return { summary: response.content.filter(b => b.type === 'text').map(b => b.text).join('') }
        }
        if (response.stop_reason === 'pause_turn') continue
        if (response.stop_reason !== 'tool_use') throw new Error('Claude stopped before completing the edit.')
        const results: BetaToolResultBlockParam[] = []
        for (const block of response.content) {
          if (block.type !== 'tool_use') continue
          signal.throwIfAborted()
          const input = block.input as { command?: string; path?: string } | null
          if (block.name === 'render_slides' && req.render) {
            try {
              const { ids } = renderInput.parse(block.input)
              emit({ type: 'activity', text: 'Inspecting ' + ids.join(', ') })
              const { images, issues } = await req.render(ids)
              results.push({ type: 'tool_result', tool_use_id: block.id, content: [
                { type: 'text', text: JSON.stringify({ ids, issues }) },
                ...images.flatMap(img => [{ type: 'text' as const, text: img.file }, { type: 'image' as const,
                  source: { type: 'base64' as const, media_type: 'image/png' as const, data: img.bytes.toString('base64') } }])
              ] })
            } catch (error) { results.push({ type: 'tool_result', tool_use_id: block.id, is_error: true, content: (error as Error).message }) }
            continue
          }
          const verb = block.name === 'list_files' ? 'Listing' : input?.command === 'view' ? 'Reading' : 'Editing'
          emit({ type: 'activity', text: verb + ' ' + (typeof input?.path === 'string' ? input.path : 'files') })
          try {
            results.push({ type: 'tool_result', tool_use_id: block.id, content: await executeTool(req.cwd, block.name, block.input) })
          } catch (error) {
            results.push({ type: 'tool_result', tool_use_id: block.id, is_error: true, content: (error as Error).message })
          }
        }
        if (!results.length) throw new Error('Claude returned an empty tool request.')
        // Place the scoped source directly beside its render without charging for the HTML twice.
    let prompt = req.prompt
    for (const image of req.images) if (image.html) prompt = prompt.replace(image.html, () => '[See ' + image.file + ' below]')
    messages.push({ role: 'user', content: results })
        req.conversation.history = [...messages]
      }
    } catch (error) {
      const message = signal.aborted ? 'Stopped.' : apiError(error)
      emit({ type: 'error', text: message })
      throw new Error(message)
    }
  }
}
