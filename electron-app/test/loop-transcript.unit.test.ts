import { describe, expect, it } from 'vitest'
import { runSharedToolLoop } from '../src/lib/agentToolLoop'
import { isClaudeAgentBridgeUrl } from '../src/lib/cloudLlm'
import { buildOllamaMessages, type HistoryTurn } from '../src/lib/chatMessages'
import {
  planLoopReplay,
  sanitizeTranscriptForStorage,
  transcriptWithoutImages,
  transcriptWithoutReasoning,
  transcriptsToCollapse,
} from '../src/lib/loopTranscript'
import type { OllamaApiMessage } from '../src/lib/ollama'
import { ollamaMessagesToOpenRouter, type OpenRouterMessage } from '../src/lib/openrouter'
import type { LoopTranscript, UiMessage } from '../src/types/chat'

const KEY = 'openrouter:some/model'

function transcript(approxTokens: number, extra: Partial<LoopTranscript> = {}): LoopTranscript {
  return {
    key: KEY,
    format: 'openrouter',
    messages: [{ role: 'user', content: 'q' }],
    approxTokens,
    ...extra,
  } as LoopTranscript
}

/** user/assistant pairs; each assistant carries a transcript of the given size. */
function chat(sizes: Array<number | null>, extra: Partial<LoopTranscript> = {}): UiMessage[] {
  return sizes.flatMap((size, i) => [
    { id: `u${i}`, role: 'user', content: `question ${i}` } as UiMessage,
    {
      id: `a${i}`,
      role: 'assistant',
      content: `answer ${i}`,
      ...(size == null ? {} : { loopTranscript: transcript(size, extra) }),
    } as UiMessage,
  ])
}

describe('sanitizeTranscriptForStorage', () => {
  it('keeps images and reasoning, trims an unanswered call', () => {
    const messages: OpenRouterMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          { type: 'text', text: 'look' },
        ],
      },
      {
        role: 'assistant',
        content: '',
        reasoning: 'thinking out loud',
        reasoning_items: [
          { format: 'responses', item: { type: 'reasoning', encrypted_content: 'x' } },
        ],
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } },
        ],
      },
      { role: 'tool', content: 'file body', tool_call_id: 'c1', name: 'read_file' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{}' } },
        ],
      },
    ]
    const t = sanitizeTranscriptForStorage(KEY, 'openrouter', messages)!
    expect(t.messages).toHaveLength(3)
    expect(JSON.stringify(t.messages[0])).toContain('base64,AAAA')
    expect(JSON.stringify(t.messages[0])).toContain('look')
    const asst = t.messages[1] as Record<string, unknown>
    expect(asst.reasoning).toBe('thinking out loud')
    expect(asst.reasoning_items).toHaveLength(1)
    expect(t.approxTokens).toBeGreaterThan(0)
  })

  it('keeps Ollama image bytes and thinking', () => {
    const messages: OllamaApiMessage[] = [
      { role: 'user', content: 'see', images: ['AAAA'] },
      { role: 'assistant', content: 'ok', thinking: 'hmm' },
    ]
    const t = sanitizeTranscriptForStorage(KEY, 'ollama', messages)!
    expect(t.messages[0]).toEqual({ role: 'user', content: 'see', images: ['AAAA'] })
    expect(t.messages[1]).toEqual({ role: 'assistant', content: 'ok', thinking: 'hmm' })
  })

  it('counts an image as a fixed size, not by its base64 length', () => {
    const big = 'A'.repeat(400_000)
    const a = sanitizeTranscriptForStorage(KEY, 'ollama', [
      { role: 'user', content: 'see', images: [big] },
    ])!
    const b = sanitizeTranscriptForStorage(KEY, 'ollama', [
      { role: 'user', content: 'see', images: ['A'] },
    ])!
    expect(a.approxTokens).toBe(b.approxTokens)
    expect(a.approxTokens).toBeLessThan(2_000)
  })
})

describe('transcriptWithoutImages', () => {
  it('replaces image bytes with a note in both formats', () => {
    const o = transcriptWithoutImages(
      sanitizeTranscriptForStorage(KEY, 'ollama', [
        { role: 'user', content: 'see', images: ['AAAA'] },
      ])!,
    )
    expect(o.messages[0]).not.toHaveProperty('images')
    expect(o.messages[0].content).toContain('image_recall')
    const r = transcriptWithoutImages(
      sanitizeTranscriptForStorage(KEY, 'openrouter', [
        {
          role: 'tool',
          tool_call_id: 'c1',
          content: [
            { type: 'text', text: 'recalled' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
      ] as OpenRouterMessage[])!,
    )
    expect(JSON.stringify(r.messages)).not.toContain('base64')
    expect(JSON.stringify(r.messages)).toContain('recalled')
  })
})

describe('transcriptWithoutReasoning', () => {
  it('removes every kind of reasoning from assistant messages only', () => {
    const t = transcript(1, {
      messages: [
        { role: 'user', content: 'q' },
        {
          role: 'assistant',
          content: 'a',
          reasoning: 'r',
          reasoning_content: 'rc',
          reasoning_items: [{ format: 'responses', item: { type: 'reasoning' } }],
        },
      ],
    } as Partial<LoopTranscript>)
    expect(transcriptWithoutReasoning(t).messages).toEqual([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a' },
    ])
    expect((t.messages[1] as Record<string, unknown>).reasoning).toBe('r')
  })
})

describe('planLoopReplay', () => {
  const plan = (history: UiMessage[], maxTokens = 100_000) =>
    planLoopReplay({ history, key: KEY, maxTokens, newUserText: '' })

  it('keeps every turn under half the window', () => {
    expect([...plan(chat([10_000, 10_000, 10_000]))]).toEqual(['a0', 'a1', 'a2'])
  })

  it('collapses the oldest turns first until it fits', () => {
    expect([...plan(chat([30_000, 20_000, 25_000]))]).toEqual(['a1', 'a2'])
  })

  it('collapses the newest turn too when it alone is over half', () => {
    expect([...plan(chat([10_000, 60_000]))]).toEqual([])
  })

  it('measures from the last request when the provider reported it', () => {
    // Text estimate would keep both; the measured 70k drops the older 30k turn.
    const history = chat([30_000, 1_000])
    expect([...plan(history)]).toEqual(['a0', 'a1'])
    history[3].loopTranscript!.requestTokens = 70_000
    expect([...plan(history)]).toEqual(['a1'])
  })

  it('stops at a turn sent to another model or without a transcript', () => {
    const history = chat([1_000, null, 1_000])
    expect([...plan(history)]).toEqual(['a2'])
    history[5].loopTranscript = transcript(1_000, { key: 'ollama:other' })
    expect([...plan(history)]).toEqual([])
  })

  it('ignores a transcript whose user message was compressed away', () => {
    expect([...plan(chat([1_000, 1_000]).slice(1))]).toEqual(['a1'])
  })

  it('never drops a turn with an unlimited ratio (Claude Agent bridge)', () => {
    expect([
      ...planLoopReplay({
        history: chat([90_000, 90_000]),
        key: KEY,
        maxTokens: 100_000,
        newUserText: '',
        ratio: Number.POSITIVE_INFINITY,
      }),
    ]).toEqual(['a0', 'a1'])
  })

  it('lists every transcript that is not kept for removal', () => {
    expect(transcriptsToCollapse(chat([1, 1, null]), new Set(['a1']))).toEqual(['a0'])
  })
})

describe('a replayed turn keeps the request prefix', () => {
  const sys = { systemPrompt: 'persona' }

  it('Ollama: next turn starts with the previous last request', () => {
    const turn1 = buildOllamaMessages([], 'read it', { ...sys, runtimeSystemHint: 'clock 1' })
    const sent: OllamaApiMessage[] = [
      ...turn1,
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ function: { name: 'read_file', arguments: {} } }],
      },
      { role: 'tool', content: 'body', tool_name: 'read_file' },
    ]
    const t = sanitizeTranscriptForStorage(KEY, 'ollama', sent.slice(turn1.length - 1))!
    const prior: HistoryTurn[] = [
      { role: 'user', content: '', native: t },
      { role: 'assistant', content: 'done' },
    ]
    const turn2 = buildOllamaMessages(prior, 'next', { ...sys, runtimeSystemHint: 'clock 2' })
    expect(turn2.slice(0, sent.length)).toEqual(sent)
    expect(turn2[sent.length]).toEqual({ role: 'assistant', content: 'done' })
  })

  it('cloud: the transcript passes through the converter unchanged', () => {
    const turn1 = ollamaMessagesToOpenRouter(
      buildOllamaMessages([], 'read it', { ...sys, runtimeSystemHint: 'clock 1' }),
    )
    const sent: OpenRouterMessage[] = [
      ...turn1,
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'call_x', type: 'function', function: { name: 'read_file', arguments: '{}' } },
        ],
      },
      { role: 'tool', content: 'body', tool_call_id: 'call_x', name: 'read_file' },
    ]
    const t = sanitizeTranscriptForStorage(KEY, 'openrouter', sent.slice(turn1.length - 1))!
    const turn2 = ollamaMessagesToOpenRouter(
      buildOllamaMessages(
        [
          { role: 'user', content: '', native: t },
          { role: 'assistant', content: 'done' },
        ],
        'next',
        { ...sys, runtimeSystemHint: 'clock 2' },
      ),
    )
    expect(turn2.slice(0, sent.length)).toEqual(sent)
  })
})

describe('runSharedToolLoop transcript', () => {
  type Msg = { role: string; content: string }
  type Call = { id: string }

  it('reports the messages before each call and leaves earlier turns untouched', async () => {
    const initial: Msg[] = [
      { role: 'system', content: 'sys https://keep.example/a' },
      { role: 'user', content: 'q' },
    ]
    const seen: number[] = []
    let round = 0
    await runSharedToolLoop<Msg, Call>({
      initialMessages: initial,
      maxToolRounds: 3,
      maxRequiredToolReprompts: 0,
      mustCallTool: false,
      streamRound: async () =>
        round++ === 0
          ? { content: '', thinking: '', toolCalls: [{ id: 'c1' }] }
          : { content: 'done see https://x.example', thinking: '', toolCalls: [] },
      toSharedToolCalls: (calls) => calls.map((c) => ({ name: 'read_file', argsRaw: {}, raw: c })),
      appendAssistantWithToolCalls: ({ messages, content }) => {
        messages.push({ role: 'assistant', content })
      },
      appendToolResult: ({ messages, result }) => {
        messages.push({ role: 'tool', content: result })
      },
      appendToolRequiredReprompt: () => {},
      executeToolCall: async () => 'ok',
      onDelta: () => {},
      onTranscript: (messages, initialLength) => {
        expect(initialLength).toBe(2)
        seen.push(messages.length)
      },
    })
    expect(seen).toEqual([2, 4])
    expect(initial[0].content).toBe('sys https://keep.example/a')
  })
})

describe('runSharedToolLoop recalled image at the end of a turn', () => {
  type Msg = { role: string; content: string; images?: string[] }
  type Call = { id: string }

  it('hands back the digest version of an image the turn ended on', async () => {
    const reported: Array<{ index: number; message: Msg }> = []
    let round = 0
    const messages: Msg[] = [{ role: 'user', content: 'look at the old screenshot' }]
    await runSharedToolLoop<Msg, Call>({
      initialMessages: messages,
      maxToolRounds: 3,
      maxRequiredToolReprompts: 0,
      mustCallTool: false,
      streamRound: async () =>
        round++ === 0
          ? { content: '', thinking: '', toolCalls: [{ id: 'c1' }] }
          : { content: 'It shows a red error banner.', thinking: '', toolCalls: [] },
      toSharedToolCalls: (calls) =>
        calls.map((c) => ({ name: 'image_recall', argsRaw: {}, raw: c })),
      appendAssistantWithToolCalls: ({ messages: m, content }) => {
        m.push({ role: 'assistant', content })
      },
      appendToolResult: ({ messages: m, result }) => {
        m.push({ role: 'tool', content: result })
      },
      appendToolRequiredReprompt: () => {},
      executeToolCall: async () => 'recalled',
      collectRecalledImages: () => [
        { base64: 'AAAA', mime: 'image/png', digest: 'screenshot.png' },
      ],
      appendRuntimeRecalledImages: (m, imgs) => {
        m.push({ role: 'user', content: 'Recalled image', images: imgs.map((i) => i.base64) })
      },
      onDelta: () => {},
      onRecalledImageDigest: (index, message) => reported.push({ index, message }),
      keepRecalledImageRounds: 2,
    })
    expect(reported).toHaveLength(1)
    expect(reported[0].index).toBe(3)
    expect(reported[0].message.images ?? []).toEqual([])
    expect(reported[0].message.content).toContain('screenshot.png')
    // What the model wrote about the image stays in its reply, not in the digest.
    expect(reported[0].message.content).not.toContain('red error banner')
  })
})

describe('isClaudeAgentBridgeUrl', () => {
  it('matches only the local bridge port', () => {
    expect(isClaudeAgentBridgeUrl('http://127.0.0.1:8799/v1')).toBe(true)
    expect(isClaudeAgentBridgeUrl('http://localhost:8799')).toBe(true)
    expect(isClaudeAgentBridgeUrl('http://127.0.0.1:8800/v1')).toBe(false)
    expect(isClaudeAgentBridgeUrl('https://api.anthropic.com/v1')).toBe(false)
    expect(isClaudeAgentBridgeUrl('http://127.0.0.1:87990/v1')).toBe(false)
    expect(isClaudeAgentBridgeUrl(undefined)).toBe(false)
  })
})
