import { activeCustomProvider, getLlmProvider, llmProviderModel } from '@/lib/llmProviders'
import type { AppSettings } from '@/lib/settings'

export function llmModelLabel(settings: AppSettings): string {
  return llmProviderModel(settings, getLlmProvider(settings.llmProvider)?.id ?? 'openrouter')
}

export function llmProviderTitle(settings: AppSettings): string {
  // A Custom endpoint is known by the name the user gave it (LM Studio, Groq, ...).
  const source =
    settings.llmProvider === 'custom'
      ? activeCustomProvider(settings)?.name || 'custom'
      : settings.llmProvider
  return `${source}: ${llmModelLabel(settings)}`
}
