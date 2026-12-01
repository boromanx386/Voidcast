import type { CloudLlmChatConfig, CloudLlmSettingsSlice, CustomLlmRoute } from '@/lib/cloudLlm'
import {
  normalizeDeepSeekModelId,
  normalizeNvidiaModelId,
  normalizeOpenCodeGoModelId,
  normalizeOpenRouterModelId,
} from '@/lib/cloudLlmPresets'
import { customLlmProxyBaseUrl, nvidiaApiBaseUrl, opencodeGoApiBaseUrl } from '@/lib/platform'
import type { AppSettings, CustomLlmApiStyle, LlmProvider } from '@/lib/settings'

/**
 * One place that knows what each LLM provider is called, where its model lives in settings and
 * how a chat request to it is configured. Callers look a provider up here instead of switching on
 * its id, so adding a provider touches this file rather than every consumer.
 */

export type LlmModelField =
  | 'ollamaModel'
  | 'openrouterModel'
  | 'nvidiaModel'
  | 'deepseekModel'
  | 'customModel'
  | 'opencodeGoModel'

export type LlmModelFields = Pick<AppSettings, LlmModelField>

export type LlmProviderDescriptor = {
  id: LlmProvider
  label: string
  /** Served through the OpenAI-compatible cloud path rather than the Ollama client. */
  cloud: boolean
  /** False for Custom: a local server often takes no key at all. */
  requiresApiKey: boolean
  modelField: LlmModelField
  normalizeModel(raw: string): string
  /** Settings with this provider active and `model` selected. */
  selectModel(settings: AppSettings, model: string): AppSettings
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

function plainSelect(id: LlmProvider, field: LlmModelField) {
  return (settings: AppSettings, model: string): AppSettings => ({
    ...settings,
    llmProvider: id,
    [field]: model,
  })
}

const trim = (raw: string) => raw.trim()

const PROVIDERS: readonly LlmProviderDescriptor[] = [
  {
    id: 'ollama',
    label: 'Ollama',
    cloud: false,
    requiresApiKey: false,
    modelField: 'ollamaModel',
    normalizeModel: trim,
    selectModel: plainSelect('ollama', 'ollamaModel'),
    chatConfig: () => null,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    cloud: true,
    requiresApiKey: true,
    modelField: 'openrouterModel',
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
    modelField: 'nvidiaModel',
    normalizeModel: normalizeNvidiaModelId,
    selectModel: plainSelect('nvidia', 'nvidiaModel'),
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
    modelField: 'deepseekModel',
    normalizeModel: normalizeDeepSeekModelId,
    selectModel: plainSelect('deepseek', 'deepseekModel'),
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
    modelField: 'opencodeGoModel',
    normalizeModel: normalizeOpenCodeGoModelId,
    selectModel: plainSelect('opencode-go', 'opencodeGoModel'),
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
    modelField: 'customModel',
    normalizeModel: trim,
    selectModel: plainSelect('custom', 'customModel'),
    chatConfig: (s, modelOverride) => ({
      baseUrl: customLlmProxyBaseUrl(s.ttsBaseUrl),
      apiKey: s.customApiKey || '',
      model: modelOverride || s.customModel || '',
      thinkLevel: s.llmThinkLevel,
      custom: customLlmRoute(s),
    }),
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
export function llmProviderModel(settings: LlmModelFields, provider: string): string {
  const p = getLlmProvider(provider)
  return p ? settings[p.modelField] : ''
}
