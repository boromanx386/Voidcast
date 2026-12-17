import { afterEach, describe, expect, it, vi } from 'vitest'
import { runSharedToolLoop } from '../src/lib/agentToolLoop'
import type { OllamaChatUsage } from '../src/lib/ollama'
import { streamOpenRouterChat } from '../src/lib/openrouter'
import { formatUsd } from '../src/lib/openrouterCost'

type Call = { id: string; name: string; args: unknown }

/** One loop round per entry; every round but the last calls a tool. */
function runRounds(usages: Array<OllamaChatUsage | undefined>, failAtRound?: number) {
  const costs: number[] = []
  let round = 0
  const run = runSharedToolLoop<{ role: string; content: string }, Call>({
    initialMessages: [],
    maxToolRounds: 10,
    maxRequiredToolReprompts: 0,
    mustCallTool: false,
    streamRound: async () => {
      round += 1
      if (round === failAtRound) throw new Error('provider down')
      const last = round === usages.length
      return {
        content: last ? 'done' : '',
        thinking: '',
        toolCalls: last
          ? []
          : [{ id: `c${round}`, name: 'read_file', args: { path: `f${round}` } }],
        usage: usages[round - 1],
      }
    },
    toSharedToolCalls: (calls) =>
      calls.map((call) => ({ name: call.name, argsRaw: call.args, raw: call })),
    appendAssistantWithToolCalls: () => {},
    appendToolResult: () => {},
    appendToolRequiredReprompt: () => {},
    executeToolCall: async () => 'ok',
    onDelta: () => {},
    onTurnCost: (usd) => costs.push(usd),
  })
  return { run, costs }
}

describe('turn cost', () => {
  it('sums every round, not just the last one', async () => {
    const { run, costs } = runRounds([
      { eval_count: 1, cost_usd: 0.25 },
      { eval_count: 1, cost_usd: 0.25 },
      { eval_count: 1, cost_usd: 0.5 },
    ])
    expect((await run).usage?.turnTotals?.costUsd).toBe(1)
    expect(costs).toEqual([0.25, 0.5, 1])
  })

  it('has no cost when the provider reports none', async () => {
    const { run, costs } = runRounds([{ eval_count: 1 }, { eval_count: 1 }])
    expect((await run).usage?.turnTotals).not.toHaveProperty('costUsd')
    expect(costs).toEqual([])
  })

  it('has already reported the paid rounds when a later one fails', async () => {
    const { run, costs } = runRounds([{ cost_usd: 0.25 }, undefined], 2)
    await expect(run).rejects.toThrow('provider down')
    expect(costs).toEqual([0.25])
  })
})

describe('cost from the stream', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function usageFrom(baseUrl: string) {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
              'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"cost":0.0123}}\n\n' +
              'data: [DONE]\n',
          ),
      ),
    )
    const out = await streamOpenRouterChat({
      baseUrl,
      apiKey: 'test-key',
      model: 'some/model',
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => undefined,
    })
    return out.usage
  }

  it('reads the price OpenRouter charged', async () => {
    expect(await usageFrom('https://openrouter.ai/api/v1')).toMatchObject({
      prompt_eval_count: 10,
      cost_usd: 0.0123,
    })
  })

  it('ignores a cost field from another provider', async () => {
    expect(await usageFrom('https://integrate.api.nvidia.com/v1')).not.toHaveProperty('cost_usd')
  })
})

describe('formatUsd', () => {
  it.each([
    [1.239, '$1.24'],
    [0.01234, '$0.0123'],
    [0.00002, '<$0.0001'],
  ])('%s -> %s', (usd, text) => {
    expect(formatUsd(usd)).toBe(text)
  })
})
