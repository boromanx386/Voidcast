import { describe, expect, it } from 'vitest'
import { FISH_AUDIO_RICK_VOICE, normalizeSettingsCandidate } from '@/lib/settings'
import type { AgentTtsConfig } from '@/lib/toolExecTypes'
import { resolveAgentTtsVoice } from '@/lib/ttsVoices'

const openrouter = (openrouterTtsModel: string): AgentTtsConfig => ({
  ttsBaseUrl: '',
  ttsProvider: 'openrouter-tts',
  openrouterTtsModel,
  voiceMode: 'design',
})

describe('resolveAgentTtsVoice', () => {
  it('lists only the voices of the configured model', () => {
    expect(resolveAgentTtsVoice(openrouter('x-ai/grok-voice-tts-1.0'), 'list')).toEqual({
      message: 'Voices for x-ai/grok-voice-tts-1.0: eve, ara, rex, sal, leo',
    })
  })

  it('uses the voices of the Runware model when Runware is active', () => {
    const tts: AgentTtsConfig = {
      ...openrouter('x-ai/grok-voice-tts-1.0'),
      ttsProvider: 'runware-xai',
      runwareTtsModel: 'alibaba:qwen@3-tts-1.7b-customvoice',
    }
    expect(resolveAgentTtsVoice(tts, 'Vivian')).toEqual({ voice: 'vivian' })
  })

  it('answers an unknown voice with the list', () => {
    const res = resolveAgentTtsVoice(openrouter('x-ai/grok-voice-tts-1.0'), 'Kore')
    expect(res).toEqual({ message: expect.stringMatching(/^Error: unknown voice "Kore".*eve/) })
  })

  it('accepts Fish Audio names and raw reference ids', () => {
    const tts = openrouter('fish-audio/s2.1-pro-free:free')
    expect(resolveAgentTtsVoice(tts, 'rick sanchez')).toEqual({ voice: FISH_AUDIO_RICK_VOICE })
    const id = 'a'.repeat(32)
    expect(resolveAgentTtsVoice(tts, id)).toEqual({ voice: id })
  })

  it('does not offer another model’s voices for a custom model', () => {
    const tts = openrouter('acme/tts')
    expect(resolveAgentTtsVoice(tts, 'list')).toEqual({
      message: expect.stringContaining('not known'),
    })
    expect(resolveAgentTtsVoice(tts, 'Bob')).toEqual({ voice: 'Bob' })
  })
})

describe('saved TTS settings', () => {
  it('moves MAI-Voice-2 and its voice to 2.1', () => {
    const s = normalizeSettingsCandidate({
      openrouterTtsModel: 'microsoft/mai-voice-2',
      openrouterTtsVoice: 'de-DE-Klaus:MAI-Voice-2',
    })
    expect(s.openrouterTtsModel).toBe('microsoft/mai-voice-2.1')
    expect(s.openrouterTtsVoice).toBe('de-DE-Klaus:MAI-Voice-2.1')
  })
})
