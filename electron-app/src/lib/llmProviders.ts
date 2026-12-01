import type { CloudLlmChatConfig, CloudLlmSettingsSlice, CustomLlmRoute } from '@/lib/cloudLlm'
import {
  normalizeDeepSeekModelId,
  normalizeNvidiaModelId,
  normalizeOpenCodeGoModelId,
  normalizeOpenRouterModelId,
} from '@/lib/cloudLlmPresets'
import { customLlmProxyBaseUrl, nvidiaApiBaseUrl, opencodeGoApiBaseUrl } from '@/lib/platform'
import type {
  AppSettings,
  CustomLlmApiStyle,
  CustomProviderProfile,
  LlmProvider,
} from '@/lib/settings'

/**
 * One place that knows what each LLM provider is called, where its model lives in settings and
 * how a chat request to it is configured. Callers look a provider up here instead of switching on
 * its id, so adding a provider touches this file rather than every consumer.
 */

/** Settings a provider reads its current model from. */
export type LlmModelSource = Pick<
  AppSettings,
  | 'ollamaModel'
  | 'openrouterModel'
  | 'nvidiaModel'
  | 'deepseekModel'
  | 'opencodeGoModel'
  | 'customProviders'
  | 'activeCustomProviderId'
>

export type CustomProvidersSlice = {
  customProviders?: CustomProviderProfile[]
  activeCustomProviderId?: string
  removedCustomProviderIds?: string[]
}

/**
 * The Custom endpoint as flat fields. Narrow request slices (sub-agent keys, compression,
 * memory extraction) carry the active profile in this shape.
 */
export type CustomEndpointFields = {
  customBaseUrl: string
  customApiKey: string
  customModel: string
  customApiStyle: CustomLlmApiStyle
}

export type LlmProviderDescriptor = {
  id: LlmProvider
  label: string
  /** Served through the OpenAI-compatible cloud path rather than the Ollama client. */
  cloud: boolean
  /** False for Custom: a local server often takes no key at all. */
  requiresApiKey: boolean
  /** Model id as stored, for display and context lookup. */
  currentModel(settings: LlmModelSource): string
  /**
   * The part of a pin after `<provider>:`. Equal to the model except for Custom, where it is
   * `<profileId>:<model>` so the same model on two endpoints gets two pins.
   */
  currentModelRef(settings: LlmModelSource): string
  normalizeModel(raw: string): string
  /** Settings with this provider active and `modelRef` (see currentModelRef) selected. */
  selectModel(settings: AppSettings, modelRef: string): AppSettings
  /** Null for providers that do not use the cloud path (Ollama). */
  chatConfig(settings: CloudLlmSettingsSlice, modelOverride?: string): CloudLlmChatConfig | null
}

export function customLlmRoute(settings: {
  customBaseUrl?: string
  customApiStyle?: CustomLlmApiStyle
}): CustomLlmRoute {
  return {
    upstream: (settings.customBaseUrl || '').trim().replace(/\/+$/, ''),
    apiStyle: settings.customApiStyle || 'chat-completions',
  }
}

// ── Custom profiles ─────────────────────────────────────────────────────

/** The profile Custom requests go to; null only for settings that skipped normalization. */
export function activeCustomProvider(settings: CustomProvidersSlice): CustomProviderProfile | null {
  const list = settings.customProviders ?? []
  return list.find((p) => p.id === settings.activeCustomProviderId) ?? list[0] ?? null
}

/** True when the active provider takes the `max` think level: a Custom endpoint on Messages. */
export function supportsMaxThinkLevel(
  settings: CustomProvidersSlice & { llmProvider?: string },
): boolean {
  return (
    settings.llmProvider === 'custom' && activeCustomProvider(settings)?.apiStyle === 'messages'
  )
}

export function customEndpointFields(
  profile: CustomProviderProfile | null | undefined,
): CustomEndpointFields {
  return {
    customBaseUrl: profile?.baseUrl ?? '',
    customApiKey: profile?.apiKey ?? '',
    customModel: profile?.model ?? '',
    customApiStyle: profile?.apiStyle ?? 'chat-completions',
  }
}

/** Flat fields of the active profile, for the narrow request slices. */
/**
 * Points the flat Custom endpoint fields at one profile, for callers (the sub-agent) that may run
 * on a different profile than the main chat. An unknown or unset id keeps the fields as they are,
 * which is the active profile.
 */
export function withCustomProfile<
  T extends Partial<Omit<CustomEndpointFields, 'customModel'>> & {
    customProviders?: CustomProviderProfile[]
  },
>(fields: T, profileId: string | null | undefined): T {
  const profile = profileId ? fields.customProviders?.find((p) => p.id === profileId) : undefined
  if (!profile) return fields
  return {
    ...fields,
    customBaseUrl: profile.baseUrl,
    customApiKey: profile.apiKey,
    customApiStyle: profile.apiStyle,
  }
}

export function activeCustomEndpointFields(settings: CustomProvidersSlice): CustomEndpointFields {
  return customEndpointFields(activeCustomProvider(settings))
}

/**
 * Whole settings carry profiles; the narrow slices built for side requests carry flat fields.
 * Both reach chatConfig, so it reads whichever is present.
 */
function customEndpointOf(settings: CloudLlmSettingsSlice): Partial<CustomEndpointFields> {
  return Array.isArray(settings.customProviders) ? activeCustomEndpointFields(settings) : settings
}

// Mirrors CUSTOM_PROVIDER_LEGACY_ID; settings.ts imports this module, so it cannot import back.
const LEGACY_ID = 'default'

export function customModelRef(profileId: string, model: string): string {
  return `${profileId}:${model}`
}

/**
 * Splits a Custom model ref (`<profileId>:<model>`). Refs saved before profiles existed hold only
 * the model (which may itself contain ':', e.g. `qwen:7b`); when the prefix names no profile, the
 * whole ref is the model on the legacy profile, or the active one if that is gone.
 */
export function resolveCustomModelRef(
  settings: CustomProvidersSlice,
  ref: string,
): { profile: CustomProviderProfile; model: string } | null {
  const id = ref.trim()
  if (!id) return null
  const list = settings.customProviders ?? []
  const colon = id.indexOf(':')
  if (colon > 0) {
    const prefix = id.slice(0, colon)
    const profile = list.find((p) => p.id === prefix)
    const model = id.slice(colon + 1).trim()
    if (profile && model) return { profile, model }
    // The profile was removed: nothing to send this to, rather than another endpoint.
    if (!profile && settings.removedCustomProviderIds?.includes(prefix)) return null
  }
  const fallback = list.find((p) => p.id === LEGACY_ID) ?? activeCustomProvider(settings)
  return fallback ? { profile: fallback, model: id } : null
}

export function updateCustomProvider(
  settings: AppSettings,
  id: string,
  patch: Partial<Omit<CustomProviderProfile, 'id'>>,
): AppSettings {
  return {
    ...settings,
    customProviders: settings.customProviders.map((p) => (p.id === id ? { ...p, ...patch } : p)),
  }
}

// ── Registry ────────────────────────────────────────────────────────────

type BuiltinModelField =
  'ollamaModel' | 'openrouterModel' | 'nvidiaModel' | 'deepseekModel' | 'opencodeGoModel'

function fieldModel(field: BuiltinModelField) {
  return {
    currentModel: (s: LlmModelSource) => s[field],
    currentModelRef: (s: LlmModelSource) => s[field],
    selectModel: (settings: AppSettings, model: string): AppSettings => ({
      ...settings,
      llmProvider: PROVIDER_OF_FIELD[field],
      [field]: model,
    }),
  }
}

const PROVIDER_OF_FIELD: Record<BuiltinModelField, LlmProvider> = {
  ollamaModel: 'ollama',
  openrouterModel: 'openrouter',
  nvidiaModel: 'nvidia',
  deepseekModel: 'deepseek',
  opencodeGoModel: 'opencode-go',
}

const trim = (raw: string) => raw.trim()

const PROVIDERS: readonly LlmProviderDescriptor[] = [
  {
    id: 'ollama',
    label: 'Ollama',
    cloud: false,
    requiresApiKey: false,
    ...fieldModel('ollamaModel'),
    normalizeModel: trim,
    chatConfig: () => null,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    cloud: true,
    requiresApiKey: true,
    ...fieldModel('openrouterModel'),
    normalizeModel: normalizeOpenRouterModelId,
    selectModel: (settings, model) => ({
      ...settings,
      llmProvider: 'openrouter',
      openrouterModel: model,
      openrouterProviderOnly: ((settings.openrouterProviderByModel || {})[model] || '').trim(),
    }),
    chatConfig: (s, modelOverride) => ({
      baseUrl: s.openrouterBaseUrl,
      apiKey: s.openrouterApiKey,
      model: modelOverride || s.openrouterModel,
      providerOnly: s.openrouterProviderOnly?.trim() || undefined,
    }),
  },
  {
    id: 'nvidia',
    label: 'NVIDIA',
    cloud: true,
    requiresApiKey: true,
    ...fieldModel('nvidiaModel'),
    normalizeModel: normalizeNvidiaModelId,
    chatConfig: (s, modelOverride) => ({
      baseUrl: nvidiaApiBaseUrl(s.nvidiaBaseUrl, s.ttsBaseUrl),
      apiKey: s.nvidiaApiKey || '',
      model: modelOverride || s.nvidiaModel || '',
    }),
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    cloud: true,
    requiresApiKey: true,
    ...fieldModel('deepseekModel'),
    normalizeModel: normalizeDeepSeekModelId,
    chatConfig: (s, modelOverride) => ({
      baseUrl: s.deepseekBaseUrl || '',
      apiKey: s.deepseekApiKey || '',
      model: modelOverride || s.deepseekModel || '',
      thinkLevel: s.llmThinkLevel,
    }),
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    cloud: true,
    requiresApiKey: true,
    ...fieldModel('opencodeGoModel'),
    normalizeModel: normalizeOpenCodeGoModelId,
    chatConfig: (s, modelOverride) => ({
      // Upstream has no CORS; always use the local tools reverse proxy (desktop + LAN).
      baseUrl: opencodeGoApiBaseUrl(s.ttsBaseUrl),
      apiKey: s.opencodeGoApiKey || '',
      model: modelOverride || s.opencodeGoModel || '',
      thinkLevel: s.llmThinkLevel,
    }),
  },
  {
    id: 'custom',
    label: 'Custom',
    cloud: true,
    requiresApiKey: false,
    currentModel: (s) => activeCustomProvider(s)?.model ?? '',
    currentModelRef: (s) => {
      const p = activeCustomProvider(s)
      return p?.model ? customModelRef(p.id, p.model) : ''
    },
    normalizeModel: trim,
    selectModel: (settings, modelRef) => {
      const resolved = resolveCustomModelRef(settings, modelRef)
      if (!resolved) return settings
      return {
        ...updateCustomProvider(settings, resolved.profile.id, { model: resolved.model }),
        llmProvider: 'custom',
        activeCustomProviderId: resolved.profile.id,
      }
    },
    chatConfig: (s, modelOverride) => {
      const endpoint = customEndpointOf(s)
      return {
        baseUrl: customLlmProxyBaseUrl(s.ttsBaseUrl),
        apiKey: endpoint.customApiKey || '',
        model: modelOverride || endpoint.customModel || '',
        thinkLevel: s.llmThinkLevel,
        custom: customLlmRoute(endpoint),
      }
    },
  },
]

const BY_ID = new Map<string, LlmProviderDescriptor>(PROVIDERS.map((p) => [p.id, p]))

export const LLM_PROVIDER_IDS: readonly LlmProvider[] = PROVIDERS.map((p) => p.id)

export function listLlmProviders(): readonly LlmProviderDescriptor[] {
  return PROVIDERS
}

export function isLlmProvider(value: unknown): value is LlmProvider {
  return typeof value === 'string' && BY_ID.has(value)
}

/** Null for an unknown id, so each caller decides its fallback instead of silently guessing. */
export function getLlmProvider(id: string | null | undefined): LlmProviderDescriptor | null {
  return (id && BY_ID.get(id)) || null
}

/** Raw model id stored for `provider`, or '' when the provider is unknown. */
export function llmProviderModel(settings: LlmModelSource, provider: string): string {
  return getLlmProvider(provider)?.currentModel(settings) ?? ''
}
