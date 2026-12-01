import {
  DEEPSEEK_LLM_PRESET_MODELS,
  NVIDIA_LLM_PRESET_MODELS,
  OPENCODE_GO_LLM_PRESET_MODELS,
  OPENROUTER_LLM_PRESET_MODELS,
} from '@/lib/cloudLlmPresets'
import { getLlmProvider, llmProviderModel } from '@/lib/llmProviders'
import type { AppSettings, LlmProvider } from '@/lib/settings'

/** Longest-first so `opencode-go:` wins over shorter prefixes. */
const SCOPED_PROVIDERS: LlmProvider[] = [
  'opencode-go',
  'openrouter',
  'deepseek',
  'custom',
  'nvidia',
  'ollama',
]

/** Canonical pin: `provider:modelId` (never collide across providers). */
export function toScopedPinnedId(provider: LlmProvider, modelId: string): string {
  const raw = unwrapPinnedModelId(provider, modelId.trim())
  if (!raw) return ''
  return `${provider}:${raw}`
}

export function parsePinnedId(pinnedId: string): { provider: LlmProvider; modelId: string } | null {
  const id = pinnedId.trim()
  if (!id) return null

  for (const provider of SCOPED_PROVIDERS) {
    const prefix = `${provider}:`
    if (id.startsWith(prefix)) {
      const modelId = id.slice(prefix.length).trim()
      if (modelId) return { provider, modelId }
    }
  }

  // Legacy ollama/ prefix from earlier pin format.
  if (id.startsWith('ollama/')) {
    const modelId = id.slice('ollama/'.length).trim()
    if (modelId) return { provider: 'ollama', modelId }
  }

  return null
}

/** Strip provider scope (and legacy ollama/) when writing into settings model fields. */
export function unwrapPinnedModelId(provider: LlmProvider, modelId: string): string {
  const id = modelId.trim()
  if (!id) return ''
  const parsed = parsePinnedId(id)
  if (parsed) return parsed.modelId
  if (provider === 'ollama' && id.startsWith('ollama/')) {
    return id.slice('ollama/'.length).trim()
  }
  return id
}

/** @deprecated Use toScopedPinnedId('ollama', name) */
export function toOllamaPinnedId(modelName: string): string {
  return toScopedPinnedId('ollama', modelName)
}

/** @deprecated Use unwrapPinnedModelId('ollama', id) */
export function fromOllamaPinnedId(pinnedId: string): string {
  return unwrapPinnedModelId('ollama', pinnedId)
}

export function currentPinnedModelId(settings: AppSettings): string {
  const provider = getLlmProvider(settings.llmProvider)?.id ?? 'openrouter'
  return toScopedPinnedId(provider, llmProviderModel(settings, provider))
}

/** Apply a scoped pin (`provider:modelId`) onto settings; no-op when empty/unparseable. */
export function applyScopedModelToSettings(
  settings: AppSettings,
  scopedId: string | null | undefined,
): AppSettings {
  const parsed = scopedId ? parsePinnedId(scopedId) : null
  if (!parsed) return settings
  return applyModelSwitcherSelection(settings, parsed.provider, parsed.modelId)
}

export function pinnedIdLabel(pinnedId: string): string {
  return parsePinnedId(pinnedId)?.modelId ?? pinnedId
}

export function pinBelongsToProvider(pinnedId: string, provider: LlmProvider): boolean {
  return parsePinnedId(pinnedId)?.provider === provider
}

export function pinsForProvider(pinned: string[], provider: LlmProvider): string[] {
  return pinned.filter((id) => pinBelongsToProvider(id, provider))
}

/**
 * Migrate legacy bare / partially-scoped pins into `provider:modelId`.
 * Ambiguous bare ids that exist in OpenRouter + NVIDIA prefer OpenRouter.
 */
export function normalizePinnedModels(raw: unknown, fallback?: string[]): string[] {
  const input = Array.isArray(raw)
    ? raw.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
    : null
  if (input == null) return fallback ? [...fallback] : []

  const out: string[] = []
  const seen = new Set<string>()

  for (const entry of input) {
    const migrated = migrateLegacyPin(entry.trim())
    if (!migrated || seen.has(migrated)) continue
    seen.add(migrated)
    out.push(migrated)
  }
  return out
}

function migrateLegacyPin(id: string): string | null {
  // CrofAI was retired; do not reinterpret its old scoped pins as OpenRouter.
  if (id.startsWith('crofai:')) return null
  // The OpenAI provider became Custom, which took over its endpoint and models.
  if (id.startsWith('openai:')) {
    const modelId = id.slice('openai:'.length).trim()
    return modelId ? toScopedPinnedId('custom', modelId) : null
  }

  const parsed = parsePinnedId(id)
  if (parsed) return toScopedPinnedId(parsed.provider, parsed.modelId)

  if (OPENROUTER_LLM_PRESET_MODELS.some((p) => p.id === id)) {
    return toScopedPinnedId('openrouter', id)
  }
  if (NVIDIA_LLM_PRESET_MODELS.some((p) => p.id === id)) {
    return toScopedPinnedId('nvidia', id)
  }
  if (DEEPSEEK_LLM_PRESET_MODELS.some((p) => p.id === id)) {
    return toScopedPinnedId('deepseek', id)
  }
  if (OPENCODE_GO_LLM_PRESET_MODELS.some((p) => p.id === id)) {
    return toScopedPinnedId('opencode-go', id)
  }

  return toScopedPinnedId('openrouter', id)
}

export function applyModelSwitcherSelection(
  settings: AppSettings,
  provider: LlmProvider,
  modelId: string,
): AppSettings {
  const model = unwrapPinnedModelId(provider, modelId)
  const descriptor = getLlmProvider(provider)
  if (!model || !descriptor) return settings
  return descriptor.selectModel(settings, model)
}
