import { afterEach, describe, expect, test, vi } from 'vitest'
import { activeCustomProvider, resolveCustomModelRef } from '../src/lib/llmProviders'
import { resolveCloudLlmChatConfig } from '../src/lib/cloudLlm'
import {
  applyScopedModelToSettings,
  currentPinnedModelId,
  pinnedIdLabel,
} from '../src/lib/pinnedModels'
import {
  defaults,
  getAgentVisibleSettings,
  normalizeSettingsCandidate,
  type AppSettings,
  type CustomProviderProfile,
} from '../src/lib/settings'

function profile(id: string, patch: Partial<CustomProviderProfile> = {}): CustomProviderProfile {
  return { ...defaults.customProviders[0], id, name: id, ...patch }
}

function twoProfiles(): AppSettings {
  return normalizeSettingsCandidate({
    llmProvider: 'custom',
    customProviders: [
      profile('lmstudio', { baseUrl: 'http://localhost:1234/v1', model: 'qwen3-32b' }),
      profile('groq', { baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'gsk', model: 'llama' }),
    ],
    activeCustomProviderId: 'lmstudio',
  })
}

describe('Custom provider profiles', () => {
  test('a fresh install gets one blank profile', () => {
    const s = normalizeSettingsCandidate({})
    expect(s.customProviders).toEqual([defaults.customProviders[0]])
    expect(s.activeCustomProviderId).toBe('default')
  })

  test('the flat fields of a save from before profiles become the default profile', () => {
    const legacy = {
      llmProvider: 'custom',
      customBaseUrl: 'http://localhost:1234/v1',
      customApiKey: 'sk-local',
      customModel: 'qwen:7b',
      customApiStyle: 'responses',
      customContextTokens: 32_768,
      pinnedModels: ['custom:qwen:7b', 'openrouter:openrouter/free'],
    } as unknown as Partial<AppSettings>
    const s = normalizeSettingsCandidate(legacy)

    expect(s.customProviders).toEqual([
      {
        id: 'default',
        name: 'Custom',
        baseUrl: 'http://localhost:1234/v1',
        apiKey: 'sk-local',
        model: 'qwen:7b',
        apiStyle: 'responses',
        contextTokens: 32_768,
      },
    ])
    // An old pin whose model holds a colon is not mistaken for a profile id.
    expect(s.pinnedModels).toEqual(['custom:default:qwen:7b', 'openrouter:openrouter/free'])
    expect(s).not.toHaveProperty('customBaseUrl')
    expect(s).not.toHaveProperty('customApiKey')
    // Migration is idempotent.
    expect(normalizeSettingsCandidate(s)).toEqual(s)
  })

  test('a configured profile is never overwritten by stale flat fields', () => {
    const s = normalizeSettingsCandidate({
      customProviders: [profile('groq', { baseUrl: 'https://api.groq.com/openai/v1' })],
      customApiKey: 'stale',
    } as unknown as Partial<AppSettings>)
    expect(s.customProviders.map((p) => p.id)).toEqual(['groq'])
    expect(s.customProviders[0].apiKey).toBe('')
  })

  test('profile ids are slugs without colons and stay unique', () => {
    const s = normalizeSettingsCandidate({
      customProviders: [profile('LM Studio:local'), profile('lm-studio-local')],
    })
    expect(s.customProviders.map((p) => p.id)).toEqual(['lm-studio-local', 'lm-studio-local-2'])
  })

  test('an unknown active id falls back to the first profile', () => {
    const s = normalizeSettingsCandidate({ ...twoProfiles(), activeCustomProviderId: 'gone' })
    expect(s.activeCustomProviderId).toBe('lmstudio')
  })

  test('pins name their profile and switch both profile and model', () => {
    const s = twoProfiles()
    expect(currentPinnedModelId(s)).toBe('custom:lmstudio:qwen3-32b')

    const next = applyScopedModelToSettings(s, 'custom:groq:llama-4')
    expect(next.activeCustomProviderId).toBe('groq')
    expect(activeCustomProvider(next)?.model).toBe('llama-4')
    // The other profile keeps its own model.
    expect(next.customProviders[0].model).toBe('qwen3-32b')
    expect(pinnedIdLabel('custom:groq:llama-4')).toBe('llama-4')

    const cfg = resolveCloudLlmChatConfig(next)
    expect(cfg?.model).toBe('llama-4')
    expect(cfg?.apiKey).toBe('gsk')
    expect(cfg?.custom?.upstream).toBe('https://api.groq.com/openai/v1')
  })

  test('a per-chat model id saved before profiles resolves to the legacy profile', () => {
    const s = normalizeSettingsCandidate({
      customProviders: [profile('default', { baseUrl: 'http://x/v1' }), profile('groq')],
      activeCustomProviderId: 'groq',
    })
    expect(resolveCustomModelRef(s, 'qwen:7b')).toEqual({
      profile: s.customProviders[0],
      model: 'qwen:7b',
    })
  })

  test('the agent never sees profile keys', () => {
    const visible = getAgentVisibleSettings(twoProfiles())
    expect(visible.customProviders?.map((p) => p.apiKey)).toEqual(['', ''])
  })
})

describe('Custom provider keys in the OS-encrypted store', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('each profile key is stored under its own name and folded back on load', async () => {
    const ls = new Map<string, string>()
    const vault: { current: Record<string, string> } = { current: {} }
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => ls.get(k) ?? null,
      setItem: (k: string, v: string) => void ls.set(k, v),
      removeItem: (k: string) => void ls.delete(k),
    })
    vi.stubGlobal('window', {
      voidcast: {
        secrets: {
          getAll: () => vault.current,
          setAll: (next: Record<string, string>) => {
            vault.current = { ...next }
            return true
          },
        },
      },
      location: { hostname: 'localhost', port: '', protocol: 'file:' },
    })
    vi.stubGlobal('navigator', { userAgent: 'Electron' })
    vi.resetModules()
    const { loadSettings, saveSettings } = await import('../src/lib/settings')

    const s = loadSettings()
    saveSettings({
      ...s,
      customProviders: [profile('a', { apiKey: 'key-a' }), profile('b', { apiKey: 'key-b' })],
    })
    expect(vault.current).toEqual({
      'customProvider.a.apiKey': 'key-a',
      'customProvider.b.apiKey': 'key-b',
    })
    const saved = JSON.parse(ls.get('voidcast-settings-v1') ?? '{}')
    expect(saved.customProviders.map((p: CustomProviderProfile) => p.apiKey)).toEqual(['', ''])

    vi.resetModules()
    const reloaded = (await import('../src/lib/settings')).loadSettings()
    expect(reloaded.customProviders.map((p) => p.apiKey)).toEqual(['key-a', 'key-b'])
  })
})
