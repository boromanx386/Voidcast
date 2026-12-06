import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeModelSampling,
  resolveModelSampling,
  withModelSampling,
} from '../src/lib/modelSampling'
import { currentPinnedModelId } from '../src/lib/pinnedModels'
import { streamOpenRouterChat } from '../src/lib/openrouter'
import { resolveCloudLlmChatConfig } from '../src/lib/cloudLlm'
import { defaults, type AppSettings } from '../src/lib/settings'

function customSettings(model: string, extra: Partial<AppSettings> = {}): AppSettings {
  return {
    ...defaults,
    llmProvider: 'custom',
    llmTemperature: 1,
    customProviders: [
      {
        ...defaults.customProviders[0],
        baseUrl: 'http://localhost:18202/v1',
        model,
        apiStyle: 'chat-completions',
      },
    ],
    ...extra,
  }
}

describe('per-model sampling', () => {
  it('falls back to the global temperature and sends no top_p without an override', () => {
    expect(resolveModelSampling(customSettings('qwen4'))).toEqual({ temperature: 1 })
  })

  it('uses the override of the model the settings are on, and only that one', () => {
    const base = customSettings('qwen4')
    const pin = currentPinnedModelId(base)
    const s = { ...base, ...withModelSampling(base, pin, { temperature: 0.6, topP: 0.95 }) }
    expect(resolveModelSampling(s)).toEqual({ temperature: 0.6, top_p: 0.95 })

    // Same profile, another model: global values again.
    const other = customSettings('inkling', { modelSampling: s.modelSampling })
    expect(resolveModelSampling(other)).toEqual({ temperature: 1 })
  })

  it('keeps the global temperature when only top_p is overridden', () => {
    const base = customSettings('qwen4')
    const s = { ...base, ...withModelSampling(base, currentPinnedModelId(base), { topP: 0.9 }) }
    expect(resolveModelSampling(s)).toEqual({ temperature: 1, top_p: 0.9 })
  })

  it('clears an override with null or when every field is unset', () => {
    const base = customSettings('qwen4')
    const pin = currentPinnedModelId(base)
    const set = withModelSampling(base, pin, { temperature: 0.6 })
    expect(withModelSampling(set, pin, null).modelSampling).toEqual({})
    expect(withModelSampling(set, pin, { temperature: undefined }).modelSampling).toEqual({})
  })

  it('normalizes saved data: clamps, drops junk and empty entries', () => {
    expect(
      normalizeModelSampling({
        'custom:a:m': { temperature: 5, topP: -1 },
        'openrouter:x': { temperature: 'abc' },
        '  ': { temperature: 0.5 },
        'ollama:y': 'nope',
      }),
    ).toEqual({ 'custom:a:m': { temperature: 2, topP: 0 } })
    expect(normalizeModelSampling(undefined)).toEqual({})
    expect(normalizeModelSampling([1, 2])).toEqual({})
  })
})

describe('top_p on the wire', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function sentBody(modelOptions: { temperature: number; top_p?: number }) {
    const fetchMock = vi.fn(
      async () =>
        new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const cfg = resolveCloudLlmChatConfig(customSettings('qwen4'))
    if (!cfg) throw new Error('no config')
    await streamOpenRouterChat({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      custom: cfg.custom,
      messages: [{ role: 'user', content: 'hello' }],
      modelOptions,
      onDelta: () => undefined,
    })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    return JSON.parse(String(init.body)) as Record<string, unknown>
  }

  it('is sent when the model has one', async () => {
    const body = await sentBody({ temperature: 0.6, top_p: 0.95 })
    expect(body.temperature).toBe(0.6)
    expect(body.top_p).toBe(0.95)
  })

  it('is left out otherwise, so strict servers never see it', async () => {
    const body = await sentBody({ temperature: 0.8 })
    expect(body.temperature).toBe(0.8)
    expect('top_p' in body).toBe(false)
  })
})
