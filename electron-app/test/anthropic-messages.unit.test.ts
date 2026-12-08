import { describe, expect, it } from 'vitest'
import {
  ANTHROPIC_DEFAULT_MAX_TOKENS,
  ANTHROPIC_MAX_TOKENS_FALLBACKS,
  anthropicMaxTokensFallback,
  applyAnthropicStreamEvent,
  buildAnthropicMessagesBody,
  createAnthropicStreamState,
} from '../src/lib/anthropicMessages'
import { wireThinkLevel, type OpenRouterMessage } from '../src/lib/openrouter'
import { supportsMaxThinkLevel } from '../src/lib/llmProviders'
import { defaults } from '../src/lib/settings'
import { toOllamaThinkBodyValue } from '../src/lib/ollama'
import { responsesReasoningEffort } from '../src/lib/openResponses'

const messages: OpenRouterMessage[] = [
  { role: 'user', content: 'hi' },
  { role: 'assistant', content: 'hello', tool_calls: undefined },
]

describe('buildAnthropicMessagesBody', () => {
  it('always sends a positive max_tokens', () => {
    expect(buildAnthropicMessagesBody({ model: 'm', messages }).max_tokens).toBe(
      ANTHROPIC_DEFAULT_MAX_TOKENS,
    )
  })

  it('honors an explicit maxTokens', () => {
    expect(buildAnthropicMessagesBody({ model: 'm', messages, maxTokens: 4096 }).max_tokens).toBe(
      4096,
    )
  })

  it('falls back to the default for a non-positive maxTokens', () => {
    for (const bad of [0, -1, undefined]) {
      expect(buildAnthropicMessagesBody({ model: 'm', messages, maxTokens: bad }).max_tokens).toBe(
        ANTHROPIC_DEFAULT_MAX_TOKENS,
      )
    }
  })
})

type BodyMessage = { role: string; content: Array<{ type: string; cache_control?: unknown }> }

function bodyMessages(msgs: OpenRouterMessage[]): BodyMessage[] {
  return buildAnthropicMessagesBody({ model: 'm', messages: msgs }).messages as BodyMessage[]
}

function marked(msgs: BodyMessage[]): string[] {
  const out: string[] = []
  msgs.forEach((m, i) =>
    m.content.forEach((b, j) => {
      if (b.cache_control) out.push(`${i}:${j}`)
    }),
  )
  return out
}

const loopHistory: OpenRouterMessage[] = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'fix the bug' },
  {
    role: 'assistant',
    content: '',
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
  },
  { role: 'tool', content: 'file text', tool_call_id: 'c1', name: 'read_file' },
  {
    role: 'assistant',
    content: '',
    tool_calls: [{ id: 'c2', type: 'function', function: { name: 'edit_code', arguments: '{}' } }],
  },
  { role: 'tool', content: 'ok', tool_call_id: 'c2', name: 'edit_code' },
]

describe('conversation cache breakpoints', () => {
  it('marks the end of the request and where the previous round ended', () => {
    // user, assistant, user(result c1), assistant, user(result c2)
    expect(marked(bodyMessages(loopHistory))).toEqual(['2:0', '4:0'])
  })

  it('marks only the end when messages[len-3] is an assistant message', () => {
    const msgs = bodyMessages(loopHistory.slice(0, 5))
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(marked(msgs)).toEqual(['3:0'])
  })

  it('marks a single-message request once', () => {
    expect(marked(bodyMessages([{ role: 'user', content: 'hi' }]))).toEqual(['0:0'])
  })

  it('does not double-mark an image that is already the last block, and stays within 4', () => {
    const img: OpenRouterMessage = {
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }],
    }
    const body = buildAnthropicMessagesBody({
      model: 'm',
      messages: [...loopHistory.slice(0, 4), loopHistory[4], img],
    })
    const msgs = body.messages as BodyMessage[]
    const last = msgs[msgs.length - 1]
    expect(last.content[last.content.length - 1]).toMatchObject({
      type: 'image',
      cache_control: { type: 'ephemeral' },
    })
    const system = body.system as Array<{ cache_control?: unknown }>
    const total = marked(msgs).length + system.filter((b) => b.cache_control).length
    expect(total).toBeLessThanOrEqual(4)
  })
})

describe('max think level', () => {
  it('reaches a Custom Messages endpoint as effort max', () => {
    const level = wireThinkLevel('max', { apiStyle: 'messages' })
    const body = buildAnthropicMessagesBody({ model: 'm', messages, thinkLevel: level })
    expect(body.output_config).toEqual({ effort: 'max' })
  })

  it('is sent as high everywhere else, OpenCode Go Messages models included', () => {
    // OpenCode Go has no Custom route, so it is the `undefined` case.
    for (const custom of [undefined, { apiStyle: 'chat-completions' as const }]) {
      expect(wireThinkLevel('max', custom)).toBe('high')
    }
    const goBody = buildAnthropicMessagesBody({
      model: 'minimax-m3',
      messages,
      thinkLevel: wireThinkLevel('max', undefined),
    })
    expect(goBody.output_config).toEqual({ effort: 'high' })
    expect(responsesReasoningEffort('max')).toBe('high')
    expect(toOllamaThinkBodyValue('max')).toBe('high')
  })

  it('leaves the other levels alone', () => {
    for (const level of ['off', 'low', 'medium', 'high', 'on'] as const) {
      expect(wireThinkLevel(level, undefined)).toBe(level)
    }
  })

  it('is offered only for a Custom provider set to Messages', () => {
    const profile = { ...defaults.customProviders[0]!, id: 'p1', apiStyle: 'messages' as const }
    const custom = { ...defaults, customProviders: [profile], activeCustomProviderId: 'p1' }
    expect(supportsMaxThinkLevel({ ...custom, llmProvider: 'custom' })).toBe(true)
    expect(supportsMaxThinkLevel({ ...custom, llmProvider: 'opencode-go' })).toBe(false)
    const chat = { ...profile, apiStyle: 'chat-completions' as const }
    expect(
      supportsMaxThinkLevel({ ...custom, customProviders: [chat], llmProvider: 'custom' }),
    ).toBe(false)
  })
})

describe('anthropicMaxTokensFallback', () => {
  it('uses the first rung of the ladder', () => {
    expect(anthropicMaxTokensFallback(400, 'max_tokens: 16384 > 8192', 16384, 0)).toBe(
      ANTHROPIC_MAX_TOKENS_FALLBACKS[0],
    )
  })

  it('walks one rung per rejection', () => {
    expect(anthropicMaxTokensFallback(400, 'max_tokens: 8192 > 4096', 8192, 1)).toBe(
      ANTHROPIC_MAX_TOKENS_FALLBACKS[1],
    )
  })

  it('is case-insensitive on the provider wording', () => {
    expect(anthropicMaxTokensFallback(400, 'MAX_TOKENS exceeds limit', 16384, 0)).toBe(
      ANTHROPIC_MAX_TOKENS_FALLBACKS[0],
    )
  })

  it('gives up once the ladder is exhausted', () => {
    expect(anthropicMaxTokensFallback(400, 'max_tokens: 4096 > 4096', 4096, 2)).toBeNull()
  })

  it('never steps up', () => {
    // A current cap already at/below the next rung is not a rejection we can fix.
    expect(anthropicMaxTokensFallback(400, 'max_tokens: 8192 > 8192', 8192, 0)).toBeNull()
  })

  it('ignores a negative step', () => {
    expect(anthropicMaxTokensFallback(400, 'max_tokens: 16384 > 8192', 16384, -1)).toBeNull()
  })

  it('does not retry a non-400 status', () => {
    for (const status of [401, 429, 500, 503]) {
      expect(anthropicMaxTokensFallback(status, 'max_tokens too large', 16384, 0)).toBeNull()
    }
  })

  it('does not retry a 400 that is not about max_tokens', () => {
    expect(anthropicMaxTokensFallback(400, 'invalid_request_error: messages', 16384, 0)).toBeNull()
  })
})

describe('applyAnthropicStreamEvent', () => {
  it('captures stop_reason from message_delta', () => {
    const state = createAnthropicStreamState()
    applyAnthropicStreamEvent(state, {
      type: 'message_delta',
      delta: { stop_reason: 'max_tokens' },
      usage: { output_tokens: 12 },
    })
    expect(state.stopReason).toBe('max_tokens')
  })

  it('captures stop_reason from message_stop', () => {
    const state = createAnthropicStreamState()
    applyAnthropicStreamEvent(state, { type: 'message_stop', message: { stop_reason: 'end_turn' } })
    expect(state.stopReason).toBe('end_turn')
  })

  it('keeps stop_reason from message_stop when message_delta has none', () => {
    const state = createAnthropicStreamState()
    applyAnthropicStreamEvent(state, {
      type: 'message_delta',
      delta: {},
      usage: { output_tokens: 1 },
    })
    applyAnthropicStreamEvent(state, {
      type: 'message_stop',
      message: { stop_reason: 'max_tokens' },
    })
    expect(state.stopReason).toBe('max_tokens')
  })

  it('accumulates tool_use input across deltas', () => {
    const state = createAnthropicStreamState()
    applyAnthropicStreamEvent(state, {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file' },
    })
    applyAnthropicStreamEvent(state, {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"path":' },
    })
    applyAnthropicStreamEvent(state, {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '"a.ts"}' },
    })
    applyAnthropicStreamEvent(state, { type: 'message_stop', message: { stop_reason: 'tool_use' } })
    expect(state.toolCalls).toHaveLength(1)
    expect(state.toolCalls[0].id).toBe('toolu_1')
    expect(state.toolCalls[0].function.name).toBe('read_file')
    expect(state.toolCalls[0].function.arguments).toBe('{"path":"a.ts"}')
    expect(state.stopReason).toBe('tool_use')
  })
})

describe('thinking carried between rounds', () => {
  it('keeps thinking text and signature from the stream, redacted blocks included', () => {
    const state = createAnthropicStreamState()
    const events = [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'a' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'b' } },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'SIG' },
      },
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'redacted_thinking', data: 'RED' },
      },
    ]
    for (const e of events) applyAnthropicStreamEvent(state, e)
    expect(state.reasoning).toBe('ab')
    expect(state.reasoningItems).toEqual([
      { format: 'anthropic', block: { type: 'thinking', thinking: 'ab', signature: 'SIG' } },
      { format: 'anthropic', block: { type: 'redacted_thinking', data: 'RED' } },
    ])
  })

  it('puts signed thinking first, and drops unsigned and foreign items', () => {
    const body = buildAnthropicMessagesBody({
      model: 'm',
      messages: [
        { role: 'user', content: 'go' },
        {
          role: 'assistant',
          content: 'reading',
          reasoning: 'plain text is never sent',
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } },
          ],
          reasoning_items: [
            { format: 'anthropic', block: { type: 'thinking', thinking: 'p', signature: 'S' } },
            { format: 'anthropic', block: { type: 'thinking', thinking: 'q', signature: '' } },
            { format: 'responses', item: { type: 'reasoning', encrypted_content: 'E' } },
          ],
        },
        { role: 'tool', content: 'text', tool_call_id: 'c1' },
      ],
    })
    const assistant = (body.messages as BodyMessage[])[1]
    expect(assistant.content.map((b) => b.type)).toEqual(['thinking', 'text', 'tool_use'])
    expect(assistant.content[0]).toMatchObject({ thinking: 'p', signature: 'S' })
  })
})
