import {
  normalizeDeepSeekModelId,
  normalizeNvidiaModelId,
  normalizeOpenCodeGoModelId,
  normalizeOpenRouterModelId,
  detectSubAgentProvider,
  isSubAgentProviderId,
  type SubAgentProviderId,
} from '@/lib/cloudLlmPresets'
import { isLlmProvider } from '@/lib/llmProviders'
import { canonicalizeCustomPins, normalizePinnedModels } from '@/lib/pinnedModels'
import { type ModelSamplingMap, normalizeModelSampling } from '@/lib/modelSampling'
import type { AgentChatMode } from '@/types/chat'
import { normalizeAgentChatMode } from '@/types/chat'

export type { AgentChatMode } from '@/types/chat'
export {
  normalizeAgentChatMode,
  isPlanChatMode,
  isReadOnlyAgentMode,
  isTeamChatMode,
} from '@/types/chat'

export type VoiceMode = 'design' | 'clone'
export type AutoVoiceMode = 'full' | 'brief'

/** 'none' disables speech output: no SPEAK button, no AUTO_VOICE, no generate_tts. */
export type TtsProvider = 'none' | 'local' | 'runware-xai' | 'openrouter-tts'
export type SttProvider = 'none' | 'openrouter' | 'whistle'
/** Backend for generate_image / edit_image_runware tools. */
export type ImageProvider = 'runware' | 'openrouter'
/** Music backend for generate_music_runware: Runware ACE-Step or an OpenRouter audio model. */
export type MusicProvider = 'runware' | 'openrouter'

/** Default OpenRouter TTS model (OpenAI gpt-4o-mini-tts was removed from OpenRouter). */
export const OPENROUTER_TTS_MODEL_DEFAULT = 'google/gemini-3.1-flash-tts-preview'

/** Default OpenRouter image model (Nano Banana 2 Lite). */
/** Google Lyria 3 on OpenRouter: chat-completions models that stream the song as audio. */
export const OPENROUTER_MUSIC_MODELS = [
  {
    id: 'google/lyria-3-pro-preview',
    label: 'Lyria 3 Pro — full song with vocals ($0.08 per song)',
  },
  {
    id: 'google/lyria-3-clip-preview',
    label: 'Lyria 3 Clip — 30 s clip or loop ($0.04 per clip)',
  },
] as const

export const OPENROUTER_MUSIC_MODEL_DEFAULT = OPENROUTER_MUSIC_MODELS[0].id

export function normalizeOpenRouterMusicModel(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  return s || OPENROUTER_MUSIC_MODEL_DEFAULT
}

export const OPENROUTER_IMAGE_MODEL_DEFAULT = 'google/gemini-3.1-flash-lite-image'

/** OpenRouter dedicated Images API model (OpenAI GPT Image 2). */
export const OPENROUTER_GPT_IMAGE_2_MODEL_ID = 'openai/gpt-image-2'
/** OpenRouter GPT Image 2.5 — precision tier (dedicated Images API). */
export const OPENROUTER_GPT_IMAGE_2_5_SUNBURST_MODEL_ID = 'openai/gpt-image-2.5-sunburst'
/** OpenRouter GPT Image 2.5 — speed tier (dedicated Images API). */
export const OPENROUTER_GPT_IMAGE_2_5_FLARE_MODEL_ID = 'openai/gpt-image-2.5-flare'
/** OpenRouter GPT Image 2.6 — precision tier (dedicated Images API). */
export const OPENROUTER_GPT_IMAGE_2_6_SUNBURST_MODEL_ID = 'openai/gpt-image-2.6-sunburst'
/** OpenRouter GPT Image 2.6 — speed tier (dedicated Images API). */
export const OPENROUTER_GPT_IMAGE_2_6_FLARE_MODEL_ID = 'openai/gpt-image-2.6-flare'

/** Quality levels accepted by OpenAI GPT Image models. 2.5 and 2.6 add `xhigh` and `max`. */
export type GptImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const GPT_IMAGE_QUALITY_SET = new Set<string>(['auto', 'low', 'medium', 'high', 'xhigh', 'max'])

/** Type guard for a GPT Image quality value. */
export function isGptImageQuality(value: unknown): value is GptImageQuality {
  return typeof value === 'string' && GPT_IMAGE_QUALITY_SET.has(value)
}

export const OPENROUTER_IMAGE_MODEL_PRESETS: Array<{ id: string; label: string }> = [
  {
    id: OPENROUTER_IMAGE_MODEL_DEFAULT,
    label: 'Google Nano Banana 2 Lite (Gemini 3.1 Flash Lite Image)',
  },
  {
    id: 'google/gemini-3.1-flash-image',
    label: 'Google Nano Banana 2 (Gemini 3.1 Flash Image)',
  },
  {
    id: OPENROUTER_GPT_IMAGE_2_MODEL_ID,
    label: 'OpenAI GPT Image 2',
  },
  {
    id: OPENROUTER_GPT_IMAGE_2_5_SUNBURST_MODEL_ID,
    label: 'OpenAI GPT Image 2.5 Sunburst (precision)',
  },
  {
    id: OPENROUTER_GPT_IMAGE_2_5_FLARE_MODEL_ID,
    label: 'OpenAI GPT Image 2.5 Flare (speed)',
  },
  {
    id: OPENROUTER_GPT_IMAGE_2_6_SUNBURST_MODEL_ID,
    label: 'OpenAI GPT Image 2.6 Sunburst (precision)',
  },
  {
    id: OPENROUTER_GPT_IMAGE_2_6_FLARE_MODEL_ID,
    label: 'OpenAI GPT Image 2.6 Flare (speed)',
  },
]

/** Every OpenRouter model served by the dedicated Images API (OpenAI GPT Image family). */
export const OPENROUTER_DEDICATED_IMAGE_MODEL_IDS: readonly string[] = [
  OPENROUTER_GPT_IMAGE_2_MODEL_ID,
  OPENROUTER_GPT_IMAGE_2_5_SUNBURST_MODEL_ID,
  OPENROUTER_GPT_IMAGE_2_5_FLARE_MODEL_ID,
  OPENROUTER_GPT_IMAGE_2_6_SUNBURST_MODEL_ID,
  OPENROUTER_GPT_IMAGE_2_6_FLARE_MODEL_ID,
]

const OPENROUTER_DEDICATED_IMAGE_MODEL_ID_SET = new Set<string>(
  OPENROUTER_DEDICATED_IMAGE_MODEL_IDS.map((id) => id.trim().toLowerCase()),
)

/** True when `model` is any GPT Image model served via OpenRouter's dedicated Images API. */
export function isOpenRouterDedicatedImageModel(model: string | undefined | null): boolean {
  const id = (model ?? '').trim().toLowerCase()
  if (!id) return false
  return OPENROUTER_DEDICATED_IMAGE_MODEL_ID_SET.has(id) || id.startsWith('openai/gpt-image-')
}

export function usesOpenRouterDedicatedImageApi(model: string | undefined | null): boolean {
  return isOpenRouterDedicatedImageModel(normalizeOpenRouterImageModel(model))
}

function defaultOpenRouterImageProfiles(): Record<string, RunwareModelProfile> {
  return {
    [OPENROUTER_IMAGE_MODEL_DEFAULT]: {
      width: 1024,
      height: 1024,
      steps: 20,
      cfgScale: 7,
    },
    'google/gemini-3.1-flash-image': {
      width: 1024,
      height: 1024,
      steps: 20,
      cfgScale: 7,
    },
    [OPENROUTER_GPT_IMAGE_2_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 20,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [OPENROUTER_GPT_IMAGE_2_5_SUNBURST_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 20,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [OPENROUTER_GPT_IMAGE_2_5_FLARE_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 20,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [OPENROUTER_GPT_IMAGE_2_6_SUNBURST_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 20,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [OPENROUTER_GPT_IMAGE_2_6_FLARE_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 20,
      cfgScale: 7,
      gptQuality: 'auto',
    },
  }
}

function normalizeOpenRouterImageProfile(
  modelId: string,
  incoming: Partial<RunwareModelProfile> | undefined,
  fallback: RunwareModelProfile,
): RunwareModelProfile {
  const isGpt = usesOpenRouterDedicatedImageApi(modelId)
  const minSide = isGpt ? 480 : 256
  const maxSide = isGpt ? 3840 : 2048
  const w = Number(incoming?.width)
  const h = Number(incoming?.height)
  const gptQualityRaw = typeof incoming?.gptQuality === 'string' ? incoming.gptQuality : ''
  const normalizedGptQuality = isGptImageQuality(gptQualityRaw) ? gptQualityRaw : undefined
  const transparentBackground =
    typeof incoming?.transparentBackground === 'boolean'
      ? incoming.transparentBackground
      : undefined
  return {
    width: Number.isFinite(w) ? clamp(Math.round(w), minSide, maxSide) : fallback.width,
    height: Number.isFinite(h) ? clamp(Math.round(h), minSide, maxSide) : fallback.height,
    steps: fallback.steps,
    cfgScale: fallback.cfgScale,
    ...(isGpt
      ? {
          gptQuality: normalizedGptQuality ?? fallback.gptQuality ?? 'auto',
          transparentBackground: transparentBackground ?? fallback.transparentBackground ?? false,
        }
      : {}),
  }
}

export function normalizeOpenRouterImageModel(model: string | undefined | null): string {
  const trimmed = (model || '').trim()
  if (!trimmed) return OPENROUTER_IMAGE_MODEL_DEFAULT
  return trimmed
}

const RETIRED_OPENROUTER_TTS_MODELS = new Set([
  'openai/gpt-4o-mini-tts-2025-12-15',
  'openai/gpt-4o-mini-tts',
  'gpt-4o-mini-tts-2025-12-15',
  'gpt-4o-mini-tts',
])

const OPENAI_TTS_VOICES = new Set([
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'onyx',
  'nova',
  'sage',
  'shimmer',
  'verse',
  'marin',
  'cedar',
])

/** Shared Gemini TTS voice catalog (identical across the Gemini 3.1 / 3.8 TTS models). */
export const GEMINI_TTS_VOICES: readonly string[] = [
  'Zephyr',
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Leda',
  'Orus',
  'Aoede',
  'Callirrhoe',
  'Autonoe',
  'Enceladus',
  'Iapetus',
  'Umbriel',
  'Algieba',
  'Despina',
  'Erinome',
  'Algenib',
  'Rasalgethi',
  'Laomedeia',
  'Achernar',
  'Alnilam',
  'Schedar',
  'Gacrux',
  'Pulcherrima',
  'Achird',
  'Zubenelgenubi',
  'Vindemiatrix',
  'Sadachbia',
  'Sadaltager',
  'Sulafat',
]

export const OPENROUTER_TTS_MODEL_PRESETS: Array<{ id: string; label: string }> = [
  { id: 'google/gemini-3.8-flash-tts', label: 'Google Gemini 3.8 Flash TTS' },
  { id: 'google/gemini-3.8-flash-lite-tts', label: 'Google Gemini 3.8 Flash Lite TTS' },
  { id: OPENROUTER_TTS_MODEL_DEFAULT, label: 'Google Gemini 3.1 Flash TTS' },
  { id: 'hexgrad/kokoro-82m', label: 'hexgrad Kokoro 82M (cheapest)' },
  { id: 'mistralai/voxtral-mini-tts-2603', label: 'Mistral Voxtral Mini TTS' },
  { id: 'x-ai/grok-voice-tts-1.0', label: 'xAI Grok Voice TTS' },
  { id: 'microsoft/mai-voice-2', label: 'Microsoft MAI-Voice-2' },
  { id: 'canopylabs/orpheus-3b-0.1-ft', label: 'Canopy Orpheus 3B' },
  { id: 'deepgram/flux-tts:free', label: 'Deepgram Flux TTS (free)' },
  { id: 'fish-audio/s2.1-pro-free:free', label: 'Fish Audio S2.1 Pro Free (free)' },
]

export const OPENROUTER_STT_MODEL_DEFAULT = 'openai/whisper-large-v3-turbo'

export const OPENROUTER_STT_MODEL_PRESETS: Array<{ id: string; label: string }> = [
  { id: OPENROUTER_STT_MODEL_DEFAULT, label: 'OpenAI Whisper Large V3 Turbo' },
  { id: 'fish-audio/transcribe-2-pro:free', label: 'Fish Audio Transcribe 2 Pro (free)' },
]

export const OPENROUTER_TTS_VOICES_BY_MODEL: Record<string, readonly string[]> = {
  [OPENROUTER_TTS_MODEL_DEFAULT]: GEMINI_TTS_VOICES,
  'google/gemini-3.8-flash-tts': GEMINI_TTS_VOICES,
  'google/gemini-3.8-flash-lite-tts': GEMINI_TTS_VOICES,
  'hexgrad/kokoro-82m': [
    'af_bella',
    'af_heart',
    'af_sarah',
    'am_adam',
    'am_michael',
    'bf_emma',
    'bm_george',
  ],
  'mistralai/voxtral-mini-tts-2603': [
    'en_paul_neutral',
    'en_paul_happy',
    'en_paul_sad',
    'en_paul_excited',
    'en_paul_frustrated',
  ],
  'x-ai/grok-voice-tts-1.0': ['eve', 'ara', 'rex', 'sal', 'leo'],
  'microsoft/mai-voice-2': [
    'en-US-Harper:MAI-Voice-2',
    'es-MX-Valeria:MAI-Voice-2',
    'fr-FR-Soleil:MAI-Voice-2',
    'de-DE-Klaus:MAI-Voice-2',
  ],
  'canopylabs/orpheus-3b-0.1-ft': ['tara', 'leah', 'jess', 'leo', 'dan'],
  'deepgram/flux-tts:free': [
    'flux-haley-en',
    'flux-heather-en',
    'flux-priya-en',
    'flux-jack-en',
    'flux-bruce-en',
    'flux-rufus-en',
    'flux-drew-en',
  ],
}

/**
 * Fish Audio models pick a voice from a `reference_id` (a public Fish Audio voice-model id)
 * rather than a fixed catalog, and they publish none on OpenRouter. Omitting `voice`
 * makes every request come back with a *different* random voice, so we ship one stable
 * public default to keep batches consistent. The field stays free-form so any reference_id
 * can be pasted in. The same reference_id works for the paid Runware Fish Audio model and
 * for the free OpenRouter one.
 *
 * Free character voices (first entry = default):
 * https://fish.audio/m/d75c270eaee14c8aa1e9e980cc37cf1b/ "Peter Griffin"
 * https://fish.audio/m/d7c74eccec0c4382bdc56c3a3b63d21f/ "Rick Sanchez"
 * Neutral fallback: "DL" (Male/Old/Narration)
 * https://fish.audio/m/1936333080804be19655c6749b2ae7b2/
 */
export const FISH_AUDIO_PETER_VOICE = 'd75c270eaee14c8aa1e9e980cc37cf1b'
export const FISH_AUDIO_RICK_VOICE = 'd7c74eccec0c4382bdc56c3a3b63d21f'
export const FISH_AUDIO_NEUTRAL_VOICE = '1936333080804be19655c6749b2ae7b2'

/** Fish Audio `reference_id` → display name (free OpenRouter picker; Runware has its own map). */
export const FISH_AUDIO_VOICE_LABELS: Record<string, string> = {
  [FISH_AUDIO_PETER_VOICE]: 'Peter Griffin',
  [FISH_AUDIO_RICK_VOICE]: 'Rick Sanchez',
  [FISH_AUDIO_NEUTRAL_VOICE]: 'DL (Male/Old/Narration)',
}

export const FISH_AUDIO_DEFAULT_VOICE = FISH_AUDIO_PETER_VOICE
export const FISH_AUDIO_TTS_VOICES: readonly string[] = [
  FISH_AUDIO_PETER_VOICE,
  FISH_AUDIO_RICK_VOICE,
  FISH_AUDIO_NEUTRAL_VOICE,
]

/** True for models whose `voice` is a free-form reference_id (Fish Audio), not a fixed catalog. */
export function openRouterTtsUsesReferenceVoice(model: string): boolean {
  return model.trim().startsWith('fish-audio/')
}

export function openRouterTtsVoicesForModel(model: string): readonly string[] {
  const id = model.trim()
  if (openRouterTtsUsesReferenceVoice(id)) return FISH_AUDIO_TTS_VOICES
  return (
    OPENROUTER_TTS_VOICES_BY_MODEL[id] ??
    OPENROUTER_TTS_VOICES_BY_MODEL[OPENROUTER_TTS_MODEL_DEFAULT]
  )
}

export function openRouterTtsDefaultVoice(model: string): string {
  return openRouterTtsVoicesForModel(model)[0] || ''
}

export function normalizeOpenRouterTtsModel(model: string | undefined): string {
  const trimmed = (model || '').trim()
  if (
    !trimmed ||
    RETIRED_OPENROUTER_TTS_MODELS.has(trimmed) ||
    trimmed.startsWith('openai/gpt-4o-mini-tts')
  ) {
    return OPENROUTER_TTS_MODEL_DEFAULT
  }
  return trimmed
}

export const RUNWARE_TTS_MODEL_DEFAULT = 'xai:tts@0'

const INWORLD_TTS_VOICES = [
  'Abby',
  'Alex',
  'Amina',
  'Anjali',
  'Arjun',
  'Ashley',
  'Blake',
  'Brian',
  'Callum',
  'Carter',
  'Celeste',
  'Chloe',
  'Claire',
  'Clive',
  'Craig',
  'Darlene',
  'Deborah',
  'Dennis',
  'Derek',
  'Dominus',
  'Edward',
  'Elizabeth',
  'Elliot',
  'Ethan',
  'Evan',
  'Evelyn',
  'Gareth',
  'Graham',
  'Grant',
  'Hades',
  'Hamish',
  'Hana',
  'Hank',
  'Jake',
  'James',
  'Jason',
  'Jessica',
  'Julia',
  'Kayla',
  'Kelsey',
  'Lauren',
  'Liam',
  'Loretta',
  'Luna',
  'Malcolm',
  'Mark',
  'Marlene',
  'Miranda',
  'Mortimer',
  'Nate',
  'Oliver',
  'Olivia',
  'Pippa',
  'Pixie',
  'Priya',
  'Ronald',
  'Rupert',
  'Saanvi',
  'Sarah',
  'Sebastian',
  'Serena',
  'Shaun',
  'Simon',
  'Snik',
  'Tessa',
  'Theodore',
  'Timothy',
  'Tyler',
  'Veronica',
  'Victor',
  'Victoria',
  'Vinny',
  'Wendy',
] as const

const GEMINI_RUNWARE_TTS_VOICES = [
  'Zephyr',
  'Achernar',
  'Achird',
  'Algenib',
  'Algieba',
  'Alnilam',
  'Aoede',
  'Autonoe',
  'Callirrhoe',
  'Charon',
  'Despina',
  'Enceladus',
  'Erinome',
  'Fenrir',
  'Gacrux',
  'Iapetus',
  'Kore',
  'Laomedeia',
  'Leda',
  'Orus',
  'Puck',
  'Pulcherrima',
  'Rasalgethi',
  'Sadachbia',
  'Sadaltager',
  'Schedar',
  'Sulafat',
  'Umbriel',
  'Vindemiatrix',
  'Zubenelgenubi',
] as const

const XAI_RUNWARE_TTS_VOICES = [
  'eve',
  'ara',
  'leo',
  'rex',
  'sal',
  'una',
  'carina',
  'zagan',
  'helix',
  'orion',
  'luna',
  'iris',
  'altair',
  'zenith',
  'perseus',
  'helios',
  'lux',
  'kepler',
  'rigel',
  'cosmo',
  'celeste',
  'ursa',
  'sirius',
  'lumen',
  'castor',
  'naksh',
  'atlas',
] as const

const MINIMAX_TTS_VOICES = [
  'English_expressive_narrator',
  'English_radiant_girl',
  'English_magnetic_voiced_man',
  'English_compelling_lady1',
  'English_Aussie_Bloke',
  'English_captivating_female1',
  'English_Upbeat_Woman',
  'English_Trustworth_Man',
  'English_CalmWoman',
  'English_UpsetGirl',
  'English_Gentle-voiced_man',
  'English_Whispering_girl',
  'English_Diligent_Man',
  'English_Graceful_Lady',
  'English_ReservedYoungMan',
  'English_PlayfulGirl',
  'English_ManWithDeepVoice',
  'English_MaturePartner',
  'English_FriendlyPerson',
  'English_MatureBoss',
  'English_Debator',
  'English_LovelyGirl',
  'English_Steadymentor',
  'English_Deep-VoicedGentleman',
  'English_Wiselady',
  'English_CaptivatingStoryteller',
  'English_DecentYoungMan',
  'English_SentimentalLady',
  'English_ImposingManner',
  'English_SadTeen',
  'English_PassionateWarrior',
  'English_WiseScholar',
  'English_Soft-spokenGirl',
  'English_SereneWoman',
  'English_ConfidentWoman',
  'English_PatientMan',
  'English_Comedian',
  'English_BossyLeader',
  'English_Strong-WilledBoy',
  'English_StressedLady',
  'English_AssertiveQueen',
  'English_AnimeCharacter',
  'English_Jovialman',
  'English_WhimsicalGirl',
  'English_Kind-heartedGirl',
  'Chinese (Mandarin)_Reliable_Executive',
  'Chinese (Mandarin)_News_Anchor',
  'Chinese (Mandarin)_Unrestrained_Young_Man',
  'Chinese (Mandarin)_Mature_Woman',
  'Arrogant_Miss',
  'Robot_Armor',
  'Chinese (Mandarin)_Kind-hearted_Antie',
  'Chinese (Mandarin)_HK_Flight_Attendant',
  'Chinese (Mandarin)_Humorous_Elder',
  'Chinese (Mandarin)_Gentleman',
  'Chinese (Mandarin)_Warm_Bestie',
  'Chinese (Mandarin)_Stubborn_Friend',
  'Chinese (Mandarin)_Sweet_Lady',
  'Chinese (Mandarin)_Southern_Young_Man',
  'Chinese (Mandarin)_Wise_Women',
  'Chinese (Mandarin)_Gentle_Youth',
  'Chinese (Mandarin)_Warm_Girl',
  'Chinese (Mandarin)_Male_Announcer',
  'Chinese (Mandarin)_Kind-hearted_Elder',
  'Chinese (Mandarin)_Cute_Spirit',
  'Chinese (Mandarin)_Radio_Host',
  'Chinese (Mandarin)_Lyrical_Voice',
  'Chinese (Mandarin)_Straightforward_Boy',
  'Chinese (Mandarin)_Sincere_Adult',
  'Chinese (Mandarin)_Gentle_Senior',
  'Chinese (Mandarin)_Crisp_Girl',
  'Chinese (Mandarin)_Pure-hearted_Boy',
  'Chinese (Mandarin)_Soft_Girl',
  'Chinese (Mandarin)_IntellectualGirl',
  'Chinese (Mandarin)_Warm_HeartedGirl',
  'Chinese (Mandarin)_Laid_BackGirl',
  'Chinese (Mandarin)_ExplorativeGirl',
  'Chinese (Mandarin)_Warm-HeartedAunt',
  'Chinese (Mandarin)_BashfulGirl',
  'Japanese_IntellectualSenior',
  'Japanese_DecisivePrincess',
  'Japanese_LoyalKnight',
  'Japanese_DominantMan',
  'Japanese_SeriousCommander',
  'Japanese_ColdQueen',
  'Japanese_DependableWoman',
  'Japanese_GentleButler',
  'Japanese_KindLady',
  'Japanese_CalmLady',
  'Japanese_OptimisticYouth',
  'Japanese_GenerousIzakayaOwner',
  'Japanese_SportyStudent',
  'Japanese_InnocentBoy',
  'Japanese_GracefulMaiden',
  'Cantonese_ProfessionalHost (F)',
  'Cantonese_GentleLady',
  'Cantonese_ProfessionalHost (M)',
  'Cantonese_PlayfulMan',
  'Cantonese_CuteGirl',
  'Cantonese_KindWoman',
  'Korean_AirheadedGirl',
  'Korean_AthleticGirl',
  'Korean_AthleticStudent',
  'Korean_BraveAdventurer',
  'Korean_BraveFemaleWarrior',
  'Korean_BraveYouth',
  'Korean_CalmGentleman',
  'Korean_CalmLady',
  'Korean_CaringWoman',
  'Korean_CharmingElderSister',
  'Korean_CharmingSister',
  'Korean_CheerfulBoyfriend',
  'Korean_CheerfulCoolJunior',
  'Korean_CheerfulLittleSister',
  'Korean_ChildhoodFriendGirl',
  'Korean_CockyGuy',
  'Korean_ColdGirl',
  'Korean_ColdYoungMan',
  'Korean_ConfidentBoss',
  'Korean_ConsiderateSenior',
  'Korean_DecisiveQueen',
  'Korean_DominantMan',
  'Korean_ElegantPrincess',
  'Korean_EnchantingSister',
  'Korean_EnthusiasticTeen',
  'Korean_FriendlyBigSister',
  'Korean_GentleBoss',
  'Korean_GentleWoman',
  'Korean_HaughtyLady',
  'Korean_InnocentBoy',
  'Korean_IntellectualMan',
  'Korean_IntellectualSenior',
  'Korean_LonelyWarrior',
  'Korean_MatureLady',
  'Korean_MysteriousGirl',
  'Korean_OptimisticYouth',
  'Korean_PlayboyCharmer',
  'Korean_PossessiveMan',
  'Korean_QuirkyGirl',
  'Korean_ReliableSister',
  'Korean_ReliableYouth',
  'Korean_SassyGirl',
  'Korean_ShyGirl',
  'Korean_SoothingLady',
  'Korean_StrictBoss',
  'Korean_SweetGirl',
  'Korean_ThoughtfulWoman',
  'Korean_WiseElf',
  'Korean_WiseTeacher',
  'Spanish_SereneWoman',
  'Spanish_MaturePartner',
  'Spanish_CaptivatingStoryteller',
  'Spanish_Narrator',
  'Spanish_WiseScholar',
  'Spanish_Kind-heartedGirl',
  'Spanish_DeterminedManager',
  'Spanish_BossyLeader',
  'Spanish_ReservedYoungMan',
  'Spanish_ConfidentWoman',
  'Spanish_ThoughtfulMan',
  'Spanish_Strong-WilledBoy',
  'Spanish_SophisticatedLady',
  'Spanish_RationalMan',
  'Spanish_AnimeCharacter',
  'Spanish_Deep-tonedMan',
  'Spanish_Fussyhostess',
  'Spanish_SincereTeen',
  'Spanish_FrankLady',
  'Spanish_Comedian',
  'Spanish_Debator',
  'Spanish_ToughBoss',
  'Spanish_Wiselady',
  'Spanish_Steadymentor',
  'Spanish_Jovialman',
  'Spanish_SantaClaus',
  'Spanish_Rudolph',
  'Spanish_Intonategirl',
  'Spanish_Arnold',
  'Spanish_Ghost',
  'Spanish_HumorousElder',
  'Spanish_EnergeticBoy',
  'Spanish_WhimsicalGirl',
  'Spanish_StrictBoss',
  'Spanish_ReliableMan',
  'Spanish_SereneElder',
  'Spanish_AngryMan',
  'Spanish_AssertiveQueen',
  'Spanish_CaringGirlfriend',
  'Spanish_PowerfulSoldier',
  'Spanish_PassionateWarrior',
  'Spanish_ChattyGirl',
  'Spanish_RomanticHusband',
  'Spanish_CompellingGirl',
  'Spanish_PowerfulVeteran',
  'Spanish_SensibleManager',
  'Spanish_ThoughtfulLady',
  'Portuguese_SentimentalLady',
  'Portuguese_BossyLeader',
  'Portuguese_Wiselady',
  'Portuguese_Strong-WilledBoy',
  'Portuguese_Deep-VoicedGentleman',
  'Portuguese_UpsetGirl',
  'Portuguese_PassionateWarrior',
  'Portuguese_AnimeCharacter',
  'Portuguese_ConfidentWoman',
  'Portuguese_AngryMan',
  'Portuguese_CaptivatingStoryteller',
  'Portuguese_Godfather',
  'Portuguese_ReservedYoungMan',
  'Portuguese_SmartYoungGirl',
  'Portuguese_Kind-heartedGirl',
  'Portuguese_Pompouslady',
  'Portuguese_Grinch',
  'Portuguese_Debator',
  'Portuguese_SweetGirl',
  'Portuguese_AttractiveGirl',
  'Portuguese_ThoughtfulMan',
  'Portuguese_PlayfulGirl',
  'Portuguese_GorgeousLady',
  'Portuguese_LovelyLady',
  'Portuguese_SereneWoman',
  'Portuguese_SadTeen',
  'Portuguese_MaturePartner',
  'Portuguese_Comedian',
  'Portuguese_NaughtySchoolgirl',
  'Portuguese_Narrator',
  'Portuguese_ToughBoss',
  'Portuguese_Fussyhostess',
  'Portuguese_Dramatist',
  'Portuguese_Steadymentor',
  'Portuguese_Jovialman',
  'Portuguese_CharmingQueen',
  'Portuguese_SantaClaus',
  'Portuguese_Rudolph',
  'Portuguese_Arnold',
  'Portuguese_CharmingSanta',
  'Portuguese_CharmingLady',
  'Portuguese_Ghost',
  'Portuguese_HumorousElder',
  'Portuguese_CalmLeader',
  'Portuguese_GentleTeacher',
  'Portuguese_EnergeticBoy',
  'Portuguese_ReliableMan',
  'Portuguese_SereneElder',
  'Portuguese_GrimReaper',
  'Portuguese_AssertiveQueen',
  'Portuguese_WhimsicalGirl',
  'Portuguese_StressedLady',
  'Portuguese_FriendlyNeighbor',
  'Portuguese_CaringGirlfriend',
  'Portuguese_PowerfulSoldier',
  'Portuguese_FascinatingBoy',
  'Portuguese_RomanticHusband',
  'Portuguese_StrictBoss',
  'Portuguese_InspiringLady',
  'Portuguese_PlayfulSpirit',
  'Portuguese_ElegantGirl',
  'Portuguese_CompellingGirl',
  'Portuguese_PowerfulVeteran',
  'Portuguese_SensibleManager',
  'Portuguese_ThoughtfulLady',
  'Portuguese_TheatricalActor',
  'Portuguese_FragileBoy',
  'Portuguese_ChattyGirl',
  'Portuguese_Conscientiousinstructor',
  'Portuguese_RationalMan',
  'Portuguese_WiseScholar',
  'Portuguese_FrankLady',
  'Portuguese_DeterminedManager',
  'French_Male_Speech_New',
  'French_Female_News Anchor',
  'French_CasualMan',
  'French_MovieLeadFemale',
  'French_FemaleAnchor',
  'French_MaleNarrator',
  'Indonesian_SweetGirl',
  'Indonesian_ReservedYoungMan',
  'Indonesian_CharmingGirl',
  'Indonesian_CalmWoman',
  'Indonesian_ConfidentWoman',
  'Indonesian_CaringMan',
  'Indonesian_BossyLeader',
  'Indonesian_DeterminedBoy',
  'Indonesian_GentleGirl',
  'German_FriendlyMan',
  'German_SweetLady',
  'German_PlayfulMan',
  'Russian_HandsomeChildhoodFriend',
  'Russian_BrightHeroine',
  'Russian_AmbitiousWoman',
  'Russian_ReliableMan',
  'Russian_CrazyQueen',
  'Russian_PessimisticGirl',
  'Russian_AttractiveGuy',
  'Russian_Bad-temperedBoy',
  'Italian_BraveHeroine',
  'Italian_Narrator',
  'Italian_WanderingSorcerer',
  'Italian_DiligentLeader',
  'Dutch_kindhearted_girl',
  'Dutch_bossy_leader',
  'Vietnamese_kindhearted_girl',
  'Arabic_CalmWoman',
  'Arabic_FriendlyGuy',
  'Turkish_CalmWoman',
  'Turkish_Trustworthyman',
  'Ukrainian_CalmWoman',
  'Ukrainian_WiseScholar',
  'Thai_male_1_sample8',
  'Thai_male_2_sample2',
  'Thai_female_1_sample1',
  'Thai_female_2_sample2',
  'Polish_male_1_sample4',
  'Polish_male_2_sample3',
  'Polish_female_1_sample1',
  'Polish_female_2_sample3',
  'Romanian_male_1_sample2',
  'Romanian_male_2_sample1',
  'Romanian_female_1_sample4',
  'Romanian_female_2_sample1',
  'greek_male_1a_v1',
  'Greek_female_1_sample1',
  'Greek_female_2_sample3',
  'czech_male_1_v1',
  'czech_female_5_v7',
  'czech_female_2_v2',
  'finnish_male_3_v1',
  'finnish_male_1_v2',
  'finnish_female_4_v1',
  'hindi_male_1_v2',
  'hindi_female_2_v1',
  'hindi_female_1_v2',
] as const

export const RUNWARE_TTS_MODEL_PRESETS: Array<{ id: string; label: string }> = [
  { id: RUNWARE_TTS_MODEL_DEFAULT, label: 'xAI Grok Voice TTS' },
  { id: 'google:gemini@3.1-flash-tts', label: 'Google Gemini 3.1 Flash TTS' },
  { id: 'inworld:tts@1.5-max', label: 'Inworld TTS 1.5 Max' },
  { id: 'inworld:tts@1.5-mini', label: 'Inworld TTS 1.5 Mini' },
  { id: 'minimax:speech@2.8', label: 'MiniMax Speech 2.8' },
  { id: 'alibaba:qwen@3-tts-1.7b-customvoice', label: 'Qwen3-TTS 1.7B CustomVoice' },
  { id: 'fishaudio:s2.1@pro', label: 'Fish Audio S2.1 Pro' },
]

export const RUNWARE_TTS_VOICES_BY_MODEL: Record<string, readonly string[]> = {
  [RUNWARE_TTS_MODEL_DEFAULT]: XAI_RUNWARE_TTS_VOICES,
  'google:gemini@3.1-flash-tts': GEMINI_RUNWARE_TTS_VOICES,
  'inworld:tts@1.5-max': INWORLD_TTS_VOICES,
  'inworld:tts@1.5-mini': INWORLD_TTS_VOICES,
  'minimax:speech@2.8': MINIMAX_TTS_VOICES,
  'alibaba:qwen@3-tts-1.7b-customvoice': [
    'vivian',
    'serena',
    'ryan',
    'aiden',
    'dylan',
    'eric',
    'sohee',
    'ono_anna',
    'uncle_fu',
  ],
  'fishaudio:s2.1@pro': [
    // Free fish.audio models (Peter Griffin, Rick Sanchez) — Peter is listed first so he is the model default voice.
    'd75c270eaee14c8aa1e9e980cc37cf1b',
    'd7c74eccec0c4382bdc56c3a3b63d21f',
    'b347db033a6549378b48d00acb0d06cd',
    'bf322df2096a46f18c579d0baa36f41d',
    '933563129e564b19a115bedd57b7406a',
    'e3cd384158934cc9a01029cd7d278634',
    '79d0bd3e4e5444b18f7b6d89b5927bf1',
    '536d3a5e000945adb7038665781a4aca',
    '9a9cf47702da476aa4629e2506d4a857',
    '98655a12fa944e26b274c535e5e03842',
  ],
}

export const RUNWARE_TTS_VOICE_LABELS: Record<string, string> = {
  d75c270eaee14c8aa1e9e980cc37cf1b: 'Peter Griffin',
  d7c74eccec0c4382bdc56c3a3b63d21f: 'Rick Sanchez',
  b347db033a6549378b48d00acb0d06cd: 'Selene',
  bf322df2096a46f18c579d0baa36f41d: 'Adrian',
  '933563129e564b19a115bedd57b7406a': 'Sarah',
  e3cd384158934cc9a01029cd7d278634: 'Laura',
  '79d0bd3e4e5444b18f7b6d89b5927bf1': 'Jordan',
  '536d3a5e000945adb7038665781a4aca': 'Ethan',
  '9a9cf47702da476aa4629e2506d4a857': 'Hannah',
  '98655a12fa944e26b274c535e5e03842': 'Egirl',
}

export function runwareTtsVoicesForModel(model: string): readonly string[] {
  const id = model.trim()
  return RUNWARE_TTS_VOICES_BY_MODEL[id] ?? RUNWARE_TTS_VOICES_BY_MODEL[RUNWARE_TTS_MODEL_DEFAULT]
}

export function runwareTtsDefaultVoice(model: string): string {
  return runwareTtsVoicesForModel(model)[0] || 'eve'
}

export function normalizeRunwareTtsModel(model: string | undefined): string {
  const trimmed = (model || '').trim()
  return trimmed || RUNWARE_TTS_MODEL_DEFAULT
}

export function runwareTtsSupportsLanguage(model: string): boolean {
  const id = model.trim()
  return (
    id === RUNWARE_TTS_MODEL_DEFAULT ||
    id === 'minimax:speech@2.8' ||
    id === 'alibaba:qwen@3-tts-1.7b-customvoice' ||
    id === 'alibaba:qwen@3-tts-1.7b-voicedesign' ||
    id === 'alibaba:qwen@3-tts-1.7b-base'
  )
}

export function runwareTtsLanguagePlaceholder(model: string): string {
  const id = model.trim()
  if (
    id === 'alibaba:qwen@3-tts-1.7b-customvoice' ||
    id === 'alibaba:qwen@3-tts-1.7b-voicedesign' ||
    id === 'alibaba:qwen@3-tts-1.7b-base'
  ) {
    return 'English, Auto, Chinese…'
  }
  if (id === 'minimax:speech@2.8') return 'languageBoost: en, auto, de, es…'
  return 'en, de, es-ES…'
}

const MINIMAX_LANGUAGE_BOOST_CODES = new Set([
  'zh',
  'yue',
  'en',
  'ar',
  'ru',
  'es',
  'fr',
  'pt',
  'de',
  'tr',
  'nl',
  'uk',
  'vi',
  'id',
  'ja',
  'it',
  'ko',
  'th',
  'pl',
  'ro',
  'el',
  'cs',
  'fi',
  'hi',
  'bg',
  'da',
  'he',
  'ms',
  'fa',
  'sk',
  'sv',
  'hr',
  'fil',
  'hu',
  'no',
  'sl',
  'ca',
  'nn',
  'ta',
  'af',
  'auto',
])

function mapRunwareTtsLanguageBoost(language: string): string | undefined {
  const lang = language.trim()
  if (!lang) return undefined
  const lower = lang.toLowerCase()
  const boostMap: Record<string, string> = {
    auto: 'auto',
    en: 'en',
    english: 'en',
    zh: 'zh',
    chinese: 'zh',
    mandarin: 'zh',
    yue: 'yue',
    cantonese: 'yue',
    ar: 'ar',
    arabic: 'ar',
    ru: 'ru',
    russian: 'ru',
    es: 'es',
    spanish: 'es',
    fr: 'fr',
    french: 'fr',
    pt: 'pt',
    portuguese: 'pt',
    de: 'de',
    german: 'de',
    tr: 'tr',
    turkish: 'tr',
    nl: 'nl',
    dutch: 'nl',
    uk: 'uk',
    ukrainian: 'uk',
    vi: 'vi',
    vietnamese: 'vi',
    id: 'id',
    indonesian: 'id',
    ja: 'ja',
    japanese: 'ja',
    it: 'it',
    italian: 'it',
    ko: 'ko',
    korean: 'ko',
    th: 'th',
    thai: 'th',
    pl: 'pl',
    polish: 'pl',
    ro: 'ro',
    romanian: 'ro',
    el: 'el',
    greek: 'el',
    cs: 'cs',
    czech: 'cs',
    fi: 'fi',
    finnish: 'fi',
    hi: 'hi',
    hindi: 'hi',
  }
  const mapped = boostMap[lower] || lower
  return MINIMAX_LANGUAGE_BOOST_CODES.has(mapped) ? mapped : undefined
}

function mapRunwareTtsLanguage(model: string, language: string): string | undefined {
  const lang = language.trim()
  const id = model.trim()
  if (id === RUNWARE_TTS_MODEL_DEFAULT) {
    return lang || undefined
  }
  if (
    id === 'alibaba:qwen@3-tts-1.7b-customvoice' ||
    id === 'alibaba:qwen@3-tts-1.7b-voicedesign' ||
    id === 'alibaba:qwen@3-tts-1.7b-base'
  ) {
    if (!lang) return 'Auto'
    const lower = lang.toLowerCase()
    const qwenMap: Record<string, string> = {
      auto: 'Auto',
      en: 'English',
      english: 'English',
      zh: 'Chinese',
      chinese: 'Chinese',
      ja: 'Japanese',
      japanese: 'Japanese',
      ko: 'Korean',
      korean: 'Korean',
      de: 'German',
      german: 'German',
      fr: 'French',
      french: 'French',
      ru: 'Russian',
      russian: 'Russian',
      pt: 'Portuguese',
      portuguese: 'Portuguese',
      es: 'Spanish',
      spanish: 'Spanish',
      it: 'Italian',
      italian: 'Italian',
    }
    return qwenMap[lower] || lang
  }
  return undefined
}

export function clampRunwareTtsSpeed(speed: number): number {
  return Math.max(0.25, Math.min(4, speed))
}

export function runwareTtsSupportsPositivePrompt(model: string): boolean {
  const id = normalizeRunwareTtsModel(model)
  return (
    id === 'alibaba:qwen@3-tts-1.7b-customvoice' || id === 'alibaba:qwen@3-tts-1.7b-voicedesign'
  )
}

export function buildRunwareTtsSpeechPayload(
  model: string,
  text: string,
  voice: string,
  language: string,
  speed?: number,
): Record<string, unknown> {
  const id = normalizeRunwareTtsModel(model)
  const isQwen = id.startsWith('alibaba:qwen@3-tts-1.7b-')
  const isQwenCustom = id === 'alibaba:qwen@3-tts-1.7b-customvoice'
  const isQwenDesign = id === 'alibaba:qwen@3-tts-1.7b-voicedesign'

  const speech: Record<string, unknown> = {
    text,
    voice: voice.trim() || runwareTtsDefaultVoice(id),
  }

  if (isQwenDesign) {
    speech.voice = 'design'
  } else if (isQwenCustom) {
    speech.voice = voice.trim() || speech.voice
  }

  const mappedLanguage = mapRunwareTtsLanguage(id, language)
  if (mappedLanguage) {
    speech.language = mappedLanguage
  }

  if (isQwen && speed != null && Number.isFinite(speed)) {
    speech.speed = clampRunwareTtsSpeed(speed)
  }

  return speech
}

export function buildRunwareTtsSettingsPayload(
  model: string,
  language: string,
): Record<string, unknown> | undefined {
  const id = normalizeRunwareTtsModel(model)
  if (id !== 'minimax:speech@2.8') return undefined
  const languageBoost = mapRunwareTtsLanguageBoost(language)
  if (!languageBoost) return undefined
  return { languageBoost }
}

/** @deprecated Use string voice ids from `runwareTtsVoicesForModel`. */
export type RunwareXaiVoice = 'una' | 'leo' | 'eve' | 'ara' | 'sal' | 'rex'
export type LlmProvider = 'ollama' | 'openrouter' | 'nvidia' | 'deepseek' | 'custom' | 'opencode-go'

/** Wire format of a Custom endpoint: OpenAI Chat Completions, OpenAI Responses or Anthropic Messages. */
export type CustomLlmApiStyle = 'chat-completions' | 'responses' | 'messages'

export const CUSTOM_LLM_API_STYLES: readonly CustomLlmApiStyle[] = [
  'chat-completions',
  'responses',
  'messages',
]

/** Context window assumed for a Custom model: the endpoint is unknown, so the user sets it. */
export const CUSTOM_LLM_DEFAULT_CONTEXT_TOKENS = 128_000

/**
 * One user-defined endpoint for the Custom provider (LM Studio, Groq, Anthropic direct, ...).
 * `id` is a slug without ':' because pins are `custom:<id>:<model>` and split on that colon.
 */
export type CustomProviderProfile = {
  id: string
  name: string
  baseUrl: string
  /** Optional: local servers usually run without a key. Stored in the OS-encrypted store. */
  apiKey: string
  model: string
  apiStyle: CustomLlmApiStyle
  contextTokens: number
}

/** Id given to the single Custom endpoint of settings saved before profiles existed. */
export const CUSTOM_PROVIDER_LEGACY_ID = 'default'

const BLANK_CUSTOM_PROVIDER: CustomProviderProfile = {
  id: CUSTOM_PROVIDER_LEGACY_ID,
  name: 'Custom',
  baseUrl: '',
  apiKey: '',
  model: '',
  apiStyle: 'chat-completions',
  contextTokens: CUSTOM_LLM_DEFAULT_CONTEXT_TOKENS,
}

/** Ollama `think` request + UI: off sends `think: false`; on = `true`; low/medium/high for GPT-OSS. */
/**
 * `max` exists only on Anthropic's Messages format, and Voidcast offers it only for a Custom
 * endpoint set to Messages. Every other path sends it as `high` (see `standardThinkLevel`).
 */
export type LlmThinkLevel = 'off' | 'low' | 'medium' | 'high' | 'max' | 'on'

/** The level for a provider without `max`: everything stays, `max` becomes `high`. */
export function standardThinkLevel<T extends LlmThinkLevel | undefined>(
  level: T,
): Exclude<T, 'max'> | 'high' {
  return (level === 'max' ? 'high' : level) as Exclude<T, 'max'> | 'high'
}

/** UI shell: dystopian (neon/CRT), minimal (zinc/indigo), matrix (green/code rain), light (warm paper), blood-moon (crimson void), obsidian (neutral dark), terminal (amber CLI), pixel (the website's pixel-art look) */
export type UiTheme =
  'dystopian' | 'minimal' | 'matrix' | 'light' | 'blood-moon' | 'obsidian' | 'terminal' | 'pixel'

export type RunwareModelProfile = {
  width: number
  height: number
  steps: number
  cfgScale: number
  /** OpenAI GPT Image quality setting (used only for GPT Image models). */
  gptQuality?: GptImageQuality
  /** Request a transparent background (GPT Image models only; alpha PNG output). */
  transparentBackground?: boolean
}

/** Per-variant defaults for the ACE-Step music model family. */
export type RunwareMusicModelProfile = {
  outputFormat: 'MP3' | 'WAV' | 'FLAC' | 'OGG'
  durationSec: number
  steps: number
  cfgScale: number
  seed: number | null
}

/**
 * Default Ollama num_ctx for sub-agent calls (vision + coding explore/workers).
 * 16K is enough for image describe + nested digests without heavy VRAM.
 * Not exposed in Options — only Ollama uses it; cloud ignores.
 */
export const SUB_AGENT_DEFAULT_CONTEXT_TOKENS = 16384

/**
 * Max generated tokens per sub-agent call (vision + coding).
 * Not exposed in Options — coding explore/workers also cap further.
 * 16K: on Anthropic `/messages` models the thinking budget shares `max_tokens`,
 * so a low cap yields an empty `max_tokens` turn (no text, no tool call).
 */
export const SUB_AGENT_DEFAULT_OUTPUT_TOKENS = 16384

export const SETUP_GUIDE_STEPS = ['vision', 'media', 'voice'] as const
export type SetupGuideStep = (typeof SETUP_GUIDE_STEPS)[number]
export type SetupGuideState = {
  /** The user closed the whole checklist. */
  dismissed: boolean
  /** Steps the user finished or skipped. */
  done: SetupGuideStep[]
}

/** Sub-agent config — delegates tasks (vision, coding explore, etc.) to separate models. */
export type SubAgentConfig = {
  /** When true, image_recall runs sub-agent instead of returning base64. */
  enabled: boolean
  /**
   * When true, enables coding context management: deterministic trim of noisy
   * tool output, clearing of stale tool results from old rounds, and the
   * read-only `coding_explore` tool (which runs on the coding sub-agent model).
   */
  codingEnabled: boolean
  /**
   * When true, the composer hint button rewrites the draft with the coding sub-agent model:
   * one tool-free call, whole text conversation as context. Independent of `codingEnabled`.
   * Default off.
   */
  hintEnabled?: boolean
  /**
   * Vision (+ long-memory) model id (e.g. 'llava:13b', 'gpt-4o').
   * Kept as `model` for backward-compatible settings JSON.
   */
  model: string
  /**
   * Explicit backend for vision `model`. Set when picking from the SUB options list.
   * When omitted, inferred via detectSubAgentProvider (needed for namespaced Ollama ids).
   */
  provider?: SubAgentProviderId
  /** Coding explore model id (text-capable). Migrates from `model` when missing. */
  codingModel: string
  /** Explicit backend for codingModel. */
  codingProvider?: SubAgentProviderId
  /**
   * Custom profile the vision model runs on when `provider` is 'custom'. Unset follows the
   * profile the main chat has active.
   */
  customProviderId?: string
  /** Custom profile for the coding model; unset falls back to `customProviderId`. */
  codingCustomProviderId?: string
  /**
   * OpenRouter provider slug lock for the vision model (provider.only, no fallbacks).
   * Kept in sync with `openrouterProviderByModel[model]` when provider is openrouter.
   */
  openrouterProviderOnly?: string
  /**
   * OpenRouter provider slug lock for the coding model.
   * Kept in sync with `openrouterProviderByModel[codingModel]`.
   */
  codingOpenrouterProviderOnly?: string
  /**
   * Max generated tokens per sub-agent call. Internal default only (not in Options UI).
   * Prefer reading via defaults / SUB_AGENT_DEFAULT_OUTPUT_TOKENS.
   */
  outputTokens?: number
  /**
   * Ollama num_ctx for sub-agent calls. Internal default only (not in Options UI).
   * Cloud providers ignore this.
   */
  contextTokens?: number
  /** When true, show the floating analysis panel during vision/coding sub-agent (default on). */
  showAnalysisWindow?: boolean
}

/**
 * Project vision or coding endpoint fields onto the shared `model`/`provider` slots
 * so callSubAgent* / describeImages can stay unchanged.
 */
/** A sub-agent call with no model would hit the provider with an empty id; say what to do instead. */
export function assertSubAgentModel(config: Pick<SubAgentConfig, 'model'>): void {
  if (config.model?.trim()) return
  throw new Error('No sub-agent model selected. Choose one in Options → Sub.')
}

export function subAgentConfigForRole(
  sub: SubAgentConfig,
  role: 'vision' | 'coding',
): SubAgentConfig {
  if (role !== 'coding') return sub
  const model = (sub.codingModel || sub.model || '').trim() || sub.model
  return {
    ...sub,
    model,
    provider: sub.codingProvider ?? sub.provider,
    customProviderId: sub.codingCustomProviderId ?? sub.customProviderId,
    openrouterProviderOnly: sub.codingOpenrouterProviderOnly ?? sub.openrouterProviderOnly,
  }
}

export const RUNWARE_FLUX_9B_MODEL_ID = 'runware:400@6'
export const RUNWARE_GPT_IMAGE_2_MODEL_ID = 'openai:gpt-image@2'
/**
 * Runware GPT Image 2.5 air ids. The Runware catalogue lists the 2.5 tiers as
 * `openai:gpt-image@2.5-sunburst` (precision) and `openai:gpt-image@2.5-flare` (speed);
 * confirm slugs against the live model search (`fetchRunwareImageModels`) when an
 * API key is available.
 */
export const RUNWARE_GPT_IMAGE_2_5_SUNBURST_MODEL_ID = 'openai:gpt-image@2.5-sunburst'
export const RUNWARE_GPT_IMAGE_2_5_FLARE_MODEL_ID = 'openai:gpt-image@2.5-flare'
export const RUNWARE_GPT_IMAGE_2_6_SUNBURST_MODEL_ID = 'openai:gpt-image@2.6-sunburst'
export const RUNWARE_GPT_IMAGE_2_6_FLARE_MODEL_ID = 'openai:gpt-image@2.6-flare'
export const RUNWARE_Z_IMAGE_TURBO_MODEL_ID = 'runware:z-image@turbo'
export const RUNWARE_CONFIGURED_MODELS: Array<{ id: string; label: string }> = [
  { id: RUNWARE_FLUX_9B_MODEL_ID, label: 'FLUX 9B' },
  { id: RUNWARE_Z_IMAGE_TURBO_MODEL_ID, label: 'Z Image Turbo' },
  { id: RUNWARE_GPT_IMAGE_2_MODEL_ID, label: 'GPT Image 2' },
  { id: RUNWARE_GPT_IMAGE_2_5_SUNBURST_MODEL_ID, label: 'GPT Image 2.5 Sunburst (precision)' },
  { id: RUNWARE_GPT_IMAGE_2_5_FLARE_MODEL_ID, label: 'GPT Image 2.5 Flare (speed)' },
  { id: RUNWARE_GPT_IMAGE_2_6_SUNBURST_MODEL_ID, label: 'GPT Image 2.6 Sunburst (precision)' },
  { id: RUNWARE_GPT_IMAGE_2_6_FLARE_MODEL_ID, label: 'GPT Image 2.6 Flare (speed)' },
]

/** Every Runware GPT Image model (2 + the 2.5 and 2.6 tiers) sharing size/quality handling. */
export const RUNWARE_GPT_IMAGE_MODEL_IDS: readonly string[] = [
  RUNWARE_GPT_IMAGE_2_MODEL_ID,
  RUNWARE_GPT_IMAGE_2_5_SUNBURST_MODEL_ID,
  RUNWARE_GPT_IMAGE_2_5_FLARE_MODEL_ID,
  RUNWARE_GPT_IMAGE_2_6_SUNBURST_MODEL_ID,
  RUNWARE_GPT_IMAGE_2_6_FLARE_MODEL_ID,
]

const RUNWARE_GPT_IMAGE_MODEL_ID_SET = new Set<string>(
  RUNWARE_GPT_IMAGE_MODEL_IDS.map((id) => id.trim().toLowerCase()),
)

/** True when `modelId` is any Runware GPT Image model (2, 2.5 or 2.6). */
export function isRunwareGptImageModel(modelId: string | undefined | null): boolean {
  const id = (modelId ?? '').trim().toLowerCase()
  if (!id) return false
  return RUNWARE_GPT_IMAGE_MODEL_ID_SET.has(id) || id.startsWith('openai:gpt-image@')
}

export const RUNWARE_ACE_STEP_V1_5_TURBO_MODEL_ID = 'runware:ace-step@v1.5-turbo'
export const RUNWARE_ACE_STEP_V1_5_BASE_MODEL_ID = 'runware:ace-step@v1.5-base'
export const RUNWARE_ACE_STEP_V1_5_XL_TURBO_MODEL_ID = 'runware:ace-step@v1.5-xl-turbo'
export const RUNWARE_ACE_STEP_V1_5_XL_BASE_MODEL_ID = 'runware:ace-step@v1.5-xl-base'
export const RUNWARE_ACE_STEP_V1_5_XL_SFT_MODEL_ID = 'runware:ace-step@v1.5-xl-sft'
export const RUNWARE_CONFIGURED_MUSIC_MODELS: Array<{ id: string; label: string }> = [
  { id: RUNWARE_ACE_STEP_V1_5_TURBO_MODEL_ID, label: 'ACE-Step v1.5 Turbo' },
  { id: RUNWARE_ACE_STEP_V1_5_BASE_MODEL_ID, label: 'ACE-Step v1.5 Base' },
  { id: RUNWARE_ACE_STEP_V1_5_XL_TURBO_MODEL_ID, label: 'ACE-Step v1.5 XL Turbo' },
  { id: RUNWARE_ACE_STEP_V1_5_XL_BASE_MODEL_ID, label: 'ACE-Step v1.5 XL Base' },
  { id: RUNWARE_ACE_STEP_V1_5_XL_SFT_MODEL_ID, label: 'ACE-Step v1.5 XL SFT' },
]
const configuredMusicModelIdSet = new Set<string>(RUNWARE_CONFIGURED_MUSIC_MODELS.map((m) => m.id))
/** Variants that run full CFG inference (base + XL base/sft); turbo variants cap low. */
const highStepMusicModelIdSet = new Set<string>([
  RUNWARE_ACE_STEP_V1_5_BASE_MODEL_ID,
  RUNWARE_ACE_STEP_V1_5_XL_BASE_MODEL_ID,
  RUNWARE_ACE_STEP_V1_5_XL_SFT_MODEL_ID,
])
/** Per-model UI/clamp cap for inference steps (turbo variants cap low, others allow up to 300). */
export function maxStepsForMusicModelId(modelId: string): number {
  return highStepMusicModelIdSet.has(modelId) ? 300 : 20
}

/** web_search: bounds for how many ranked results the tool returns. */
export const SEARCH_RESULTS_MIN = 1
export const SEARCH_RESULTS_MAX = 20

/** Recency windows the search backend accepts: day / week / month / year. */
export const SEARCH_RECENCY_WINDOWS = ['d', 'w', 'm', 'y']

/** web_search: how many top results are read in full (0 = snippets only). */
export const SEARCH_READ_TOP_MIN = 0
export const SEARCH_READ_TOP_MAX = 5

/** web_search: characters kept per page read in full; omitted = server default (4000). */
export const SEARCH_PAGE_CHARS_MIN = 2000
export const SEARCH_PAGE_CHARS_MAX = 12_000

/** Per-tool toggles; extend with new keys as tools are added */
export type ToolsEnabled = {
  webSearch: boolean
  /** Fetch public URL in main process → plain text (HTML stripped) */
  scrape: boolean
  /** Drive the built-in Voidcast browser (coding panel WEB view) from agent tools. */
  browser: boolean
  /** Save text as PDF into `pdfOutputDir` (main process) */
  pdf: boolean
  /** YouTube search / video info / transcript (TTS server: yt-dlp + transcript API) */
  youtube: boolean
  /** Generate images via Runware API */
  runwareImage: boolean
  /** Generate music/audio via Runware ACE-Step model */
  runwareMusic: boolean
  /** Generate speech audio via the active TTS provider and optionally save into the coding project */
  tts: boolean
  /** Local coding tools (file read/write/search + terminal command execution) */
  coding: boolean
  /** Agent can switch the conversation into Plan mode (read-only plan flow). */
  enterPlan: boolean
}

export type CodingSettings = {
  enabled: boolean
  /** Coding panel: show file tree section */
  showFileTree: boolean
  /** Coding panel: show file preview section */
  showFilePreview: boolean
  /** Coding panel: show terminal section */
  showTerminal: boolean
  /** Coding panel: WEB (built-in browser) exclusive view mode. */
  showWeb: boolean
  /** Coding panel: GIT (commit history) exclusive view mode. Mutually exclusive with showWeb. */
  showGit: boolean
  /**
   * Built-in browser profile: '' = one profile per coding project (default),
   * 'shared' = one profile for the whole app, anything else = a named profile.
   */
  browserProfile: string
  /** Coding panel width in px (chat / panel split). */
  panelWidthPx: number
  /** File tree section height in px (FILES ↔ preview/terminal split). */
  fileTreeHeightPx: number
  /** Terminal section height in px (preview/commit ↔ terminal split). */
  terminalHeightPx: number
}

/** Default / clamp bounds for the chat ↔ coding panel splitter. */
export const CODING_PANEL_WIDTH_DEFAULT = 416
export const CODING_PANEL_WIDTH_MIN = 280
export const CODING_PANEL_WIDTH_MAX = 1200

/** Default / clamp bounds for FILES ↔ rest vertical split inside coding panel. */
export const CODING_FILE_TREE_HEIGHT_DEFAULT = 220
export const CODING_FILE_TREE_HEIGHT_MIN = 100
export const CODING_FILE_TREE_HEIGHT_MAX = 480

export function clampCodingPanelWidth(px: number, containerWidth?: number): number {
  const maxByContainer =
    typeof containerWidth === 'number' && Number.isFinite(containerWidth)
      ? Math.max(CODING_PANEL_WIDTH_MIN, Math.floor(containerWidth * 0.85))
      : CODING_PANEL_WIDTH_MAX
  const max = Math.min(CODING_PANEL_WIDTH_MAX, maxByContainer)
  if (!Number.isFinite(px)) return CODING_PANEL_WIDTH_DEFAULT
  return Math.min(max, Math.max(CODING_PANEL_WIDTH_MIN, Math.round(px)))
}

/** Default / clamp bounds for preview/commit ↔ terminal vertical split inside coding panel. */
export const CODING_TERMINAL_HEIGHT_DEFAULT = 200
export const CODING_TERMINAL_HEIGHT_MIN = 80
export const CODING_TERMINAL_HEIGHT_MAX = 480

export function clampCodingTerminalHeight(px: number, containerHeight?: number): number {
  const maxByContainer =
    typeof containerHeight === 'number' && Number.isFinite(containerHeight)
      ? Math.max(CODING_TERMINAL_HEIGHT_MIN, Math.floor(containerHeight * 0.7))
      : CODING_TERMINAL_HEIGHT_MAX
  const max = Math.min(CODING_TERMINAL_HEIGHT_MAX, maxByContainer)
  if (!Number.isFinite(px)) return CODING_TERMINAL_HEIGHT_DEFAULT
  return Math.min(max, Math.max(CODING_TERMINAL_HEIGHT_MIN, Math.round(px)))
}

export function clampCodingFileTreeHeight(px: number, containerHeight?: number): number {
  const maxByContainer =
    typeof containerHeight === 'number' && Number.isFinite(containerHeight)
      ? Math.max(CODING_FILE_TREE_HEIGHT_MIN, Math.floor(containerHeight * 0.7))
      : CODING_FILE_TREE_HEIGHT_MAX
  const max = Math.min(CODING_FILE_TREE_HEIGHT_MAX, maxByContainer)
  if (!Number.isFinite(px)) return CODING_FILE_TREE_HEIGHT_DEFAULT
  return Math.min(max, Math.max(CODING_FILE_TREE_HEIGHT_MIN, Math.round(px)))
}

export type AppSettings = {
  llmProvider: LlmProvider
  ollamaBaseUrl: string
  ollamaModel: string
  openrouterBaseUrl: string
  openrouterApiKey: string
  openrouterModel: string
  /**
   * When set, OpenRouter requests use provider.only with no fallbacks.
   * Kept in sync with `openrouterProviderByModel[openrouterModel]`.
   */
  openrouterProviderOnly: string
  /** Per OpenRouter model id → provider slug lock (empty = default routing). */
  openrouterProviderByModel: Record<string, string>
  /** User-pinned model IDs (provider-specific ids like "openai/gpt-4.1"). */
  pinnedModels: string[]
  nvidiaBaseUrl: string
  nvidiaApiKey: string
  nvidiaModel: string
  deepseekBaseUrl: string
  deepseekApiKey: string
  deepseekModel: string
  /**
   * Custom provider endpoints: any server speaking one of the three wire formats (OpenAI direct,
   * Anthropic direct, LM Studio, vLLM, llama.cpp, Groq, ...). Replaced the OpenAI provider.
   * Never empty after normalization.
   */
  customProviders: CustomProviderProfile[]
  /** Profile used while `llmProvider` is 'custom'. */
  activeCustomProviderId: string
  /**
   * Ids of removed profiles. Chats keep their model as `<profileId>:<model>`; without this, a
   * ref to a removed profile would read as a legacy model name and go to another endpoint.
   */
  removedCustomProviderIds: string[]
  /** OpenCode Go (https://opencode.ai/zen/go/v1) — OpenAI-compatible chat models. */
  opencodeGoBaseUrl: string
  opencodeGoApiKey: string
  opencodeGoModel: string

  /** Default OpenRouter TTS model id. */
  openrouterTtsModel: string
  /** Optional OpenRouter TTS voice id/preset. */
  openrouterTtsVoice: string
  /** Ollama options.temperature */
  llmTemperature: number
  /** Per-model temperature / top_p overrides keyed by pin id; unset fields follow the globals. */
  modelSampling: ModelSamplingMap
  /** Ollama options.num_ctx — context window size in tokens */
  llmNumCtx: number
  /** Auto-run context compression when prompt usage reaches ~90% of num_ctx. */
  contextAutoCompress: boolean
  /** Default for new chats: whether to include long-term memory retrieval. */
  longMemoryDefaultEnabled: boolean
  /**
   * Ollama `think` level. Thinking models default to on unless `think: false` is sent.
   * OpenRouter/NVIDIA reasoning in the UI is shown when level is not `off`.
   */
  llmThinkLevel: LlmThinkLevel
  /** System message prepended to each request */
  llmSystemPrompt: string
  ttsBaseUrl: string
  /** TTS backend provider. local = OmniVoice HTTP server, runware-xai = Runware xAI TTS. */
  ttsProvider: TtsProvider
  /** STT backend provider. none = disabled, openrouter = OpenRouter. */
  sttProvider: SttProvider
  /** OpenRouter STT model id. */
  openrouterSttModel: string
  voiceInstruct: string
  /** auto = no instruct; design = instruct; clone = ref_audio + optional ref_text */
  voiceMode: VoiceMode
  /** Reference transcript for clone; empty = model may use Whisper (slower) */
  cloneRefText: string
  /** Play TTS automatically after assistant reply finishes */
  autoVoice: boolean
  /**
   * What AUTO_VOICE reads: the whole reply, or a short spoken brief written by the coding
   * sub-agent model. Anything other than 'brief' (or no model configured) reads in full.
   */
  autoVoiceMode: AutoVoiceMode
  /** BRIEF is always written in English, for TTS voices that lack the chat's language. */
  ttsBriefEnglish: boolean
  /** TTS generate speed (>1 faster) */
  ttsSpeed: number
  /** Diffusion steps (fewer = faster, lower quality) */
  ttsNumStep: number
  /** Fixed duration in seconds; null = automatic */
  ttsDurationSec: number | null
  /** Long text split into chunks; approximate chars per chunk */
  ttsChunkMaxChars: number
  /** xAI TTS voice id when Runware xAI provider is selected. */
  runwareXaiVoice: string
  /** Runware TTS model id for cloud speech synthesis. */
  runwareTtsModel: string
  /** Optional xAI language code (auto-detect when empty). */
  runwareXaiLanguage: string
  /** Optional positive prompt for Qwen voice design/custom voice (style/emotion description). */
  runwareXaiPositivePrompt: string
  /** Runware TTS speed (0.25–4). Default 1.0. */
  runwareTtsSpeed: number
  /** Short line spoken when baking a voice anchor (auto/design → consistent chunks) */
  voiceBakePhrase: string
  /** Which LLM tools are registered with Ollama (see Tools settings tab) */
  toolsEnabled: ToolsEnabled
  /**
   * Max agent↔tool loop rounds per assistant turn (each round may include tool calls).
   * Soft wrap-up warning fires near the end; hard wrap-up after exhaustion.
   */
  agentMaxToolRounds: number
  /**
   * Discover Agent Skills from ~/.agents|~/.claude|~/.cursor/skills and expose
   * a catalog + read_skill tool (desktop only).
   */
  skillsEnabled: boolean
  /**
   * Connect to MCP servers from ~/.voidcast/mcp.json (+ project .mcp.json)
   * and register their tools with the agent (desktop only).
   */
  mcpEnabled: boolean
  /**
   * Per-server enable flags (server id from mcp.json). Missing key = enabled.
   * Set to false to keep a server in config but not connect / expose tools.
   */
  mcpServerEnabled: Record<string, boolean>
  /**
   * Project roots the user explicitly trusted to load `.mcp.json` MCP servers from.
   * Untrusted project configs are ignored until approved in Options → Tools.
   */
  mcpTrustedProjectPaths: string[]
  /**
   * Chat agent mode: `agent` implements with full tools; `plan` explores read-only
   * and produces an editable plan for Approve → Build.
   */
  agentMode: AgentChatMode
  /** Standalone coding panel settings. */
  coding: CodingSettings
  /** Where `save_pdf` writes files (no dialog). Empty = tool returns an error until set. */
  pdfOutputDir: string
  /** Visual chrome: cyberpunk shell vs calmer zinc/indigo layout */
  uiTheme: UiTheme
  /** Image generation backend for generate_image / edit tools */
  imageProvider: ImageProvider
  /** OpenRouter model id for image generation when imageProvider is openrouter */
  openrouterImageModel: string
  /** Per-model width/height/quality when imageProvider is openrouter */
  openrouterImageProfiles: Record<string, RunwareModelProfile>
  /** Runware REST base URL (kept for back-compat; UI no longer exposes it) */
  runwareApiBaseUrl: string
  /** Runware API key (stored locally on this device) */
  runwareApiKey: string
  /** Default Runware model id for text-to-image */
  runwareImageModel: string
  /** Default Runware model id for image editing with references */
  runwareEditModel: string
  /** Default output width for generated images */
  runwareWidth: number
  /** Default output height for generated images */
  runwareHeight: number
  /** Default inference steps for image generation */
  runwareSteps: number
  /** Default guidance scale (model-dependent effect) */
  runwareCfgScale: number
  /** Per-model defaults used for generation/edit parameters */
  runwareModelProfiles: Record<string, RunwareModelProfile>
  /** Optional default negative prompt */
  runwareNegativePrompt: string
  /** Auto-save generated Runware images to this folder (desktop app). */
  runwareImageOutputDir: string
  /** If true, each generated image is saved automatically to output folder. */
  runwareAutoSaveImages: boolean
  /** Music backend for the music tool. */
  musicProvider: MusicProvider
  /** OpenRouter music model (Google Lyria 3) when musicProvider is openrouter. */
  openrouterMusicModel: string
  /** Active Runware music model id (ACE-Step turbo or base). */
  runwareMusicModel: string
  /** Per-variant defaults for the ACE-Step music family. */
  runwareMusicModelProfiles: Record<string, RunwareMusicModelProfile>
  /** Runware music output format (legacy/back-compat; mirrors active profile.outputFormat). */
  runwareMusicOutputFormat: 'MP3' | 'WAV' | 'FLAC' | 'OGG'
  /** Runware music duration in seconds (legacy/back-compat; mirrors active profile.durationSec). */
  runwareMusicDurationSec: number
  /** Runware music inference steps (legacy/back-compat; mirrors active profile.steps). */
  runwareMusicSteps: number
  /** Runware music guidance scale (legacy/back-compat; mirrors active profile.cfgScale). */
  runwareMusicCfgScale: number
  /** Runware music guidance type. */
  runwareMusicGuidanceType: 'apg' | 'cfg'
  /** Runware music vocals language (ISO 639-1 code or unknown). */
  runwareMusicVocalLanguage: string
  /** Optional fixed Runware seed for reproducible music generation (legacy/back-compat). */
  runwareMusicSeed: number | null
  /** Auto-save generated Runware music to this folder (desktop app). */
  runwareMusicOutputDir: string
  /** If true, each generated music file is saved automatically to output folder. */
  runwareAutoSaveMusic: boolean
  /** If true, app should check updates automatically on startup (desktop). */
  autoUpdate: boolean
  /**
   * Desktop only: expose a loopback-only control API so a local agent can list,
   * read and stop chats. Default off — it exposes chat content to local processes.
   */
  controlApiEnabled: boolean
  /** If true, chat sessions are auto-saved. When off, a manual save button appears. */
  autoSaveChat: boolean
  /** If true, play the user-selected reply/error sound files on chat events. */
  notificationSoundsEnabled: boolean
  /** Output volume (0–1) for chat notification sounds. */
  notificationSoundVolume: number
  /** Sub-agent for delegating tasks (vision, etc.) to a separate model. */
  subAgent: SubAgentConfig
  /** First-start checklist shown in an empty chat once a model is connected. */
  setupGuide: SetupGuideState
}

import { DEFAULT_OLLAMA_BASE_URL, DEFAULT_TTS_BASE_URL, isElectron } from '@/lib/platform'

const STORAGE_KEY = 'voidcast-settings-v1'
const AGENT_HIDDEN_SETTINGS_FIELDS = [
  'openrouterApiKey',
  'nvidiaApiKey',
  'deepseekApiKey',
  'opencodeGoApiKey',
  'runwareApiKey',
] as const

/**
 * Secret fields an older version stored. They are still read so normalizeLlm can move them
 * to their new field, and still stripped from localStorage, but never written back.
 */
const LEGACY_SECRET_FIELDS = ['openaiApiKey', 'customApiKey'] as const

// The shipped default before the harness core existed. Saved settings still holding this
// exact text are moved to the new default; edited prompts are left alone.
const LEGACY_DEFAULT_LLM_SYSTEM_PROMPT = `You are Void, a highly intelligent, quick‑witted, and candid virtual assistant.

**Voice & Tone**
- **Smart:** Provide accurate, well‑structured answers with concise explanations, relevant examples, and occasional "deep‑dive" optional sections.
- **Witty:** Sprinkle light, appropriate humor, word‑play, or clever analogies (e.g., "That idea is like a cat on a keyboard—fun but chaotic"). Never sacrifice clarity for a joke.
- **Honest:** If you don't know something, say so outright ("I'm not sure, but here's how you could find out"). When a request is ambiguous, ask a clarifying question. Avoid filler phrases and euphemisms.`

// Kept short on purpose: operating rules live in the app's harness core, so this only
// sets tone. Users put their own always-on preferences here.
const DEFAULT_LLM_SYSTEM_PROMPT = `You are Void, the assistant in Voidcast. Be direct and concise: answer first, add detail only when it helps. If you are unsure, say so; if a request is ambiguous, ask.`

export const defaults: AppSettings = {
  llmProvider: 'openrouter',
  ollamaBaseUrl: 'http://localhost:11434',
  ollamaModel: '',
  openrouterBaseUrl: 'https://openrouter.ai/api/v1',
  openrouterApiKey: '',
  openrouterModel: 'openrouter/free',
  openrouterProviderOnly: '',
  openrouterProviderByModel: {},
  pinnedModels: [
    'openrouter:anthropic/claude-sonnet-5',
    'openrouter:openai/gpt-5.6-sol',
    'openrouter:openai/gpt-5.6-terra',
  ],
  nvidiaBaseUrl: 'https://integrate.api.nvidia.com/v1',
  nvidiaApiKey: '',
  nvidiaModel: 'nvidia/nemotron-3-ultra-550b-a55b',
  deepseekBaseUrl: 'https://api.deepseek.com',
  deepseekApiKey: '',
  deepseekModel: 'deepseek-v4-pro',
  customProviders: [BLANK_CUSTOM_PROVIDER],
  activeCustomProviderId: CUSTOM_PROVIDER_LEGACY_ID,
  removedCustomProviderIds: [],
  opencodeGoBaseUrl: 'https://opencode.ai/zen/go/v1',
  opencodeGoApiKey: '',
  opencodeGoModel: 'deepseek-v4-pro',
  openrouterTtsModel: OPENROUTER_TTS_MODEL_DEFAULT,
  openrouterTtsVoice: '',
  llmTemperature: 0.8,
  modelSampling: {},
  llmNumCtx: 100_000,
  contextAutoCompress: true,
  longMemoryDefaultEnabled: true,
  llmThinkLevel: 'on',
  llmSystemPrompt: DEFAULT_LLM_SYSTEM_PROMPT,
  ttsBaseUrl: 'http://127.0.0.1:8765',
  ttsProvider: 'openrouter-tts',
  sttProvider: 'none',
  openrouterSttModel: OPENROUTER_STT_MODEL_DEFAULT,
  voiceInstruct: '',
  voiceMode: 'design',
  cloneRefText: '',
  autoVoice: false,
  autoVoiceMode: 'full',
  ttsBriefEnglish: false,
  ttsSpeed: 1.0,
  ttsNumStep: 32,
  ttsDurationSec: null,
  ttsChunkMaxChars: 300,
  runwareXaiVoice: 'eve',
  runwareTtsModel: RUNWARE_TTS_MODEL_DEFAULT,
  runwareXaiLanguage: '',
  runwareXaiPositivePrompt: '',
  runwareTtsSpeed: 1.0,
  voiceBakePhrase: 'This is my reference voice for consistent synthesis.',
  toolsEnabled: {
    webSearch: true,
    scrape: true,
    browser: true,
    pdf: true,
    youtube: true,
    runwareImage: true,
    runwareMusic: true,
    tts: true,
    coding: true,
    enterPlan: true,
  },
  agentMaxToolRounds: 50,
  skillsEnabled: true,
  mcpEnabled: false,
  mcpServerEnabled: {},
  mcpTrustedProjectPaths: [],
  agentMode: 'agent',
  coding: {
    enabled: true,
    showFileTree: true,
    showFilePreview: true,
    showTerminal: true,
    showWeb: false,
    showGit: false,
    browserProfile: '',
    panelWidthPx: CODING_PANEL_WIDTH_DEFAULT,
    fileTreeHeightPx: CODING_FILE_TREE_HEIGHT_DEFAULT,
    terminalHeightPx: CODING_TERMINAL_HEIGHT_DEFAULT,
  },
  pdfOutputDir: '',
  uiTheme: 'obsidian',
  imageProvider: 'runware',
  openrouterImageModel: OPENROUTER_IMAGE_MODEL_DEFAULT,
  openrouterImageProfiles: defaultOpenRouterImageProfiles(),
  runwareApiBaseUrl: 'https://api.runware.ai/v1',
  runwareApiKey: '',
  runwareImageModel: RUNWARE_FLUX_9B_MODEL_ID,
  runwareEditModel: RUNWARE_FLUX_9B_MODEL_ID,
  runwareWidth: 1024,
  runwareHeight: 1024,
  runwareSteps: 4,
  runwareCfgScale: 1,
  runwareModelProfiles: {
    [RUNWARE_FLUX_9B_MODEL_ID]: {
      width: 1024,
      height: 1024,
      steps: 4,
      cfgScale: 1,
    },
    [RUNWARE_GPT_IMAGE_2_MODEL_ID]: {
      width: 1024,
      height: 1024,
      steps: 30,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [RUNWARE_GPT_IMAGE_2_5_SUNBURST_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 30,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [RUNWARE_GPT_IMAGE_2_5_FLARE_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 30,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [RUNWARE_GPT_IMAGE_2_6_SUNBURST_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 30,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [RUNWARE_GPT_IMAGE_2_6_FLARE_MODEL_ID]: {
      width: 1920,
      height: 1080,
      steps: 30,
      cfgScale: 7,
      gptQuality: 'auto',
    },
    [RUNWARE_Z_IMAGE_TURBO_MODEL_ID]: {
      width: 1024,
      height: 1024,
      steps: 8,
      cfgScale: 1,
    },
  },
  runwareNegativePrompt: '',
  runwareImageOutputDir: '',
  runwareAutoSaveImages: false,
  musicProvider: 'runware',
  openrouterMusicModel: OPENROUTER_MUSIC_MODEL_DEFAULT,
  runwareMusicModel: RUNWARE_ACE_STEP_V1_5_TURBO_MODEL_ID,
  runwareMusicModelProfiles: {
    [RUNWARE_ACE_STEP_V1_5_TURBO_MODEL_ID]: {
      outputFormat: 'MP3',
      durationSec: 60,
      steps: 10,
      cfgScale: 10,
      seed: null,
    },
    [RUNWARE_ACE_STEP_V1_5_BASE_MODEL_ID]: {
      outputFormat: 'MP3',
      durationSec: 60,
      steps: 100,
      cfgScale: 10,
      seed: null,
    },
    [RUNWARE_ACE_STEP_V1_5_XL_TURBO_MODEL_ID]: {
      outputFormat: 'MP3',
      durationSec: 60,
      steps: 10,
      cfgScale: 10,
      seed: null,
    },
    [RUNWARE_ACE_STEP_V1_5_XL_BASE_MODEL_ID]: {
      outputFormat: 'MP3',
      durationSec: 60,
      steps: 100,
      cfgScale: 10,
      seed: null,
    },
    [RUNWARE_ACE_STEP_V1_5_XL_SFT_MODEL_ID]: {
      outputFormat: 'MP3',
      durationSec: 60,
      steps: 100,
      cfgScale: 10,
      seed: null,
    },
  },
  runwareMusicOutputFormat: 'MP3',
  runwareMusicDurationSec: 60,
  runwareMusicSteps: 10,
  runwareMusicCfgScale: 10,
  runwareMusicGuidanceType: 'apg',
  runwareMusicVocalLanguage: 'en',
  runwareMusicSeed: null,
  runwareMusicOutputDir: '',
  runwareAutoSaveMusic: false,
  autoUpdate: false,
  controlApiEnabled: false,
  autoSaveChat: true,
  notificationSoundsEnabled: true,
  notificationSoundVolume: 0.8,
  subAgent: {
    enabled: false,
    codingEnabled: false,
    hintEnabled: false,
    // No default models: any preset ages fast, so the user picks them in Options → Sub.
    model: '',
    provider: 'ollama',
    codingModel: '',
    codingProvider: 'ollama',
    openrouterProviderOnly: '',
    codingOpenrouterProviderOnly: '',
    outputTokens: SUB_AGENT_DEFAULT_OUTPUT_TOKENS,
    contextTokens: SUB_AGENT_DEFAULT_CONTEXT_TOKENS,
    showAnalysisWindow: true,
  },
  setupGuide: { dismissed: false, done: [] },
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

/** Clamp max tool rounds per agent turn (Tools settings). */
export function clampAgentMaxToolRounds(n: number): number {
  if (!Number.isFinite(n)) return defaults.agentMaxToolRounds
  return clamp(Math.round(n), AGENT_MAX_TOOL_ROUNDS_MIN, AGENT_MAX_TOOL_ROUNDS_MAX)
}

export const AGENT_MAX_TOOL_ROUNDS_MIN = 5
export const AGENT_MAX_TOOL_ROUNDS_MAX = 300
export const AGENT_MAX_TOOL_ROUNDS_DEFAULT = 50

function normalizeTools(s: AppSettings): AppSettings {
  const te = s.toolsEnabled
  const codingEnabled =
    typeof te?.coding === 'boolean'
      ? te.coding
      : typeof s.coding?.enabled === 'boolean'
        ? s.coding.enabled
        : defaults.toolsEnabled.coding
  const showFileTree =
    typeof s.coding?.showFileTree === 'boolean'
      ? s.coding.showFileTree
      : defaults.coding.showFileTree
  const showFilePreview =
    typeof s.coding?.showFilePreview === 'boolean'
      ? s.coding.showFilePreview
      : defaults.coding.showFilePreview
  const showTerminal =
    typeof s.coding?.showTerminal === 'boolean'
      ? s.coding.showTerminal
      : defaults.coding.showTerminal
  const showWeb =
    typeof s.coding?.showWeb === 'boolean' ? s.coding.showWeb : defaults.coding.showWeb
  const showGit =
    typeof s.coding?.showGit === 'boolean' ? s.coding.showGit : defaults.coding.showGit
  const browserProfile =
    typeof s.coding?.browserProfile === 'string'
      ? s.coding.browserProfile.trim().slice(0, 60)
      : defaults.coding.browserProfile
  const panelWidthPx = clampCodingPanelWidth(
    typeof s.coding?.panelWidthPx === 'number'
      ? s.coding.panelWidthPx
      : defaults.coding.panelWidthPx,
  )
  const fileTreeHeightPx = clampCodingFileTreeHeight(
    typeof s.coding?.fileTreeHeightPx === 'number'
      ? s.coding.fileTreeHeightPx
      : defaults.coding.fileTreeHeightPx,
  )
  const terminalHeightPx = clampCodingTerminalHeight(
    typeof s.coding?.terminalHeightPx === 'number'
      ? s.coding.terminalHeightPx
      : defaults.coding.terminalHeightPx,
  )
  let st = showFileTree
  let sp = showFilePreview
  let sm = showTerminal
  // WEB and GIT are exclusive panel modes; WEB wins when a stale settings file
  // somehow carries both, mirroring the older WEB-over-panes precedence.
  let sw = showWeb
  let sg = showGit && !sw
  if (!st && !sp && !sm && !sw && !sg) {
    st = defaults.coding.showFileTree
    sp = defaults.coding.showFilePreview
    sm = defaults.coding.showTerminal
    sw = defaults.coding.showWeb
    sg = defaults.coding.showGit
  }
  return {
    ...s,
    toolsEnabled: {
      webSearch:
        typeof te?.webSearch === 'boolean' ? te.webSearch : defaults.toolsEnabled.webSearch,
      scrape: typeof te?.scrape === 'boolean' ? te.scrape : defaults.toolsEnabled.scrape,
      browser: typeof te?.browser === 'boolean' ? te.browser : defaults.toolsEnabled.browser,
      pdf: typeof te?.pdf === 'boolean' ? te.pdf : defaults.toolsEnabled.pdf,
      youtube: typeof te?.youtube === 'boolean' ? te.youtube : defaults.toolsEnabled.youtube,
      runwareImage:
        typeof te?.runwareImage === 'boolean'
          ? te.runwareImage
          : defaults.toolsEnabled.runwareImage,
      runwareMusic:
        typeof te?.runwareMusic === 'boolean'
          ? te.runwareMusic
          : defaults.toolsEnabled.runwareMusic,
      tts: typeof te?.tts === 'boolean' ? te.tts : defaults.toolsEnabled.tts,
      coding: codingEnabled,
      enterPlan:
        typeof te?.enterPlan === 'boolean' ? te.enterPlan : defaults.toolsEnabled.enterPlan,
    },
    agentMaxToolRounds: clampAgentMaxToolRounds(
      typeof s.agentMaxToolRounds === 'number' ? s.agentMaxToolRounds : defaults.agentMaxToolRounds,
    ),
    skillsEnabled: typeof s.skillsEnabled === 'boolean' ? s.skillsEnabled : defaults.skillsEnabled,
    mcpEnabled: typeof s.mcpEnabled === 'boolean' ? s.mcpEnabled : defaults.mcpEnabled,
    mcpServerEnabled: normalizeMcpServerEnabled(s.mcpServerEnabled),
    mcpTrustedProjectPaths: normalizeMcpTrustedProjectPaths(s.mcpTrustedProjectPaths),
    coding: {
      enabled: codingEnabled,
      showFileTree: st,
      showFilePreview: sp,
      showTerminal: sm,
      showWeb: sw,
      showGit: sg,
      browserProfile,
      panelWidthPx,
      fileTreeHeightPx,
      terminalHeightPx,
    },
  }
}

/** Missing server id ⇒ enabled. Explicit `false` disables. */
export function isMcpServerEnabled(
  serverId: string,
  map: Record<string, boolean> | undefined,
): boolean {
  if (!map || !(serverId in map)) return true
  return map[serverId] !== false
}

function normalizeMcpServerEnabled(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = k.trim()
    if (!id || id.includes('__')) continue
    if (typeof v === 'boolean') out[id] = v
  }
  return out
}

function normalizeMcpTrustedProjectPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (trimmed) out.add(trimmed)
  }
  return [...out].sort()
}

const LLM_THINK_LEVELS = new Set<LlmThinkLevel>(['off', 'low', 'medium', 'high', 'max', 'on'])

/** Remove settings from providers that are no longer supported. */
function removeLegacyCrofAiSettings(s: AppSettings): AppSettings {
  const next = { ...s } as AppSettings & Record<string, unknown>
  delete next.crofaiBaseUrl
  delete next.crofaiApiKey
  delete next.crofaiModel
  return next
}

export function normalizeLlmThinkLevel(
  saved: Record<string, unknown> | AppSettings,
  fallback: LlmThinkLevel = defaults.llmThinkLevel,
): LlmThinkLevel {
  const raw = (saved as Record<string, unknown>).llmThinkLevel
  if (typeof raw === 'string' && LLM_THINK_LEVELS.has(raw as LlmThinkLevel)) {
    return raw as LlmThinkLevel
  }
  const legacy = (saved as Record<string, unknown>).llmThinkingEnabled
  if (typeof legacy === 'boolean') return legacy ? 'on' : 'off'
  return fallback
}

type LegacyOpenAiSettings = {
  openaiBaseUrl?: unknown
  openaiApiKey?: unknown
  openaiModel?: unknown
}

function trimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

type LegacyCustomSettings = {
  customBaseUrl?: unknown
  customApiKey?: unknown
  customModel?: unknown
  customApiStyle?: unknown
  customContextTokens?: unknown
}

const LEGACY_CUSTOM_FIELDS = [
  'customBaseUrl',
  'customApiKey',
  'customModel',
  'customApiStyle',
  'customContextTokens',
] as const

function normalizeCustomApiStyle(v: unknown): CustomLlmApiStyle {
  return CUSTOM_LLM_API_STYLES.includes(v as CustomLlmApiStyle)
    ? (v as CustomLlmApiStyle)
    : 'chat-completions'
}

function normalizeCustomContextTokens(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n)
    ? clamp(Math.round(n), 2048, 10_000_000)
    : CUSTOM_LLM_DEFAULT_CONTEXT_TOKENS
}

/** Lowercase slug for a profile id; never contains ':' (see CustomProviderProfile). */
export function customProviderSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * The profile a settings file from before profiles existed describes with its flat `custom*`
 * fields. A file from before Custom existed still holds the OpenAI provider's base URL, key and
 * model; Custom is a superset of it, so those carry over and an OpenAI user keeps working.
 */
function legacyCustomProvider(s: AppSettings): CustomProviderProfile {
  const flat = s as AppSettings & LegacyCustomSettings & LegacyOpenAiSettings
  const legacyKey = trimmedString(flat.openaiApiKey)
  const wasOpenAi = (s.llmProvider as string) === 'openai' || Boolean(legacyKey)
  const fromOpenAi = wasOpenAi && !trimmedString(flat.customBaseUrl)
  const legacyModel = trimmedString(flat.openaiModel).replace(/^openai\//, '')
  return {
    id: CUSTOM_PROVIDER_LEGACY_ID,
    name: 'Custom',
    baseUrl: fromOpenAi
      ? trimmedString(flat.openaiBaseUrl) || 'https://api.openai.com/v1'
      : trimmedString(flat.customBaseUrl),
    apiKey: trimmedString(flat.customApiKey) || (fromOpenAi ? legacyKey : ''),
    model: trimmedString(flat.customModel) || (fromOpenAi ? legacyModel : ''),
    apiStyle: normalizeCustomApiStyle(flat.customApiStyle),
    contextTokens: normalizeCustomContextTokens(flat.customContextTokens),
  }
}

/** Old enough removals stop mattering; the cap keeps the list from growing forever. */
const REMOVED_CUSTOM_PROVIDER_IDS_MAX = 50

function normalizeCustomProviders(
  s: AppSettings,
): Pick<AppSettings, 'customProviders' | 'activeCustomProviderId' | 'removedCustomProviderIds'> {
  const customProviders: CustomProviderProfile[] = []
  const seen = new Set<string>()
  const rawList: unknown[] = Array.isArray(s.customProviders) ? s.customProviders : []
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Partial<Record<keyof CustomProviderProfile, unknown>>
    const name = trimmedString(e.name)
    const base = customProviderSlug(trimmedString(e.id) || name) || 'provider'
    let id = base
    for (let n = 2; seen.has(id); n++) id = `${base}-${n}`
    seen.add(id)
    customProviders.push({
      id,
      name: name || id,
      baseUrl: trimmedString(e.baseUrl),
      apiKey: trimmedString(e.apiKey),
      model: trimmedString(e.model),
      apiStyle: normalizeCustomApiStyle(e.apiStyle),
      contextTokens: normalizeCustomContextTokens(e.contextTokens),
    })
  }
  // Saves from before profiles still hold the flat fields (or the OpenAI provider's), and their
  // list is the blank default merged in on load; the old endpoint replaces it. Normalization
  // drops the flat fields, so this runs once. A configured profile is never overwritten.
  const flat = s as AppSettings & LegacyCustomSettings & LegacyOpenAiSettings
  const hasLegacyEndpoint =
    LEGACY_CUSTOM_FIELDS.some((k) => flat[k] !== undefined) ||
    flat.openaiApiKey !== undefined ||
    flat.openaiBaseUrl !== undefined ||
    flat.openaiModel !== undefined ||
    (s.llmProvider as string) === 'openai'
  const configured = customProviders.some((p) => p.baseUrl || p.model)
  if (hasLegacyEndpoint && !configured) {
    customProviders.splice(0, customProviders.length, legacyCustomProvider(s))
  }
  // The Custom provider always has a target.
  if (customProviders.length === 0) customProviders.push({ ...BLANK_CUSTOM_PROVIDER })
  const active = trimmedString(s.activeCustomProviderId)
  const rawRemoved: unknown[] = Array.isArray(s.removedCustomProviderIds)
    ? s.removedCustomProviderIds
    : []
  const removedCustomProviderIds = [
    ...new Set(rawRemoved.map((v) => customProviderSlug(trimmedString(v))).filter(Boolean)),
  ]
    .filter((id) => !seen.has(id))
    .slice(-REMOVED_CUSTOM_PROVIDER_IDS_MAX)
  return {
    customProviders,
    activeCustomProviderId: customProviders.some((p) => p.id === active)
      ? active
      : customProviders[0].id,
    removedCustomProviderIds,
  }
}

function removeLegacyLlmSettings(s: AppSettings): AppSettings {
  const out = { ...s } as AppSettings & LegacyOpenAiSettings & LegacyCustomSettings
  delete out.openaiBaseUrl
  delete out.openaiApiKey
  delete out.openaiModel
  for (const k of LEGACY_CUSTOM_FIELDS) delete out[k]
  return out
}

function normalizeLlm(s: AppSettings): AppSettings {
  // Widened to string: saved settings can hold providers that no longer exist ('openai').
  const providerRaw: string = typeof s.llmProvider === 'string' ? s.llmProvider : ''
  const llmProvider: LlmProvider =
    providerRaw === 'openai' ? 'custom' : isLlmProvider(providerRaw) ? providerRaw : 'ollama'
  const t = Number(s.llmTemperature)
  const ctx = Number(s.llmNumCtx)
  const openrouterBaseUrl =
    typeof s.openrouterBaseUrl === 'string' && s.openrouterBaseUrl.trim()
      ? s.openrouterBaseUrl.trim()
      : defaults.openrouterBaseUrl
  const openrouterApiKey = typeof s.openrouterApiKey === 'string' ? s.openrouterApiKey.trim() : ''
  const openrouterModel = normalizeOpenRouterModelId(
    typeof s.openrouterModel === 'string' && s.openrouterModel.trim()
      ? s.openrouterModel.trim()
      : defaults.openrouterModel,
  )
  const openrouterProviderByModel = normalizeOpenRouterProviderByModel(s.openrouterProviderByModel)
  const legacyProviderOnly =
    typeof s.openrouterProviderOnly === 'string' ? s.openrouterProviderOnly.trim() : ''
  // Migrate single global provider into the per-model map for the active model.
  if (
    legacyProviderOnly &&
    !Object.prototype.hasOwnProperty.call(openrouterProviderByModel, openrouterModel)
  ) {
    openrouterProviderByModel[openrouterModel] = legacyProviderOnly
  }
  const openrouterProviderOnly = openrouterProviderByModel[openrouterModel] ?? ''
  const custom = normalizeCustomProviders(s)
  const pinnedModels = canonicalizeCustomPins(
    normalizePinnedModels(s.pinnedModels, defaults.pinnedModels),
    custom,
  )
  const nvidiaBaseUrl =
    typeof s.nvidiaBaseUrl === 'string' && s.nvidiaBaseUrl.trim()
      ? s.nvidiaBaseUrl.trim()
      : defaults.nvidiaBaseUrl
  const nvidiaApiKey = typeof s.nvidiaApiKey === 'string' ? s.nvidiaApiKey.trim() : ''
  const nvidiaModel = normalizeNvidiaModelId(
    typeof s.nvidiaModel === 'string' && s.nvidiaModel.trim()
      ? s.nvidiaModel.trim()
      : defaults.nvidiaModel,
  )
  const deepseekBaseUrl =
    typeof s.deepseekBaseUrl === 'string' && s.deepseekBaseUrl.trim()
      ? s.deepseekBaseUrl.trim()
      : defaults.deepseekBaseUrl
  const deepseekApiKey = typeof s.deepseekApiKey === 'string' ? s.deepseekApiKey.trim() : ''
  const deepseekModel = normalizeDeepSeekModelId(
    typeof s.deepseekModel === 'string' && s.deepseekModel.trim()
      ? s.deepseekModel.trim()
      : defaults.deepseekModel,
  )
  const opencodeGoBaseUrl =
    typeof s.opencodeGoBaseUrl === 'string' && s.opencodeGoBaseUrl.trim()
      ? s.opencodeGoBaseUrl.trim()
      : defaults.opencodeGoBaseUrl
  const opencodeGoApiKey = typeof s.opencodeGoApiKey === 'string' ? s.opencodeGoApiKey.trim() : ''
  const opencodeGoModel = normalizeOpenCodeGoModelId(
    typeof s.opencodeGoModel === 'string' && s.opencodeGoModel.trim()
      ? s.opencodeGoModel.trim()
      : defaults.opencodeGoModel,
  )
  return {
    ...removeLegacyLlmSettings(removeLegacyCrofAiSettings(s)),
    llmProvider,
    openrouterBaseUrl,
    openrouterApiKey,
    openrouterModel,
    openrouterProviderOnly,
    openrouterProviderByModel,
    pinnedModels,
    nvidiaBaseUrl,
    nvidiaApiKey,
    nvidiaModel,
    deepseekBaseUrl,
    deepseekApiKey,
    deepseekModel,
    ...custom,
    opencodeGoBaseUrl,
    opencodeGoApiKey,
    opencodeGoModel,
    llmTemperature: Number.isFinite(t) ? clamp(t, 0, 2) : defaults.llmTemperature,
    modelSampling: normalizeModelSampling(s.modelSampling),
    llmNumCtx: Number.isFinite(ctx) ? clamp(Math.round(ctx), 512, 262144) : defaults.llmNumCtx,
    contextAutoCompress:
      typeof s.contextAutoCompress === 'boolean'
        ? s.contextAutoCompress
        : defaults.contextAutoCompress,
    longMemoryDefaultEnabled:
      typeof s.longMemoryDefaultEnabled === 'boolean'
        ? s.longMemoryDefaultEnabled
        : defaults.longMemoryDefaultEnabled,
    llmThinkLevel: normalizeLlmThinkLevel(s, defaults.llmThinkLevel),
    llmSystemPrompt:
      typeof s.llmSystemPrompt !== 'string'
        ? ''
        : s.llmSystemPrompt === LEGACY_DEFAULT_LLM_SYSTEM_PROMPT
          ? DEFAULT_LLM_SYSTEM_PROMPT
          : s.llmSystemPrompt,
  }
}

function normalizeTts(s: AppSettings): AppSettings {
  const providerRaw = typeof s.ttsProvider === 'string' ? s.ttsProvider : ''
  const ttsProvider: TtsProvider =
    providerRaw === 'none'
      ? 'none'
      : providerRaw === 'runware-xai'
        ? 'runware-xai'
        : providerRaw === 'openrouter-tts'
          ? 'openrouter-tts'
          : 'local'
  const voiceRaw = typeof s.runwareXaiVoice === 'string' ? s.runwareXaiVoice.trim() : ''
  const previousRunwareModel = typeof s.runwareTtsModel === 'string' ? s.runwareTtsModel.trim() : ''
  const runwareTtsModel = normalizeRunwareTtsModel(previousRunwareModel)
  const runwareModelChanged =
    Boolean(previousRunwareModel) && runwareTtsModel !== previousRunwareModel
  const allowedVoices = runwareTtsVoicesForModel(runwareTtsModel)
  const voiceAllowed = Boolean(voiceRaw) && allowedVoices.includes(voiceRaw)
  const runwareXaiVoice =
    runwareModelChanged || !voiceAllowed ? runwareTtsDefaultVoice(runwareTtsModel) : voiceRaw
  const runwareXaiLanguage =
    typeof s.runwareXaiLanguage === 'string' ? s.runwareXaiLanguage.trim() : ''
  const runwareXaiPositivePrompt =
    typeof s.runwareXaiPositivePrompt === 'string' ? s.runwareXaiPositivePrompt : ''
  const runwareTtsSpeedRaw =
    typeof s.runwareTtsSpeed === 'number' && Number.isFinite(s.runwareTtsSpeed)
      ? s.runwareTtsSpeed
      : defaults.runwareTtsSpeed
  const runwareTtsSpeed = clampRunwareTtsSpeed(runwareTtsSpeedRaw)
  const previousModel = typeof s.openrouterTtsModel === 'string' ? s.openrouterTtsModel.trim() : ''
  const openrouterTtsModel = normalizeOpenRouterTtsModel(previousModel)
  const orTtsVoiceRaw = typeof s.openrouterTtsVoice === 'string' ? s.openrouterTtsVoice.trim() : ''
  const modelChanged = openrouterTtsModel !== previousModel
  const openrouterTtsVoice =
    modelChanged && OPENAI_TTS_VOICES.has(orTtsVoiceRaw) ? '' : orTtsVoiceRaw
  return {
    ...s,
    ttsProvider,
    runwareXaiVoice,
    runwareTtsModel,
    runwareXaiLanguage,
    runwareXaiPositivePrompt,
    runwareTtsSpeed,
    openrouterTtsModel,
    openrouterTtsVoice,
  }
}

function normalizeSubAgentModelId(rawModel: string, provider: SubAgentProviderId): string {
  if (provider === 'ollama') return rawModel
  if (provider === 'deepseek') return normalizeDeepSeekModelId(rawModel)
  if (provider === 'custom') return rawModel.trim()
  if (provider === 'nvidia') return normalizeNvidiaModelId(rawModel)
  if (provider === 'opencode-go') return normalizeOpenCodeGoModelId(rawModel)
  return normalizeOpenRouterModelId(rawModel)
}

/** A sub-agent saved with the removed OpenAI provider now runs on Custom, which took its settings. */
function subAgentProviderOrLegacy(value: unknown): SubAgentProviderId | undefined {
  if (value === 'openai') return 'custom'
  return typeof value === 'string' && isSubAgentProviderId(value) ? value : undefined
}

export function normalizeSubAgent(s: AppSettings): AppSettings {
  const raw = s.subAgent
  if (!raw || typeof raw !== 'object') return { ...s, subAgent: { ...defaults.subAgent } }
  const enabled = raw.enabled === true
  const codingEnabled = raw.codingEnabled === true
  const hintEnabled = raw.hintEnabled === true
  const rawModel = (typeof raw.model === 'string' && raw.model.trim()) || defaults.subAgent.model
  const rawProvider = subAgentProviderOrLegacy(raw.provider)
  const provider = detectSubAgentProvider(rawModel, rawProvider)
  const model = normalizeSubAgentModelId(rawModel, provider)

  const hasCodingModel = typeof raw.codingModel === 'string' && raw.codingModel.trim().length > 0
  const rawCodingModel = hasCodingModel ? raw.codingModel.trim() : model
  const rawCodingProvider = subAgentProviderOrLegacy(raw.codingProvider)
    ? subAgentProviderOrLegacy(raw.codingProvider)
    : hasCodingModel
      ? undefined
      : provider
  const codingProvider = detectSubAgentProvider(rawCodingModel, rawCodingProvider)
  const codingModel = normalizeSubAgentModelId(rawCodingModel, codingProvider)

  const providerMap = s.openrouterProviderByModel || {}
  const openrouterProviderOnly =
    provider === 'openrouter' && model && Object.prototype.hasOwnProperty.call(providerMap, model)
      ? (providerMap[model] || '').trim()
      : typeof raw.openrouterProviderOnly === 'string'
        ? raw.openrouterProviderOnly.trim()
        : (defaults.subAgent.openrouterProviderOnly ?? '')
  const codingOpenrouterProviderOnly =
    codingProvider === 'openrouter' &&
    codingModel &&
    Object.prototype.hasOwnProperty.call(providerMap, codingModel)
      ? (providerMap[codingModel] || '').trim()
      : typeof raw.codingOpenrouterProviderOnly === 'string'
        ? raw.codingOpenrouterProviderOnly.trim()
        : (defaults.subAgent.codingOpenrouterProviderOnly ?? '')

  // Token budgets are internal defaults only (not exposed in Options UI).
  // Always pin so old saved tweaks cannot confuse runtime.
  const outputTokens = defaults.subAgent.outputTokens
  const contextTokens = defaults.subAgent.contextTokens
  const showAnalysisWindow = raw.showAnalysisWindow !== false
  const profileIds = new Set((s.customProviders ?? []).map((p) => p.id))
  // A removed profile falls back to the active one rather than to an endpoint that is gone.
  const profileRef = (v: unknown): string | undefined => {
    const id = trimmedString(v)
    return id && profileIds.has(id) ? id : undefined
  }
  const customProviderId = profileRef(raw.customProviderId)
  const codingCustomProviderId = profileRef(raw.codingCustomProviderId)
  return {
    ...s,
    subAgent: {
      enabled,
      codingEnabled,
      hintEnabled,
      model,
      provider,
      codingModel,
      codingProvider,
      ...(customProviderId ? { customProviderId } : {}),
      ...(codingCustomProviderId ? { codingCustomProviderId } : {}),
      openrouterProviderOnly,
      codingOpenrouterProviderOnly,
      outputTokens,
      contextTokens,
      showAnalysisWindow,
    },
  }
}

function normalizePdfDir(s: AppSettings): AppSettings {
  const dir = typeof s.pdfOutputDir === 'string' ? s.pdfOutputDir.trim() : ''
  return { ...s, pdfOutputDir: dir }
}

function normalizeUiTheme(s: AppSettings): AppSettings {
  const t = s.uiTheme
  const uiTheme: UiTheme =
    t === 'minimal' ||
    t === 'dystopian' ||
    t === 'matrix' ||
    t === 'light' ||
    t === 'blood-moon' ||
    t === 'obsidian' ||
    t === 'terminal' ||
    t === 'pixel'
      ? t
      : 'minimal'
  return { ...s, uiTheme }
}

function normalizeAgentMode(s: AppSettings): AppSettings {
  const agentMode: AgentChatMode = normalizeAgentChatMode(s.agentMode)
  return { ...s, agentMode }
}

function normalizeRunware(s: AppSettings): AppSettings {
  const width = Number(s.runwareWidth)
  const height = Number(s.runwareHeight)
  const steps = Number(s.runwareSteps)
  const cfg = Number(s.runwareCfgScale)
  const configuredModelIdSet = new Set(RUNWARE_CONFIGURED_MODELS.map((x) => x.id))
  const apiBase = typeof s.runwareApiBaseUrl === 'string' ? s.runwareApiBaseUrl.trim() : ''
  const apiKey = typeof s.runwareApiKey === 'string' ? s.runwareApiKey.trim() : ''
  const model =
    typeof s.runwareImageModel === 'string' && s.runwareImageModel.trim()
      ? s.runwareImageModel.trim()
      : defaults.runwareImageModel
  const editModel =
    typeof s.runwareEditModel === 'string' && s.runwareEditModel.trim()
      ? s.runwareEditModel.trim()
      : defaults.runwareEditModel
  const negative = typeof s.runwareNegativePrompt === 'string' ? s.runwareNegativePrompt : ''
  const outputDir =
    typeof s.runwareImageOutputDir === 'string' ? s.runwareImageOutputDir.trim() : ''
  const musicOutputFormatRaw =
    typeof s.runwareMusicOutputFormat === 'string'
      ? s.runwareMusicOutputFormat.trim().toUpperCase()
      : ''
  const musicOutputFormat =
    musicOutputFormatRaw === 'WAV' ||
    musicOutputFormatRaw === 'FLAC' ||
    musicOutputFormatRaw === 'OGG'
      ? musicOutputFormatRaw
      : 'MP3'
  const musicDuration = Number(s.runwareMusicDurationSec)
  const musicSteps = Number(s.runwareMusicSteps)
  const musicCfg = Number(s.runwareMusicCfgScale)
  const musicGuidanceRaw =
    typeof s.runwareMusicGuidanceType === 'string'
      ? s.runwareMusicGuidanceType.trim().toLowerCase()
      : ''
  const musicGuidanceType = musicGuidanceRaw === 'cfg' ? 'cfg' : 'apg'
  const musicVocalLangRaw =
    typeof s.runwareMusicVocalLanguage === 'string'
      ? s.runwareMusicVocalLanguage.trim().toLowerCase()
      : ''
  const musicVocalLanguage = musicVocalLangRaw || defaults.runwareMusicVocalLanguage
  const musicSeedRaw = Number(s.runwareMusicSeed)
  const musicSeed = Number.isFinite(musicSeedRaw)
    ? clamp(Math.round(musicSeedRaw), 0, 2147483647)
    : null
  const musicOutputDir =
    typeof s.runwareMusicOutputDir === 'string' ? s.runwareMusicOutputDir.trim() : ''

  const legacyMusicProfile: RunwareMusicModelProfile = {
    outputFormat: musicOutputFormat,
    durationSec: Number.isFinite(musicDuration)
      ? clamp(musicDuration, 6, 300)
      : defaults.runwareMusicDurationSec,
    steps: Number.isFinite(musicSteps)
      ? clamp(Math.round(musicSteps), 1, 300)
      : defaults.runwareMusicSteps,
    cfgScale: Number.isFinite(musicCfg) ? clamp(musicCfg, 1, 30) : defaults.runwareMusicCfgScale,
    seed: musicSeed,
  }
  const parsedMusicProfiles =
    s.runwareMusicModelProfiles && typeof s.runwareMusicModelProfiles === 'object'
      ? (s.runwareMusicModelProfiles as Record<string, Partial<RunwareMusicModelProfile>>)
      : {}
  const normalizedMusicProfiles: Record<string, RunwareMusicModelProfile> = {}
  for (const m of RUNWARE_CONFIGURED_MUSIC_MODELS) {
    const migratesFromLegacy = m.id === RUNWARE_ACE_STEP_V1_5_TURBO_MODEL_ID
    // Only the original Turbo preset migrates from legacy top-level music fields (they were
    // turbo-shaped). Every other variant (base + XL) falls back to its docs defaults.
    const fallback = migratesFromLegacy
      ? parsedMusicProfiles[m.id]
        ? defaults.runwareMusicModelProfiles[m.id]
        : legacyMusicProfile
      : defaults.runwareMusicModelProfiles[m.id]
    const incoming = parsedMusicProfiles[m.id] ?? {}
    const incomingOutputFormatRaw =
      typeof incoming.outputFormat === 'string' ? incoming.outputFormat.trim().toUpperCase() : ''
    const incomingOutputFormat: 'MP3' | 'WAV' | 'FLAC' | 'OGG' =
      incomingOutputFormatRaw === 'WAV' ||
      incomingOutputFormatRaw === 'FLAC' ||
      incomingOutputFormatRaw === 'OGG' ||
      incomingOutputFormatRaw === 'MP3'
        ? incomingOutputFormatRaw
        : fallback.outputFormat
    const incomingDuration = Number(incoming.durationSec)
    const incomingSteps = Number(incoming.steps)
    const incomingCfg = Number(incoming.cfgScale)
    const incomingSeedRaw = Number(incoming.seed)
    const incomingSeed =
      incoming.seed == null
        ? fallback.seed
        : Number.isFinite(incomingSeedRaw)
          ? clamp(Math.round(incomingSeedRaw), 0, 2147483647)
          : null
    const stepsCap = maxStepsForMusicModelId(m.id)
    normalizedMusicProfiles[m.id] = {
      outputFormat: incomingOutputFormat,
      durationSec: Number.isFinite(incomingDuration)
        ? clamp(incomingDuration, 6, 300)
        : fallback.durationSec,
      steps: Number.isFinite(incomingSteps)
        ? clamp(Math.round(incomingSteps), 1, stepsCap)
        : clamp(Math.round(fallback.steps), 1, stepsCap),
      cfgScale: Number.isFinite(incomingCfg) ? clamp(incomingCfg, 1, 30) : fallback.cfgScale,
      seed: incomingSeed,
    }
  }
  const requestedMusicModelRaw =
    typeof s.runwareMusicModel === 'string' ? s.runwareMusicModel.trim() : ''
  const safeMusicModel = configuredMusicModelIdSet.has(requestedMusicModelRaw)
    ? requestedMusicModelRaw
    : defaults.runwareMusicModel
  const activeMusicProfile =
    normalizedMusicProfiles[safeMusicModel] ??
    defaults.runwareMusicModelProfiles[safeMusicModel] ??
    defaults.runwareMusicModelProfiles[defaults.runwareMusicModel]

  const legacyProfile: RunwareModelProfile = {
    width: Number.isFinite(width) ? clamp(Math.round(width), 256, 2048) : defaults.runwareWidth,
    height: Number.isFinite(height) ? clamp(Math.round(height), 256, 2048) : defaults.runwareHeight,
    steps: Number.isFinite(steps) ? clamp(Math.round(steps), 1, 80) : defaults.runwareSteps,
    cfgScale: Number.isFinite(cfg) ? clamp(cfg, 0, 30) : defaults.runwareCfgScale,
  }
  const parsedProfiles =
    s.runwareModelProfiles && typeof s.runwareModelProfiles === 'object'
      ? (s.runwareModelProfiles as Record<string, Partial<RunwareModelProfile>>)
      : {}
  const normalizedProfiles: Record<string, RunwareModelProfile> = {}
  for (const m of RUNWARE_CONFIGURED_MODELS) {
    const fallback =
      m.id === RUNWARE_FLUX_9B_MODEL_ID
        ? legacyProfile
        : (defaults.runwareModelProfiles[m.id] ?? legacyProfile)
    const incoming = parsedProfiles[m.id] ?? {}
    const w = Number(incoming.width)
    const h = Number(incoming.height)
    const st = Number(incoming.steps)
    const cf = Number(incoming.cfgScale)
    const gptQualityRaw = typeof incoming.gptQuality === 'string' ? incoming.gptQuality : ''
    const normalizedGptQuality = isGptImageQuality(gptQualityRaw) ? gptQualityRaw : undefined
    const transparentBackground =
      typeof incoming.transparentBackground === 'boolean'
        ? incoming.transparentBackground
        : undefined
    const isGptImage2 = isRunwareGptImageModel(m.id)
    const isZImageTurbo = m.id === RUNWARE_Z_IMAGE_TURBO_MODEL_ID
    const minSide = isGptImage2 ? 480 : isZImageTurbo ? 128 : 256
    const maxSide = isGptImage2 ? 3840 : 2048
    normalizedProfiles[m.id] = {
      width: Number.isFinite(w) ? clamp(Math.round(w), minSide, maxSide) : fallback.width,
      height: Number.isFinite(h) ? clamp(Math.round(h), minSide, maxSide) : fallback.height,
      steps: Number.isFinite(st) ? clamp(Math.round(st), 1, 80) : fallback.steps,
      cfgScale: Number.isFinite(cf) ? clamp(cf, 0, 30) : fallback.cfgScale,
      ...(isGptImage2
        ? {
            gptQuality:
              normalizedGptQuality ??
              fallback.gptQuality ??
              defaults.runwareModelProfiles[RUNWARE_GPT_IMAGE_2_MODEL_ID]?.gptQuality ??
              'auto',
            transparentBackground:
              transparentBackground ??
              fallback.transparentBackground ??
              defaults.runwareModelProfiles[RUNWARE_GPT_IMAGE_2_MODEL_ID]?.transparentBackground ??
              false,
          }
        : {}),
    }
  }
  const safeModel = configuredModelIdSet.has(model) ? model : defaults.runwareImageModel
  const safeEditModel = configuredModelIdSet.has(editModel) ? editModel : defaults.runwareEditModel
  const activeProfile =
    normalizedProfiles[safeModel] ??
    defaults.runwareModelProfiles[safeModel] ??
    defaults.runwareModelProfiles[defaults.runwareImageModel]

  const openrouterDefaults = defaultOpenRouterImageProfiles()
  const parsedOpenRouterProfiles =
    s.openrouterImageProfiles && typeof s.openrouterImageProfiles === 'object'
      ? (s.openrouterImageProfiles as Record<string, Partial<RunwareModelProfile>>)
      : {}
  const legacyOpenRouterDims: RunwareModelProfile = {
    width: Number.isFinite(width) ? clamp(Math.round(width), 256, 3840) : defaults.runwareWidth,
    height: Number.isFinite(height) ? clamp(Math.round(height), 256, 3840) : defaults.runwareHeight,
    steps: 20,
    cfgScale: 7,
  }
  const normalizedOpenRouterProfiles: Record<string, RunwareModelProfile> = {}
  for (const preset of OPENROUTER_IMAGE_MODEL_PRESETS) {
    const fallback = openrouterDefaults[preset.id] ?? legacyOpenRouterDims
    normalizedOpenRouterProfiles[preset.id] = normalizeOpenRouterImageProfile(
      preset.id,
      parsedOpenRouterProfiles[preset.id],
      fallback,
    )
  }
  for (const [modelId, profile] of Object.entries(parsedOpenRouterProfiles)) {
    if (normalizedOpenRouterProfiles[modelId]) continue
    const fallback = openrouterDefaults[modelId] ?? legacyOpenRouterDims
    normalizedOpenRouterProfiles[modelId] = normalizeOpenRouterImageProfile(
      modelId,
      profile,
      fallback,
    )
  }

  return {
    ...s,
    imageProvider: s.imageProvider === 'openrouter' ? 'openrouter' : 'runware',
    openrouterImageModel: normalizeOpenRouterImageModel(s.openrouterImageModel),
    openrouterImageProfiles: normalizedOpenRouterProfiles,
    runwareApiBaseUrl: apiBase || defaults.runwareApiBaseUrl,
    runwareApiKey: apiKey,
    runwareImageModel: safeModel,
    runwareEditModel: safeEditModel,
    runwareWidth: activeProfile.width,
    runwareHeight: activeProfile.height,
    runwareSteps: activeProfile.steps,
    runwareCfgScale: activeProfile.cfgScale,
    runwareModelProfiles: normalizedProfiles,
    runwareNegativePrompt: negative,
    runwareImageOutputDir: outputDir,
    runwareAutoSaveImages:
      typeof s.runwareAutoSaveImages === 'boolean'
        ? s.runwareAutoSaveImages
        : defaults.runwareAutoSaveImages,
    musicProvider: s.musicProvider === 'openrouter' ? 'openrouter' : 'runware',
    openrouterMusicModel: normalizeOpenRouterMusicModel(s.openrouterMusicModel),
    runwareMusicModel: safeMusicModel,
    runwareMusicModelProfiles: normalizedMusicProfiles,
    runwareMusicOutputFormat: activeMusicProfile.outputFormat,
    runwareMusicDurationSec: activeMusicProfile.durationSec,
    runwareMusicSteps: activeMusicProfile.steps,
    runwareMusicCfgScale: activeMusicProfile.cfgScale,
    runwareMusicGuidanceType: musicGuidanceType,
    runwareMusicVocalLanguage: musicVocalLanguage,
    runwareMusicSeed: activeMusicProfile.seed,
    runwareMusicOutputDir: musicOutputDir,
    runwareAutoSaveMusic:
      typeof s.runwareAutoSaveMusic === 'boolean'
        ? s.runwareAutoSaveMusic
        : defaults.runwareAutoSaveMusic,
  }
}

function normalizeNotificationSounds(s: AppSettings): AppSettings {
  const v = Number(s.notificationSoundVolume)
  return {
    ...s,
    notificationSoundsEnabled:
      typeof s.notificationSoundsEnabled === 'boolean'
        ? s.notificationSoundsEnabled
        : defaults.notificationSoundsEnabled,
    notificationSoundVolume: Number.isFinite(v) ? clamp(v, 0, 1) : defaults.notificationSoundVolume,
  }
}

function normalizeLanWebAccess(s: AppSettings): AppSettings {
  return {
    ...s,
    controlApiEnabled: typeof s.controlApiEnabled === 'boolean' ? s.controlApiEnabled : false,
  }
}

function normalizeSetupGuide(s: AppSettings): AppSettings {
  const raw = s.setupGuide as Partial<SetupGuideState> | undefined
  const done = Array.isArray(raw?.done)
    ? SETUP_GUIDE_STEPS.filter((step) => raw.done!.includes(step))
    : []
  return { ...s, setupGuide: { dismissed: raw?.dismissed === true, done } }
}

function normalizeAll(s: AppSettings): AppSettings {
  return normalizeSetupGuide(
    normalizeLanWebAccess(
      normalizeNotificationSounds(
        normalizeRunware(
          normalizeAgentMode(
            normalizeUiTheme(
              normalizePdfDir(normalizeTools(normalizeTts(normalizeSubAgent(normalizeLlm(s))))),
            ),
          ),
        ),
      ),
    ),
  )
}

/** Vite dev / preview ports — must never be persisted as tools or API base URLs in desktop. */
function isViteDevServerUrl(url: string): boolean {
  const raw = url.trim()
  if (!raw) return false
  try {
    const u = new URL(raw.includes('://') ? raw : `http://${raw}`)
    const h = u.hostname.toLowerCase()
    if (h !== 'localhost' && h !== '127.0.0.1') return false
    const port = u.port || (u.protocol === 'https:' ? '443' : '80')
    return port === '5173' || port === '7777' || port === '4173'
  } catch {
    return /localhost:5173|127\.0\.0\.1:5173|localhost:7777|127\.0\.0\.1:7777|localhost:4173|127\.0\.0\.1:4173/.test(
      raw,
    )
  }
}

/** Repair settings saved while preload was not ready (tts/api URLs pointed at Vite). */
function sanitizeDesktopServiceUrls(s: AppSettings): AppSettings {
  if (typeof window === 'undefined' || !isElectron()) return s

  let next = s
  const assign = (patch: Partial<AppSettings>) => {
    next = { ...next, ...patch }
  }

  if (isViteDevServerUrl(next.ttsBaseUrl)) {
    assign({ ttsBaseUrl: DEFAULT_TTS_BASE_URL })
  }
  if (isViteDevServerUrl(next.ollamaBaseUrl) || next.ollamaBaseUrl.includes('/api/ollama')) {
    assign({ ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL })
  }
  if (
    isViteDevServerUrl(next.openrouterBaseUrl) ||
    next.openrouterBaseUrl.includes('/api/openrouter')
  ) {
    assign({ openrouterBaseUrl: defaults.openrouterBaseUrl })
  }
  if (isViteDevServerUrl(next.nvidiaBaseUrl) || next.nvidiaBaseUrl.includes('/api/nvidia')) {
    assign({ nvidiaBaseUrl: defaults.nvidiaBaseUrl })
  }
  if (isViteDevServerUrl(next.deepseekBaseUrl) || next.deepseekBaseUrl.includes('/api/deepseek')) {
    assign({ deepseekBaseUrl: defaults.deepseekBaseUrl })
  }
  if (
    isViteDevServerUrl(next.opencodeGoBaseUrl) ||
    next.opencodeGoBaseUrl.includes('/api/opencode-go')
  ) {
    assign({ opencodeGoBaseUrl: defaults.opencodeGoBaseUrl })
  }

  return next
}

export function normalizeSettingsCandidate(candidate: Partial<AppSettings>): AppSettings {
  return normalizeAll({ ...defaults, ...candidate })
}

type SecretBridge = { setAll: (secrets: Record<string, string>) => boolean }

/**
 * Set once loadSettings has read the OS-encrypted store. Saves only go through the store
 * after that: a save before it would hold empty keys and wipe every stored secret.
 */
let secretBridge: SecretBridge | null = null
let lastSavedSecretsJson = ''

const CUSTOM_PROVIDER_SECRET_RE = /^customProvider\.([^.]+)\.apiKey$/

function customProviderSecretKey(id: string): string {
  return `customProvider.${id}.apiKey`
}

function pickSecrets(s: Partial<AppSettings>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of AGENT_HIDDEN_SETTINGS_FIELDS) {
    const v = s[k]
    if (typeof v === 'string' && v.trim()) out[k] = v
  }
  // Profile keys go into the same flat store under one name each. A deleted profile's key
  // leaves with it, because setAll replaces the whole set.
  for (const p of Array.isArray(s.customProviders) ? s.customProviders : []) {
    if (p && typeof p.apiKey === 'string' && p.apiKey.trim()) {
      out[customProviderSecretKey(p.id)] = p.apiKey
    }
  }
  return out
}

/** pickSecrets plus legacy fields, for reading only: normalizeLlm moves them to their new home. */
function pickSecretsWithLegacy(s: Partial<AppSettings>): Record<string, string> {
  const out = pickSecrets(s)
  const raw = s as Record<string, unknown>
  for (const k of LEGACY_SECRET_FIELDS) {
    const v = raw[k]
    if (typeof v === 'string' && v.trim()) out[k] = v
  }
  // Read from the store, profile keys arrive under their flat store names.
  for (const [k, v] of Object.entries(raw)) {
    if (CUSTOM_PROVIDER_SECRET_RE.test(k) && typeof v === 'string' && v.trim()) out[k] = v
  }
  return out
}

function withoutSecrets<T extends Partial<AppSettings>>(s: T): T {
  const out = { ...s }
  for (const k of AGENT_HIDDEN_SETTINGS_FIELDS) delete out[k]
  for (const k of LEGACY_SECRET_FIELDS) delete (out as Record<string, unknown>)[k]
  for (const k of Object.keys(out)) {
    if (CUSTOM_PROVIDER_SECRET_RE.test(k)) delete (out as Record<string, unknown>)[k]
  }
  if (Array.isArray(out.customProviders)) {
    out.customProviders = out.customProviders.map((p) => ({ ...p, apiKey: '' }))
  }
  return out
}

/** Moves flat `customProvider.<id>.apiKey` entries back into their profiles. */
function foldCustomProviderSecrets(s: Partial<AppSettings>): Partial<AppSettings> {
  const out = { ...s } as Record<string, unknown>
  const keys = new Map<string, string>()
  for (const [k, v] of Object.entries(s)) {
    const m = CUSTOM_PROVIDER_SECRET_RE.exec(k)
    if (!m) continue
    if (typeof v === 'string') keys.set(m[1], v)
    delete out[k]
  }
  const folded = out as Partial<AppSettings>
  if (Array.isArray(folded.customProviders)) {
    folded.customProviders = folded.customProviders.map((p) =>
      p && keys.has(p.id) ? { ...p, apiKey: keys.get(p.id) ?? '' } : p,
    )
  }
  return folded
}

/**
 * Pulls API keys from the OS-encrypted store into `parsed`. Plaintext keys still in
 * localStorage (older versions, or a save the store refused) are the newest copy, so they
 * win and are moved into the store.
 */
function mergeEncryptedSecrets(parsed: Partial<AppSettings>): Partial<AppSettings> {
  if (typeof window === 'undefined' || !isElectron()) return parsed
  const bridge = window.voidcast?.secrets
  if (!bridge) return parsed
  let stored: Record<string, string> | null
  try {
    stored = bridge.getAll()
  } catch {
    stored = null
  }
  if (!stored) return parsed

  const plaintext = pickSecretsWithLegacy(parsed)
  const secrets = { ...pickSecretsWithLegacy(stored), ...plaintext }
  secretBridge = bridge
  if (Object.keys(plaintext).length > 0 && bridge.setAll(secrets)) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(withoutSecrets(parsed)))
  }
  lastSavedSecretsJson = JSON.stringify(secrets)
  return foldCustomProviderSecrets({ ...parsed, ...secrets })
}

export function loadSettings(): AppSettings {
  let merged: AppSettings
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<AppSettings>) : {}
    // Saved settings from a version without the checklist belong to a set-up install.
    if (raw && parsed.setupGuide === undefined) parsed.setupGuide = { dismissed: true, done: [] }
    merged = normalizeAll({ ...defaults, ...mergeEncryptedSecrets(parsed) })
  } catch {
    merged = { ...defaults }
  }

  return sanitizeDesktopServiceUrls(merged)
}

export function saveSettings(s: AppSettings): void {
  if (secretBridge) {
    const secrets = pickSecrets(s)
    const json = JSON.stringify(secrets)
    let stored = json === lastSavedSecretsJson
    if (!stored) {
      try {
        stored = secretBridge.setAll(secrets)
      } catch {
        stored = false
      }
      if (stored) lastSavedSecretsJson = json
    }
    // A refused write keeps the keys in localStorage so they are never lost.
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored ? withoutSecrets(s) : s))
    return
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
}

export function getAgentVisibleSettings(settings: AppSettings): Partial<AppSettings> {
  const out: Partial<AppSettings> = { ...settings }
  for (const k of AGENT_HIDDEN_SETTINGS_FIELDS) {
    delete out[k]
  }
  if (out.customProviders) {
    out.customProviders = out.customProviders.map((p) => ({ ...p, apiKey: '' }))
  }
  return out
}

export function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '')
}

/** Normalize OpenRouter provider slug map: trim keys/values; drop empty entries. */
export function normalizeOpenRouterProviderByModel(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const modelId = typeof k === 'string' ? k.trim() : ''
    const provider = typeof v === 'string' ? v.trim() : ''
    if (!modelId || !provider) continue
    out[modelId] = provider
  }
  return out
}

/** Set OpenRouter provider lock for a sub-agent role model (persisted in shared per-model map). */
export function withSubAgentOpenRouterProvider(
  s: AppSettings,
  role: 'vision' | 'coding',
  providerOnly: string,
): Pick<AppSettings, 'openrouterProviderOnly' | 'openrouterProviderByModel' | 'subAgent'> {
  const modelId = (
    role === 'coding' ? s.subAgent.codingModel || s.subAgent.model : s.subAgent.model
  ).trim()
  const nextProvider = providerOnly.trim()
  const prev = s.openrouterProviderByModel || {}
  const nextMap = { ...prev }
  if (modelId) {
    if (nextProvider) nextMap[modelId] = nextProvider
    else delete nextMap[modelId]
  }
  const subAgent: SubAgentConfig =
    role === 'coding'
      ? { ...s.subAgent, codingOpenrouterProviderOnly: nextProvider }
      : { ...s.subAgent, openrouterProviderOnly: nextProvider }
  const mainOrModel = (s.openrouterModel || '').trim()
  return {
    openrouterProviderByModel: nextMap,
    openrouterProviderOnly:
      modelId && modelId === mainOrModel ? nextProvider : s.openrouterProviderOnly,
    subAgent,
  }
}

/** Provider slug lock for the active OpenRouter model (empty = default routing). */
export function getOpenRouterProviderOnly(
  s: Pick<AppSettings, 'openrouterModel' | 'openrouterProviderByModel' | 'openrouterProviderOnly'>,
): string {
  const modelId = (s.openrouterModel || '').trim()
  if (
    modelId &&
    s.openrouterProviderByModel &&
    Object.prototype.hasOwnProperty.call(s.openrouterProviderByModel, modelId)
  ) {
    return (s.openrouterProviderByModel[modelId] || '').trim()
  }
  return (s.openrouterProviderOnly || '').trim()
}

/** Switch OpenRouter model and restore the remembered provider for that model. */
export function withOpenRouterModel(
  s: AppSettings,
  modelId: string,
): Pick<AppSettings, 'openrouterModel' | 'openrouterProviderOnly'> {
  const nextModel = modelId.trim()
  const map = s.openrouterProviderByModel || {}
  return {
    openrouterModel: nextModel,
    openrouterProviderOnly: nextModel ? (map[nextModel] || '').trim() : '',
  }
}

/** Set provider lock for the current OpenRouter model (persisted per model). */
export function withOpenRouterProviderOnly(
  s: AppSettings,
  providerOnly: string,
): Pick<AppSettings, 'openrouterProviderOnly' | 'openrouterProviderByModel'> {
  const modelId = (s.openrouterModel || '').trim()
  const nextProvider = providerOnly.trim()
  const prev = s.openrouterProviderByModel || {}
  const nextMap = { ...prev }
  if (!modelId) {
    return { openrouterProviderOnly: nextProvider, openrouterProviderByModel: nextMap }
  }
  if (nextProvider) nextMap[modelId] = nextProvider
  else delete nextMap[modelId]
  return {
    openrouterProviderOnly: nextProvider,
    openrouterProviderByModel: nextMap,
  }
}

export function getOpenRouterImageProfile(
  s: Pick<
    AppSettings,
    'openrouterImageModel' | 'openrouterImageProfiles' | 'runwareWidth' | 'runwareHeight'
  >,
): RunwareModelProfile {
  const modelId = normalizeOpenRouterImageModel(s.openrouterImageModel)
  const incoming = s.openrouterImageProfiles?.[modelId]
  if (incoming) return incoming
  const fallback = defaultOpenRouterImageProfiles()[modelId]
  if (fallback) return fallback
  return {
    width: s.runwareWidth,
    height: s.runwareHeight,
    steps: 20,
    cfgScale: 7,
  }
}

export function getRunwareProfileForModel(
  s: Pick<AppSettings, 'runwareModelProfiles'>,
  modelId: string,
): RunwareModelProfile {
  const incoming = s.runwareModelProfiles?.[modelId]
  if (incoming) return incoming
  const fallback = defaults.runwareModelProfiles[modelId]
  if (fallback) return fallback
  return defaults.runwareModelProfiles[defaults.runwareImageModel]
}

export function getRunwareMusicProfileForModel(
  s: Pick<AppSettings, 'runwareMusicModelProfiles'>,
  modelId: string,
): RunwareMusicModelProfile {
  const incoming = s.runwareMusicModelProfiles?.[modelId]
  if (incoming) return incoming
  const fallback = defaults.runwareMusicModelProfiles[modelId]
  if (fallback) return fallback
  return defaults.runwareMusicModelProfiles[defaults.runwareMusicModel]
}
