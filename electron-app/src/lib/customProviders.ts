import { activeCustomProvider, resolveCustomModelRef } from '@/lib/llmProviders'
import { parsePinnedId } from '@/lib/pinnedModels'
import {
  CUSTOM_LLM_DEFAULT_CONTEXT_TOKENS,
  customProviderSlug,
  type AppSettings,
  type CustomLlmApiStyle,
  type CustomProviderProfile,
} from '@/lib/settings'

/**
 * Adding, removing and naming Custom provider profiles. Kept apart from llmProviders.ts because
 * settings.ts imports that module, and these helpers need values (slug, defaults) from settings.
 */

export type CustomProviderTemplate = {
  key: string
  name: string
  baseUrl: string
  apiStyle: CustomLlmApiStyle
  /** Local servers run without a key; the form says so instead of asking for one. */
  local: boolean
}

/** Starting points for "Add provider"; every field stays editable afterwards. */
export const CUSTOM_PROVIDER_TEMPLATES: readonly CustomProviderTemplate[] = [
  {
    key: 'lm-studio',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    apiStyle: 'chat-completions',
    local: true,
  },
  {
    key: 'ollama-openai',
    name: 'Ollama (OpenAI API)',
    baseUrl: 'http://localhost:11434/v1',
    apiStyle: 'chat-completions',
    local: true,
  },
  {
    key: 'llama-cpp',
    name: 'llama.cpp server',
    baseUrl: 'http://localhost:8080/v1',
    apiStyle: 'chat-completions',
    local: true,
  },
  {
    key: 'vllm',
    name: 'vLLM',
    baseUrl: 'http://localhost:8000/v1',
    apiStyle: 'chat-completions',
    local: true,
  },
  {
    key: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    apiStyle: 'chat-completions',
    local: false,
  },
  {
    key: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    apiStyle: 'messages',
    local: false,
  },
  {
    key: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiStyle: 'chat-completions',
    local: false,
  },
  {
    key: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiStyle: 'chat-completions',
    local: false,
  },
  {
    key: 'mistral',
    name: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    apiStyle: 'chat-completions',
    local: false,
  },
  {
    key: 'xai',
    name: 'xAI',
    baseUrl: 'https://api.x.ai/v1',
    apiStyle: 'chat-completions',
    local: false,
  },
  {
    key: 'together',
    name: 'Together AI',
    baseUrl: 'https://api.together.ai/v1',
    apiStyle: 'chat-completions',
    local: false,
  },
  {
    key: 'other',
    // Not "OpenAI-compatible": the API format picker also offers Responses and Anthropic Messages.
    name: 'Other (any endpoint)',
    baseUrl: '',
    apiStyle: 'chat-completions',
    local: false,
  },
]

export type NewCustomProvider = {
  name: string
  baseUrl: string
  apiStyle: CustomLlmApiStyle
  apiKey?: string
  model?: string
}

function uniqueProfileId(existing: CustomProviderProfile[], name: string): string {
  const base = customProviderSlug(name) || 'provider'
  const taken = new Set(existing.map((p) => p.id))
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
  return id
}

/** The blank profile a fresh install starts with; nothing refers to it yet. */
function isUntouchedPlaceholder(p: CustomProviderProfile): boolean {
  return !p.baseUrl && !p.model && !p.apiKey
}

/**
 * Adds a profile and makes it the active provider. The empty placeholder a fresh install carries
 * is replaced rather than left behind as a dead "Custom" entry.
 */
export function addCustomProvider(
  settings: AppSettings,
  input: NewCustomProvider,
): { settings: AppSettings; id: string } {
  const kept = settings.customProviders.filter(
    (p) => !(settings.customProviders.length === 1 && isUntouchedPlaceholder(p)),
  )
  const name = input.name.trim() || 'Provider'
  const id = uniqueProfileId(kept, name)
  const profile: CustomProviderProfile = {
    id,
    name,
    baseUrl: input.baseUrl.trim(),
    apiKey: (input.apiKey ?? '').trim(),
    model: (input.model ?? '').trim(),
    apiStyle: input.apiStyle,
    contextTokens: CUSTOM_LLM_DEFAULT_CONTEXT_TOKENS,
  }
  return {
    id,
    settings: {
      ...settings,
      llmProvider: 'custom',
      customProviders: [...kept, profile],
      activeCustomProviderId: id,
      // A new profile that reuses a removed id takes over that id's old refs.
      removedCustomProviderIds: (settings.removedCustomProviderIds ?? []).filter((r) => r !== id),
    },
  }
}

function pinTargetsProfile(pin: string, settings: AppSettings, id: string): boolean {
  const parsed = parsePinnedId(pin)
  if (parsed?.provider !== 'custom') return false
  return resolveCustomModelRef(settings, parsed.modelId)?.profile.id === id
}

/**
 * Removes a profile with its pins, so the switcher never offers a model on an endpoint that is
 * gone. The last profile cannot be removed: the Custom provider always needs a target. Its key
 * leaves the encrypted store on the next save, which replaces the whole secret set.
 */
export function removeCustomProvider(settings: AppSettings, id: string): AppSettings {
  const rest = settings.customProviders.filter((p) => p.id !== id)
  if (rest.length === settings.customProviders.length || rest.length === 0) return settings
  return {
    ...settings,
    customProviders: rest,
    activeCustomProviderId:
      settings.activeCustomProviderId === id ? rest[0].id : settings.activeCustomProviderId,
    pinnedModels: (settings.pinnedModels ?? []).filter(
      (pin) => !pinTargetsProfile(pin, settings, id),
    ),
    removedCustomProviderIds: [
      ...(settings.removedCustomProviderIds ?? []).filter((r) => r !== id),
      id,
    ],
    // Sub-agent roles on this profile go back to following the active one.
    subAgent: {
      ...settings.subAgent,
      customProviderId:
        settings.subAgent.customProviderId === id ? undefined : settings.subAgent.customProviderId,
      codingCustomProviderId:
        settings.subAgent.codingCustomProviderId === id
          ? undefined
          : settings.subAgent.codingCustomProviderId,
    },
  }
}

/** Display name of the profile a Custom model ref points at, e.g. "LM Studio". */
export function customProviderNameForRef(
  settings: Pick<AppSettings, 'customProviders' | 'activeCustomProviderId'>,
  modelRef: string,
): string {
  return resolveCustomModelRef(settings, modelRef)?.profile.name ?? 'Custom'
}

export function activeCustomProviderName(
  settings: Pick<AppSettings, 'customProviders' | 'activeCustomProviderId'>,
): string {
  return activeCustomProvider(settings)?.name ?? 'Custom'
}
