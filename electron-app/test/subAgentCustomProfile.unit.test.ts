import { describe, expect, test } from 'vitest'
import { addCustomProvider, removeCustomProvider } from '../src/lib/customProviders'
import { resolveCustomModelRef, withCustomProfile } from '../src/lib/llmProviders'
import { applyScopedModelToSettings } from '../src/lib/pinnedModels'
import {
  defaults,
  normalizeSettingsCandidate,
  subAgentConfigForRole,
  type AppSettings,
  type CustomProviderProfile,
} from '../src/lib/settings'
import { subAgentKeysFromSettings } from '../src/lib/subAgentKeys'

function profile(id: string, patch: Partial<CustomProviderProfile> = {}): CustomProviderProfile {
  return { ...defaults.customProviders[0], id, name: id, ...patch }
}

function settingsWithSubAgent(sub: Partial<AppSettings['subAgent']> = {}): AppSettings {
  return normalizeSettingsCandidate({
    llmProvider: 'custom',
    customProviders: [
      profile('lmstudio', {
        baseUrl: 'http://localhost:1234/v1',
        model: 'q',
        apiKey: 'lm-key',
      }),
      profile('groq', {
        baseUrl: 'https://api.groq.com/openai/v1',
        model: 'l',
        apiKey: 'groq-key',
      }),
    ],
    activeCustomProviderId: 'groq',
    subAgent: {
      ...defaults.subAgent,
      enabled: true,
      model: 'vision-model',
      provider: 'custom',
      codingModel: 'code-model',
      codingProvider: 'custom',
      ...sub,
    },
  })
}

describe('sub-agent on its own custom profile', () => {
  test('keys point at the role profile, not the active one', () => {
    const s = settingsWithSubAgent({ customProviderId: 'lmstudio' })
    const keys = subAgentKeysFromSettings(s, 'session')
    expect(keys.customBaseUrl).toBe('https://api.groq.com/openai/v1')
    const own = withCustomProfile(keys, s.subAgent.customProviderId)
    expect(own.customBaseUrl).toBe('http://localhost:1234/v1')
    expect(own.customApiKey).toBe('lm-key')
  })

  test('an unset or unknown profile follows the active one', () => {
    const keys = subAgentKeysFromSettings(settingsWithSubAgent(), 'session')
    expect(withCustomProfile(keys, undefined)).toBe(keys)
    expect(withCustomProfile(keys, 'gone')).toBe(keys)
  })

  test('the coding role has its own profile and falls back to the vision one', () => {
    const both = settingsWithSubAgent({
      customProviderId: 'lmstudio',
      codingCustomProviderId: 'groq',
    })
    expect(subAgentConfigForRole(both.subAgent, 'coding').customProviderId).toBe('groq')
    expect(subAgentConfigForRole(both.subAgent, 'vision').customProviderId).toBe('lmstudio')
    const visionOnly = settingsWithSubAgent({ customProviderId: 'lmstudio' })
    expect(subAgentConfigForRole(visionOnly.subAgent, 'coding').customProviderId).toBe('lmstudio')
  })

  test('normalization keeps known profile ids and drops unknown ones', () => {
    const s = settingsWithSubAgent({ customProviderId: 'lmstudio', codingCustomProviderId: 'x' })
    expect(s.subAgent.customProviderId).toBe('lmstudio')
    expect(s.subAgent.codingCustomProviderId).toBeUndefined()
  })
})

describe('removing a profile the sub-agent or a chat uses', () => {
  test('sub-agent roles on it go back to following the active profile', () => {
    const s = settingsWithSubAgent({
      customProviderId: 'lmstudio',
      codingCustomProviderId: 'lmstudio',
    })
    const next = normalizeSettingsCandidate(removeCustomProvider(s, 'lmstudio'))
    expect(next.subAgent.customProviderId).toBeUndefined()
    expect(next.subAgent.codingCustomProviderId).toBeUndefined()
  })

  test('a chat model on a removed profile resolves to nothing instead of another endpoint', () => {
    const next = normalizeSettingsCandidate(
      removeCustomProvider(settingsWithSubAgent(), 'lmstudio'),
    )
    expect(next.removedCustomProviderIds).toEqual(['lmstudio'])
    expect(resolveCustomModelRef(next, 'lmstudio:q')).toBeNull()
    // The chat then runs on the current settings, untouched.
    expect(applyScopedModelToSettings(next, 'custom:lmstudio:q')).toBe(next)
    // Refs from before profiles still go to the legacy/active profile.
    expect(resolveCustomModelRef(next, 'qwen:7b')?.profile.id).toBe('groq')
  })

  test('a new profile with a removed id takes its refs back', () => {
    const removed = removeCustomProvider(settingsWithSubAgent(), 'lmstudio')
    const { settings, id } = addCustomProvider(removed, {
      name: 'lmstudio',
      baseUrl: 'http://localhost:1234/v1',
      apiStyle: 'chat-completions',
    })
    expect(id).toBe('lmstudio')
    expect(settings.removedCustomProviderIds).toEqual([])
    expect(resolveCustomModelRef(settings, 'lmstudio:q')?.profile.id).toBe('lmstudio')
  })
})
