import { currentPinnedModelId } from '@/lib/pinnedModels'
import type { AppSettings } from '@/lib/settings'

/** Sampling a model uses instead of the global defaults. A missing field falls back to them. */
export type ModelSampling = {
  temperature?: number
  topP?: number
}

/** Per-model overrides, keyed by pin id (`provider:model`, `custom:<profileId>:<model>`). */
export type ModelSamplingMap = Record<string, ModelSampling>

function clampNumber(v: unknown, min: number, max: number): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  if (!Number.isFinite(n)) return undefined
  return Math.min(max, Math.max(min, n))
}

export function normalizeModelSampling(raw: unknown): ModelSamplingMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: ModelSamplingMap = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = key.trim()
    if (!id || !value || typeof value !== 'object') continue
    const v = value as Record<string, unknown>
    const entry: ModelSampling = {}
    const temperature = clampNumber(v.temperature, 0, 2)
    const topP = clampNumber(v.topP, 0, 1)
    if (temperature !== undefined) entry.temperature = temperature
    if (topP !== undefined) entry.topP = topP
    // An entry with nothing set is the same as no entry.
    if (Object.keys(entry).length) out[id] = entry
  }
  return out
}

/** Override saved for `pinId`, or undefined when that model follows the global values. */
export function modelSamplingOverride(
  settings: Pick<AppSettings, 'modelSampling'>,
  pinId: string,
): ModelSampling | undefined {
  const id = pinId.trim()
  if (!id) return undefined
  return (settings.modelSampling ?? {})[id]
}

/**
 * Sampling for the model `settings` is on (pass settings already scoped to the turn's model).
 * top_p is only present when the user set it: unknown fields get rejected by strict gateways,
 * and a server's own default is a better guess than one we invent.
 */
export function resolveModelSampling(settings: AppSettings): {
  temperature: number
  top_p?: number
} {
  const override = modelSamplingOverride(settings, currentPinnedModelId(settings))
  return {
    temperature: override?.temperature ?? settings.llmTemperature,
    ...(override?.topP !== undefined ? { top_p: override.topP } : {}),
  }
}

/** Sets (or with null clears) the override for one model. */
export function withModelSampling(
  settings: Pick<AppSettings, 'modelSampling'>,
  pinId: string,
  next: ModelSampling | null,
): Pick<AppSettings, 'modelSampling'> {
  const id = pinId.trim()
  const map = { ...(settings.modelSampling ?? {}) }
  if (!id) return { modelSampling: map }
  delete map[id]
  const cleaned = next ? normalizeModelSampling({ [id]: next })[id] : undefined
  if (cleaned) map[id] = cleaned
  return { modelSampling: map }
}
