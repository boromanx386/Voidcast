import { describe, expect, test } from 'vitest'
import {
  LLM_PROVIDER_IDS,
  getLlmProvider,
  isLlmProvider,
  listLlmProviders,
  llmProviderModel,
} from '../src/lib/llmProviders'
import {
  assertCloudLlmApiKey,
  cloudLlmProviderLabel,
  isOpenAiCompatibleCloudLlmProvider,
  resolveCloudLlmChatConfig,
} from '../src/lib/cloudLlm'
import { activeLlmModelId } from '../src/lib/contextLimit'
import { applyModelSwitcherSelection } from '../src/lib/pinnedModels'
import { defaults, type LlmProvider } from '../src/lib/settings'

describe('llmProviders registry', () => {
  test('covers every provider exactly once', () => {
    expect([...LLM_PROVIDER_IDS].sort()).toEqual(
      ['custom', 'deepseek', 'nvidia', 'ollama', 'opencode-go', 'openrouter'].sort(),
    )
    expect(new Set(listLlmProviders().map((p) => p.modelField)).size).toBe(LLM_PROVIDER_IDS.length)
  })

  test('unknown ids are rejected instead of guessed', () => {
    expect(getLlmProvider('openai')).toBeNull()
    expect(getLlmProvider('')).toBeNull()
    expect(isLlmProvider('openai')).toBe(false)
    expect(isLlmProvider('custom')).toBe(true)
    expect(llmProviderModel(defaults, 'nope')).toBe('')
    const unknown = 'nope' as LlmProvider
    expect(applyModelSwitcherSelection(defaults, unknown, 'x')).toBe(defaults)
    expect(resolveCloudLlmChatConfig({ ...defaults, llmProvider: unknown })).toBeNull()
    expect(cloudLlmProviderLabel(unknown)).toBe('Cloud LLM')
  })

  test('selectModel round-trips through the model field', () => {
    for (const p of listLlmProviders()) {
      const next = applyModelSwitcherSelection(defaults, p.id, 'some-model')
      expect(next.llmProvider).toBe(p.id)
      expect(llmProviderModel(next, p.id)).toBe('some-model')
    }
  })

  test('cloud flags and key rules match the old behaviour', () => {
    expect(isOpenAiCompatibleCloudLlmProvider('ollama')).toBe(false)
    expect(cloudLlmProviderLabel('ollama')).toBe('Cloud LLM')
    expect(() => assertCloudLlmApiKey('custom', '')).not.toThrow()
    expect(() => assertCloudLlmApiKey('openrouter', '')).toThrow(/OpenRouter API key/)
    expect(() => assertCloudLlmApiKey('ollama', '')).toThrow()
    expect(resolveCloudLlmChatConfig({ ...defaults, llmProvider: 'ollama' })).toBeNull()
  })

  test('active model id falls back to Ollama for an unknown provider', () => {
    const s = { ...defaults, llmProvider: 'nope' as LlmProvider, ollamaModel: ' llama3 ' }
    expect(activeLlmModelId(s)).toBe('llama3')
  })
})
