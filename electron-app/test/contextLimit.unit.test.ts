import { describe, expect, test } from 'vitest'
import { activeLlmModelId, resolveContextLimit } from '@/lib/contextLimit'
import { estimateContextUsage } from '@/lib/contextUsage'

function customProfile(model: string) {
  return {
    id: 'default',
    name: 'Custom',
    baseUrl: 'http://localhost:1234/v1',
    apiKey: '',
    model,
    apiStyle: 'chat-completions' as const,
    contextTokens: 32_768,
  }
}

function baseSettings(overrides: Record<string, unknown> = {}) {
  return {
    llmProvider: 'ollama' as const,
    llmNumCtx: 100_000,
    ollamaModel: 'qwen3:8b',
    openrouterModel: 'openrouter/free',
    deepseekModel: 'deepseek-v4-pro',
    customProviders: [customProfile('my-local-model')],
    activeCustomProviderId: 'default',
    nvidiaModel: 'nvidia/nemotron-3-super-120b-a12b',
    opencodeGoModel: 'deepseek-v4-pro',
    ...overrides,
  }
}

describe('resolveContextLimit', () => {
  test('ollama uses llmNumCtx', () => {
    const limit = resolveContextLimit(baseSettings({ llmNumCtx: 64_000 }))
    expect(limit).toMatchObject({
      maxTokens: 64_000,
      source: 'ollama_num_ctx',
      provider: 'ollama',
    })
  })

  test('openrouter claude uses 1M preset', () => {
    const limit = resolveContextLimit(
      baseSettings({
        llmProvider: 'openrouter',
        openrouterModel: 'anthropic/claude-sonnet-5',
      }),
    )
    expect(limit.maxTokens).toBe(1_000_000)
    expect(limit.source).toBe('preset')
  })

  test('openrouter gemini flash uses 1M override', () => {
    const limit = resolveContextLimit(
      baseSettings({
        llmProvider: 'openrouter',
        openrouterModel: 'google/gemini-3.6-flash',
      }),
    )
    expect(limit.maxTokens).toBe(1_048_576)
  })

  test('deepseek flash and pro use 1M', () => {
    const flash = resolveContextLimit(
      baseSettings({
        llmProvider: 'deepseek',
        deepseekModel: 'deepseek-v4-flash',
      }),
    )
    const pro = resolveContextLimit(
      baseSettings({
        llmProvider: 'deepseek',
        deepseekModel: 'deepseek-v4-pro',
      }),
    )
    expect(flash.maxTokens).toBe(1_000_000)
    expect(pro.maxTokens).toBe(1_000_000)
  })

  test('custom uses the context window the user set, not an id lookup', () => {
    // A known id still follows the setting: the endpoint may serve it with a smaller window.
    const limit = resolveContextLimit(
      baseSettings({
        llmProvider: 'custom',
        customProviders: [customProfile('anthropic/claude-opus-5.5')],
      }),
    )
    expect(limit).toMatchObject({ maxTokens: 32_768, source: 'custom_setting' })
    expect(
      activeLlmModelId(
        baseSettings({ llmProvider: 'custom', customProviders: [customProfile(' qwen3-32b ')] }),
      ),
    ).toBe('qwen3-32b')
  })

  test('unknown cloud model falls back to provider default', () => {
    const limit = resolveContextLimit(
      baseSettings({
        llmProvider: 'openrouter',
        openrouterModel: 'vendor/unknown-model-9000',
      }),
    )
    expect(limit.maxTokens).toBe(256_000)
    expect(limit.source).toBe('provider_default')
  })

  test('manual (typed) cloud models default to 256k, never 128k', () => {
    const manualIds = [
      'gpt-5.9-unknown',
      'gpt-4-unknown',
      'gpt-oss-unknown',
      'qwen3-30b-unknown',
      'kimi-x-unknown',
      'glm-x-unknown',
      'nemotron-x-unknown',
      'minimax-x-unknown',
      'mistral-x-unknown',
      'gemma-x-unknown',
      'grok-x-unknown',
      'claude-opus-unknown',
      'step-x-unknown',
      'some-model-9000:free',
    ]
    for (const id of manualIds) {
      const limit = resolveContextLimit(
        baseSettings({ llmProvider: 'openrouter', openrouterModel: id }),
      )
      expect(limit.maxTokens, id).toBe(256_000)
      expect(limit.source, id).toBe('provider_default')
    }
  })

  test('manual models on other providers also default to 256k', () => {
    const cases = [
      baseSettings({ llmProvider: 'nvidia', nvidiaModel: 'some-nemotron-9000' }),
      baseSettings({ llmProvider: 'opencode-go', opencodeGoModel: 'qwen3-unknown' }),
    ]
    for (const settings of cases) {
      const limit = resolveContextLimit(settings)
      expect(limit.maxTokens).toBe(256_000)
      expect(limit.source).toBe('provider_default')
    }
  })

  test('manual models keep their known larger windows', () => {
    const deepseek = resolveContextLimit(
      baseSettings({ llmProvider: 'deepseek', deepseekModel: 'deepseek-unknown-9000' }),
    )
    expect(deepseek.maxTokens).toBe(1_000_000)
    const gemini = resolveContextLimit(
      baseSettings({ llmProvider: 'openrouter', openrouterModel: 'gemini-9-pro-unknown' }),
    )
    expect(gemini.maxTokens).toBe(1_048_576)
  })
})

describe('estimateContextUsage with resolved limit', () => {
  test('computes ratio from resolved cloud limit', () => {
    const limit = resolveContextLimit(
      baseSettings({
        llmProvider: 'openrouter',
        openrouterModel: 'anthropic/claude-sonnet-5',
      }),
    )
    const usage = estimateContextUsage({ prompt_eval_count: 500_000, eval_count: 500 }, limit)
    expect(usage?.maxTokens).toBe(1_000_000)
    expect(usage?.ratio).toBe(0.5)
    expect(usage?.modelId).toBe(
      activeLlmModelId(
        baseSettings({ llmProvider: 'openrouter', openrouterModel: 'anthropic/claude-sonnet-5' }),
      ),
    )
  })
})
