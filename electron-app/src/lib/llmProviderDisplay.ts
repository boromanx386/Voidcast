import { getLlmProvider, llmProviderModel } from '@/lib/llmProviders'
import type { AppSettings } from '@/lib/settings'

export function llmModelLabel(settings: AppSettings): string {
  return llmProviderModel(settings, getLlmProvider(settings.llmProvider)?.id ?? 'openrouter')
}

export function llmProviderTitle(settings: AppSettings): string {
  return `${settings.llmProvider}: ${llmModelLabel(settings)}`
}
