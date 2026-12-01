import {
  DEEPSEEK_LLM_PRESET_MODELS,
  NVIDIA_LLM_PRESET_MODELS,
  OPENCODE_GO_LLM_PRESET_MODELS,
  OPENROUTER_LLM_PRESET_MODELS,
} from '@/lib/cloudLlmPresets'
import {
  type CustomProvidersSlice,
  customModelRef,
  getLlmProvider,
  resolveCustomModelRef,
} from '@/lib/llmProviders'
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

/** Pin id of the model currently selected for `provider` (the active profile for Custom). */
export function providerPinnedId(settings: AppSettings, provider: LlmProvider): string {
  const descriptor = getLlmProvider(provider)
  return descriptor ? toScopedPinnedId(provider, descriptor.currentModelRef(settings)) : ''
}

export function currentPinnedModelId(settings: AppSettings): string {
  return providerPinnedId(settings, getLlmProvider(settings.llmProvider)?.id ?? 'openrouter')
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
  const parsed = parsePinnedId(pinnedId)
  if (!parsed) return pinnedId
  // Custom pins are `custom:<profileId>:<model>`; the profile id is not part of the name.
  if (parsed.provider === 'custom') {
    const colon = parsed.modelId.indexOf(':')
    return colon > 0 ? parsed.modelId.slice(colon + 1) : parsed.modelId
  }
  return parsed.modelId
}

/**
 * Rewrites Custom pins to `custom:<profileId>:<model>`. Pins from before profiles hold only the
 * model; resolveCustomModelRef assigns them to the profile the old single endpoint became.
 * Idempotent, so it runs on every load.
 */
export function canonicalizeCustomPins(pins: string[], custom: CustomProvidersSlice): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const pin of pins) {
    const parsed = parsePinnedId(pin)
    const resolved =
      parsed?.provider === 'custom' ? resolveCustomModelRef(custom, parsed.modelId) : null
    const next = resolved
      ? toScopedPinnedId('custom', customModelRef(resolved.profile.id, resolved.model))
      : pin
    if (!next || seen.has(next)) continue
    seen.add(next)
    out.push(next)
  }
  return out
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
