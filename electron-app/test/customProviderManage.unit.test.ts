import { describe, expect, test } from 'vitest'
import {
  addCustomProvider,
  CUSTOM_PROVIDER_TEMPLATES,
  customProviderNameForRef,
  removeCustomProvider,
} from '../src/lib/customProviders'
import { llmProviderLabel, llmProviderTitle } from '../src/lib/llmProviderDisplay'
import {
  defaults,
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
      profile('lmstudio', { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', model: 'q' }),
      profile('groq', { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'l' }),
    ],
    activeCustomProviderId: 'groq',
    pinnedModels: ['custom:lmstudio:q', 'custom:groq:l', 'openrouter:x/y'],
  })
}

describe('adding a custom provider', () => {
  test('replaces the blank placeholder of a fresh install and becomes active', () => {
    const fresh = normalizeSettingsCandidate({})
    const { settings, id } = addCustomProvider(fresh, {
      name: 'LM Studio',
      baseUrl: ' http://localhost:1234/v1 ',
      apiStyle: 'chat-completions',
      model: 'qwen3',
    })
    expect(id).toBe('lm-studio')
    expect(settings.customProviders.map((p) => p.id)).toEqual(['lm-studio'])
    expect(settings.customProviders[0].baseUrl).toBe('http://localhost:1234/v1')
    expect(settings.llmProvider).toBe('custom')
    expect(settings.activeCustomProviderId).toBe('lm-studio')
  })

  test('keeps existing profiles and gives a clashing name a unique id', () => {
    const base = twoProfiles()
    const { settings, id } = addCustomProvider(base, {
      name: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiStyle: 'chat-completions',
    })
    expect(id).toBe('groq-2')
    expect(settings.customProviders.map((p) => p.id)).toEqual(['lmstudio', 'groq', 'groq-2'])
  })

  test('the new profile survives normalization unchanged', () => {
    const { settings } = addCustomProvider(twoProfiles(), {
      name: 'Anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiStyle: 'messages',
      apiKey: 'sk-ant',
    })
    const again = normalizeSettingsCandidate(settings)
    expect(again.customProviders).toEqual(settings.customProviders)
    expect(again.activeCustomProviderId).toBe('anthropic')
  })
})

describe('removing a custom provider', () => {
  test('drops its pins and moves the active profile', () => {
    const next = removeCustomProvider(twoProfiles(), 'groq')
    expect(next.customProviders.map((p) => p.id)).toEqual(['lmstudio'])
    expect(next.activeCustomProviderId).toBe('lmstudio')
    expect(next.pinnedModels).toEqual(['custom:lmstudio:q', 'openrouter:x/y'])
  })

  test('the last profile stays', () => {
    const s = removeCustomProvider(twoProfiles(), 'groq')
    expect(removeCustomProvider(s, 'lmstudio')).toBe(s)
  })

  test('an unknown id changes nothing', () => {
    const s = twoProfiles()
    expect(removeCustomProvider(s, 'nope')).toBe(s)
  })
})

describe('custom provider names', () => {
  test('a model ref resolves to its profile name', () => {
    const s = twoProfiles()
    expect(customProviderNameForRef(s, 'lmstudio:q')).toBe('LM Studio')
    expect(customProviderNameForRef(s, 'groq:l')).toBe('Groq')
  })

  test('the status title uses the active profile name', () => {
    expect(llmProviderTitle(twoProfiles())).toBe('Groq: l')
    expect(llmProviderLabel(twoProfiles())).toBe('Groq')
  })

  test('template keys are unique and ids derived from names contain no colon', () => {
    const keys = CUSTOM_PROVIDER_TEMPLATES.map((t) => t.key)
    expect(new Set(keys).size).toBe(keys.length)
    let s = normalizeSettingsCandidate({})
    for (const t of CUSTOM_PROVIDER_TEMPLATES) {
      s = addCustomProvider(s, { name: t.name, baseUrl: t.baseUrl, apiStyle: t.apiStyle }).settings
    }
    expect(s.customProviders).toHaveLength(CUSTOM_PROVIDER_TEMPLATES.length)
    for (const p of s.customProviders) expect(p.id).not.toContain(':')
  })
})
