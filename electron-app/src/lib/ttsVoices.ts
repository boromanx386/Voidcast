import {
  FISH_AUDIO_TTS_VOICES,
  FISH_AUDIO_VOICE_LABELS,
  normalizeOpenRouterTtsModel,
  normalizeRunwareTtsModel,
  OPENROUTER_TTS_VOICES_BY_MODEL,
  openRouterTtsUsesReferenceVoice,
  RUNWARE_TTS_VOICE_LABELS,
  RUNWARE_TTS_VOICES_BY_MODEL,
} from '@/lib/settings'
import type { AgentTtsConfig } from '@/lib/toolExecTypes'

type ModelVoices = { model: string; ids: readonly string[]; labels: Record<string, string> }

/** Voices of the configured model. Empty for a custom model: its voices are not known here. */
function configuredModelVoices(tts: AgentTtsConfig): ModelVoices {
  if (tts.ttsProvider === 'runware-xai') {
    const model = normalizeRunwareTtsModel(tts.runwareTtsModel)
    return {
      model,
      ids: RUNWARE_TTS_VOICES_BY_MODEL[model] ?? [],
      labels: RUNWARE_TTS_VOICE_LABELS,
    }
  }
  const model = normalizeOpenRouterTtsModel(tts.openrouterTtsModel)
  return {
    model,
    ids: openRouterTtsUsesReferenceVoice(model)
      ? FISH_AUDIO_TTS_VOICES
      : (OPENROUTER_TTS_VOICES_BY_MODEL[model] ?? []),
    labels: FISH_AUDIO_VOICE_LABELS,
  }
}

/** Resolve the `voice` argument of generate_tts; `message` ends the call without synthesis. */
export function resolveAgentTtsVoice(
  tts: AgentTtsConfig,
  requested: string,
): { voice: string } | { message: string } {
  if (tts.ttsProvider === 'local') {
    return { message: 'Error: the local TTS provider has no voice list. Omit voice.' }
  }
  const { model, ids, labels } = configuredModelVoices(tts)
  const wanted = requested.trim().toLowerCase()
  const list = ids.length
    ? `Voices for ${model}: ${ids.map((id) => labels[id] ?? id).join(', ')}`
    : `The voice list for ${model} is not known. Omit voice to use the one from Options.`
  if (wanted === 'list') return { message: list }

  const match = ids.find(
    (id) => id.toLowerCase() === wanted || labels[id]?.toLowerCase() === wanted,
  )
  if (match) return { voice: match }
  // Custom models and Fish Audio reference ids are valid without being in a list.
  if (ids.length === 0 || /^[0-9a-f]{32}$/.test(wanted)) return { voice: requested.trim() }
  return { message: `Error: unknown voice "${requested.trim()}". ${list}` }
}
