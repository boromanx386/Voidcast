import { activeCustomProvider, getLlmProvider, llmProviderModel } from '@/lib/llmProviders'
import type { AppSettings } from '@/lib/settings'

export function llmModelLabel(settings: AppSettings): string {
  return llmProviderModel(settings, getLlmProvider(settings.llmProvider)?.id ?? 'openrouter')
}

/** Provider name for the UI; a Custom endpoint is known by the name the user gave it (LM Studio, Groq, ...). */
export function llmProviderLabel(settings: AppSettings): string {
  const provider = getLlmProvider(settings.llmProvider)
  if (settings.llmProvider === 'custom') {
    return activeCustomProvider(settings)?.name.trim() || provider?.label || 'Custom'
  }
  return provider?.label ?? settings.llmProvider
}

export function llmProviderTitle(settings: AppSettings): string {
  return `${llmProviderLabel(settings)}: ${llmModelLabel(settings)}`
}
