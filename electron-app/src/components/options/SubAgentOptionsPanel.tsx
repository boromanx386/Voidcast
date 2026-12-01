import type { AppSettings, SubAgentConfig, LlmProvider } from '@/lib/settings'
import { withSubAgentOpenRouterProvider } from '@/lib/settings'
import {
  DEEPSEEK_LLM_PRESET_MODELS,
  NVIDIA_LLM_PRESET_MODELS,
  OPENCODE_GO_LLM_PRESET_MODELS,
  OPENROUTER_LLM_PRESET_MODELS,
  type CloudLlmPreset,
  type SubAgentProviderId,
} from '@/lib/cloudLlmPresets'
import {
  parsePinnedId,
  pinnedIdLabel,
  pinsForProvider,
  toScopedPinnedId,
  unwrapPinnedModelId,
} from '@/lib/pinnedModels'
import { activeCustomProvider, customModelRef } from '@/lib/llmProviders'
import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { useProviderModels } from '@/hooks/useProviderModels'
import {
  LiveCatalogStatus,
  LiveModelDatalist,
  LiveModelOptions,
} from '@/components/options/LiveModelOptions'

const NO_PRESETS: CloudLlmPreset[] = []

type Props = {
  settings: AppSettings
  setSettings: Dispatch<SetStateAction<AppSettings>>
  loadModels: () => void
  modelsLoading: boolean
  ollamaModels: string[]
  modelsError: string | null
}

type EndpointRole = 'vision' | 'coding'

function patchSubAgent(
  setSettings: Dispatch<SetStateAction<AppSettings>>,
  patch: Partial<SubAgentConfig>,
) {
  setSettings((s) => ({ ...s, subAgent: { ...s.subAgent, ...patch } }))
}

function parseProvider(value: string): SubAgentProviderId {
  if (value === 'openrouter') return 'openrouter'
  if (value === 'deepseek') return 'deepseek'
  if (value === 'custom') return 'custom'
  if (value === 'nvidia') return 'nvidia'
  if (value === 'opencode-go') return 'opencode-go'
  return 'ollama'
}

/** LlmProvider and SubAgentProviderId share the same string union for pin scope. */
function asLlmProvider(p: SubAgentProviderId): LlmProvider {
  return p
}

function pinnedChips(
  pinnedModels: string[],
  presets: Array<{ id: string; label: string }>,
  currentScopedId: string,
  onToggle: (id: string) => void,
) {
  if (pinnedModels.length === 0) return null
  return (
    <div className="mb-3 flex flex-wrap gap-1.5">
      {pinnedModels.map((id) => {
        const modelId = parsePinnedId(id)?.modelId ?? id
        const preset =
          presets.find((p) => p.id === id) ||
          presets.find((p) => p.id === modelId) ||
          presets.find((p) => parsePinnedId(p.id)?.modelId === modelId)
        const label = preset?.label ?? pinnedIdLabel(id)
        const isCurrent = id === currentScopedId
        return (
          <span
            key={id}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-xs transition-colors ${
              isCurrent
                ? 'border-neon-cyan/60 bg-neon-cyan/10 text-neon-cyan'
                : 'border-void-muted/40 bg-void-muted/20 text-void-dim hover:border-void-dim'
            }`}
          >
            <span className="max-w-[160px] truncate">{label}</span>
            <button
              type="button"
              className="ml-0.5 leading-none text-void-dim transition-colors hover:text-neon-red"
              title={`Unpin ${label}`}
              onClick={() => onToggle(id)}
            >
              ×
            </button>
          </span>
        )
      })}
    </div>
  )
}

function PinToggleButton({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`shrink-0 rounded border px-2 py-1.5 font-mono text-[10px] tracking-wide transition-colors ${
        pinned
          ? 'border-neon-cyan/50 bg-neon-cyan/10 text-neon-cyan'
          : 'border-void-muted/40 text-void-dim hover:border-void-dim hover:text-void-text'
      }`}
      title={pinned ? 'Unpin this model' : 'Pin this model'}
      onClick={onToggle}
    >
      {pinned ? 'PINNED' : 'PIN'}
    </button>
  )
}

export function SubAgentEndpointPicker({
  role,
  label,
  provider,
  model,
  customProviderId,
  openrouterProviderOnly,
  settings,
  setSettings,
  loadModels,
  modelsLoading,
  ollamaModels,
  modelsError,
}: {
  role: EndpointRole
  label: string
  provider: SubAgentProviderId
  model: string
  /** Custom profile this role is set to; empty follows the active one. */
  customProviderId: string
  openrouterProviderOnly: string
  settings: AppSettings
  setSettings: Dispatch<SetStateAction<AppSettings>>
  loadModels: () => void
  modelsLoading: boolean
  ollamaModels: string[]
  modelsError: string | null
}) {
  const pinned = settings.pinnedModels ?? []
  const llmProv = asLlmProvider(provider)

  const presets: CloudLlmPreset[] | null =
    provider === 'openrouter'
      ? OPENROUTER_LLM_PRESET_MODELS
      : provider === 'deepseek'
        ? DEEPSEEK_LLM_PRESET_MODELS
        : provider === 'custom'
          ? []
          : provider === 'nvidia'
            ? NVIDIA_LLM_PRESET_MODELS
            : provider === 'opencode-go'
              ? OPENCODE_GO_LLM_PRESET_MODELS
              : null

  const liveModels = useProviderModels(provider, presets ?? NO_PRESETS, {
    openrouterBaseUrl: settings.openrouterBaseUrl,
    ttsBaseUrl: settings.ttsBaseUrl,
    opencodeGoApiKey: settings.opencodeGoApiKey,
  })
  const datalistId = `${role}-${provider}-live-models`

  const ollamaInList = ollamaModels.includes(model)
  const presetInList = liveModels.all.some((m) => m.id === model)
  const inList = provider === 'ollama' ? ollamaInList : presetInList

  const handleTogglePin = useCallback(
    (pinnedId: string) => {
      setSettings((prev) => {
        const prevList = prev.pinnedModels ?? []
        const alreadyPinned = prevList.includes(pinnedId)
        return {
          ...prev,
          pinnedModels: alreadyPinned
            ? prevList.filter((id) => id !== pinnedId)
            : [...prevList, pinnedId],
        }
      })
    },
    [setSettings],
  )

  const setProvider = (next: SubAgentProviderId) => {
    if (role === 'vision') patchSubAgent(setSettings, { provider: next })
    else patchSubAgent(setSettings, { codingProvider: next })
  }

  const rememberedProvider = (modelId: string) =>
    ((settings.openrouterProviderByModel || {})[modelId] || '').trim()

  const setModel = (next: string, nextProvider?: SubAgentProviderId) => {
    const resolvedProvider = nextProvider ?? provider
    const clean = unwrapPinnedModelId(asLlmProvider(resolvedProvider), next)
    if (role === 'vision') {
      patchSubAgent(setSettings, {
        model: clean,
        ...(nextProvider ? { provider: nextProvider } : {}),
        ...(resolvedProvider === 'openrouter'
          ? { openrouterProviderOnly: rememberedProvider(clean.trim()) }
          : {}),
      })
    } else {
      patchSubAgent(setSettings, {
        codingModel: clean,
        ...(nextProvider ? { codingProvider: nextProvider } : {}),
        ...(resolvedProvider === 'openrouter'
          ? { codingOpenrouterProviderOnly: rememberedProvider(clean.trim()) }
          : {}),
      })
    }
  }

  const selectPreset = (v: string, nextProvider: SubAgentProviderId) => {
    if (!v || v.startsWith('__custom__')) return
    setModel(v, nextProvider)
  }

  const activeProfile = activeCustomProvider(settings)
  const ownProfile = settings.customProviders.find((p) => p.id === customProviderId)
  // Custom pins name their profile: the role's own one, else the active one it follows.
  const profileId = ownProfile?.id ?? activeProfile?.id
  const scopedPinId = !model.trim()
    ? ''
    : provider === 'custom'
      ? profileId
        ? toScopedPinnedId('custom', customModelRef(profileId, model.trim()))
        : ''
      : toScopedPinnedId(llmProv, model)

  const setCustomProfile = (id: string) => {
    const value = id || undefined
    if (role === 'vision') patchSubAgent(setSettings, { customProviderId: value })
    else patchSubAgent(setSettings, { codingCustomProviderId: value })
  }

  const cloudManualPlaceholder =
    provider === 'openrouter'
      ? 'openrouter/free'
      : provider === 'deepseek'
        ? 'deepseek-v4-pro'
        : provider === 'custom'
          ? 'model id on your custom endpoint'
          : provider === 'nvidia'
            ? 'nvidia/nemotron-3-ultra-550b-a55b'
            : provider === 'opencode-go'
              ? 'deepseek-v4-pro'
              : 'model id…'

  return (
    <div className="grid gap-4 rounded border border-void-border/60 p-3">
      <div className="form-group mb-0">
        <label className="form-label">
          <span className="text-neon-cyan mr-2">◎</span> {label}_PROVIDER
        </label>
        <select
          className="form-select"
          value={provider}
          onChange={(e) => setProvider(parseProvider(e.target.value))}
        >
          <option value="ollama">Ollama (local)</option>
          <option value="openrouter">OpenRouter (cloud)</option>
          <option value="nvidia">NVIDIA (cloud)</option>
          <option value="deepseek">DeepSeek (cloud)</option>
          <option value="opencode-go">OpenCode Go (cloud)</option>
          <option value="custom">Custom (your providers from Options → Agent)</option>
        </select>
      </div>

      {provider === 'ollama' && (
        <div className="form-group mb-0">
          <div className="flex items-center justify-between mb-2">
            <label className="form-label mb-0">
              <span className="text-neon-cyan mr-2">◈</span> {label}_MODEL
            </label>
            <button
              type="button"
              className="cyber-btn text-xs py-1.5"
              disabled={modelsLoading}
              onClick={() => void loadModels()}
            >
              {modelsLoading ? (
                <span className="flex items-center gap-2">
                  <span className="cyber-spinner w-3 h-3" />
                  SCANNING
                </span>
              ) : (
                '↻ REFRESH'
              )}
            </button>
          </div>

          {!modelsError && ollamaModels.length > 0 && (
            <div className="cyber-badge success mb-3 inline-flex">
              <span className="status-dot online mr-2" />
              {ollamaModels.length} OLLAMA_MODELS
            </div>
          )}
          {modelsError && (
            <div className="cyber-badge danger mb-3 inline-flex">
              <span className="mr-2">⚠</span>
              OLLAMA_OFFLINE
            </div>
          )}

          {pinnedChips(
            pinsForProvider(pinned, 'ollama'),
            ollamaModels.map((name) => ({ id: name, label: name })),
            scopedPinId,
            handleTogglePin,
          )}

          <div className="flex items-center gap-2">
            <select
              className="form-select mb-0 flex-1"
              value={inList ? model : model ? `__custom__${model}` : ''}
              disabled={modelsLoading}
              onChange={(e) => selectPreset(e.target.value, 'ollama')}
            >
              {modelsLoading && <option value="">Loading models...</option>}
              {!modelsLoading && ollamaModels.length === 0 && (
                <option value="">No models found</option>
              )}
              {!modelsLoading && ollamaModels.length > 0 && !model && (
                <option value="">Choose a model…</option>
              )}
              {ollamaModels.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              {model && !inList && <option value={`__custom__${model}`}>{model} (manual)</option>}
            </select>
            <PinToggleButton
              pinned={Boolean(scopedPinId && pinned.includes(scopedPinId))}
              onToggle={() => {
                if (scopedPinId) handleTogglePin(scopedPinId)
              }}
            />
          </div>

          <input
            className="cyber-input mt-2"
            placeholder="Enter model name manually..."
            value={inList ? '' : model}
            onChange={(e) => setModel(e.target.value, 'ollama')}
          />
        </div>
      )}

      {provider === 'openrouter' && (
        <>
          <div className="form-group mb-0">
            <label className="form-label">
              <span className="text-neon-cyan mr-2">◈</span> {label}_MODEL
            </label>
            {pinnedChips(
              pinsForProvider(pinned, 'openrouter'),
              liveModels.all,
              scopedPinId,
              handleTogglePin,
            )}
            <div className="flex items-center gap-2">
              <select
                className="form-select mb-0 flex-1"
                value={inList ? model : model ? `__custom__${model}` : ''}
                onChange={(e) => selectPreset(e.target.value, 'openrouter')}
              >
                {!model && <option value="">Choose a model…</option>}
                <LiveModelOptions models={liveModels} />
                {model && !inList && <option value={`__custom__${model}`}>{model} (manual)</option>}
              </select>
              <PinToggleButton
                pinned={Boolean(scopedPinId && pinned.includes(scopedPinId))}
                onToggle={() => {
                  if (scopedPinId) handleTogglePin(scopedPinId)
                }}
              />
            </div>
            <input
              className="cyber-input mt-2"
              placeholder={cloudManualPlaceholder}
              value={model}
              list={datalistId}
              onChange={(e) => {
                const nextModel = e.target.value
                const key = nextModel.trim()
                const map = settings.openrouterProviderByModel || {}
                if (role === 'vision') {
                  if (key && Object.prototype.hasOwnProperty.call(map, key)) {
                    patchSubAgent(setSettings, {
                      model: nextModel,
                      provider: 'openrouter',
                      openrouterProviderOnly: (map[key] || '').trim(),
                    })
                  } else {
                    patchSubAgent(setSettings, {
                      model: nextModel,
                      provider: 'openrouter',
                    })
                  }
                } else if (key && Object.prototype.hasOwnProperty.call(map, key)) {
                  patchSubAgent(setSettings, {
                    codingModel: nextModel,
                    codingProvider: 'openrouter',
                    codingOpenrouterProviderOnly: (map[key] || '').trim(),
                  })
                } else {
                  patchSubAgent(setSettings, {
                    codingModel: nextModel,
                    codingProvider: 'openrouter',
                  })
                }
              }}
            />
            <LiveModelDatalist id={datalistId} models={liveModels} />
            <LiveCatalogStatus models={liveModels} />
            <p className="text-xs text-void-dim mt-2 font-mono leading-relaxed">
              Uses the OpenRouter key from Options → General and the base URL from Options → Agent.
              Same model list as the main model picker.
            </p>
          </div>
          <div className="form-group mb-0">
            <label className="form-label">
              <span className="text-neon-yellow mr-2">⊘</span> {label}_OPENROUTER_PROVIDER
              (optional)
            </label>
            <input
              className="cyber-input"
              value={openrouterProviderOnly}
              onChange={(e) =>
                setSettings((s) => ({
                  ...s,
                  ...withSubAgentOpenRouterProvider(s, role, e.target.value),
                }))
              }
              placeholder="anthropic"
            />
            <p className="text-xs text-void-dim mt-1 font-mono leading-relaxed">
              Force routing to one OpenRouter provider slug (e.g.{' '}
              <code className="text-void-light/90">anthropic</code>,{' '}
              <code className="text-void-light/90">openai</code>). Remembered per model — shared
              with the Agent tab. Leave empty for default load balancing.
            </p>
          </div>
        </>
      )}

      {provider === 'custom' && (
        <div className="form-group mb-0">
          <label className="form-label">
            <span className="text-neon-cyan mr-2">◎</span> {label}_CUSTOM_PROVIDER
          </label>
          <select
            className="form-select mb-3"
            value={ownProfile?.id ?? ''}
            onChange={(e) => setCustomProfile(e.target.value)}
          >
            <option value="">Same as main chat ({activeProfile?.name ?? 'Custom'})</option>
            {settings.customProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <label className="form-label">
            <span className="text-neon-cyan mr-2">◈</span> {label}_MODEL
          </label>
          {pinnedChips(pinsForProvider(pinned, llmProv), [], scopedPinId, handleTogglePin)}
          <div className="flex items-center gap-2">
            <input
              className="cyber-input flex-1"
              placeholder={cloudManualPlaceholder}
              value={model}
              onChange={(e) => setModel(e.target.value, provider)}
            />
            <PinToggleButton
              pinned={Boolean(scopedPinId && pinned.includes(scopedPinId))}
              onToggle={() => {
                if (scopedPinId) handleTogglePin(scopedPinId)
              }}
            />
          </div>
          <p className="text-xs text-void-dim mt-2 font-mono leading-relaxed">
            Uses the chosen provider's base URL, API format and key from Options → Agent. "Same as
            main chat" follows whichever provider the main chat has active.
          </p>
        </div>
      )}

      {(provider === 'deepseek' || provider === 'nvidia' || provider === 'opencode-go') &&
        presets && (
          <div className="form-group mb-0">
            <label className="form-label">
              <span className="text-neon-cyan mr-2">◈</span> {label}_MODEL
            </label>
            {pinnedChips(
              pinsForProvider(pinned, llmProv),
              liveModels.all,
              scopedPinId,
              handleTogglePin,
            )}
            <div className="flex items-center gap-2">
              <select
                className="form-select mb-0 flex-1"
                value={inList ? model : model ? `__custom__${model}` : ''}
                onChange={(e) => selectPreset(e.target.value, provider)}
              >
                {!model && <option value="">Choose a model…</option>}
                <LiveModelOptions models={liveModels} />
                {model && !inList && <option value={`__custom__${model}`}>{model} (manual)</option>}
              </select>
              <PinToggleButton
                pinned={Boolean(scopedPinId && pinned.includes(scopedPinId))}
                onToggle={() => {
                  if (scopedPinId) handleTogglePin(scopedPinId)
                }}
              />
            </div>
            <input
              className="cyber-input mt-2"
              placeholder={cloudManualPlaceholder}
              value={model}
              list={liveModels.live ? datalistId : undefined}
              onChange={(e) => setModel(e.target.value, provider)}
            />
            <LiveModelDatalist id={datalistId} models={liveModels} />
            <LiveCatalogStatus models={liveModels} />
            <p className="text-xs text-void-dim mt-2 font-mono leading-relaxed">
              {provider === 'deepseek' &&
                'Uses the DeepSeek key from Options → General and the base URL from Options → Agent.'}
              {provider === 'nvidia' &&
                'Uses the NVIDIA key from Options → General and the base URL from Options → Agent.'}
              {provider === 'opencode-go' && 'Uses the OpenCode Go key from Options → General.'}
            </p>
          </div>
        )}
    </div>
  )
}

export function SubAgentOptionsPanel({
  settings,
  setSettings,
  loadModels,
  modelsLoading,
  ollamaModels,
  modelsError,
}: Props) {
  const sub = settings.subAgent
  const visionActive = sub.enabled
  const codingActive = sub.codingEnabled
  const visionProvider = (sub.provider ?? 'ollama') as SubAgentProviderId
  const codingProvider = (sub.codingProvider ?? sub.provider ?? 'ollama') as SubAgentProviderId

  return (
    <div className="grid gap-5 text-sm">
      {/* Vision toggle */}
      <div className="form-group">
        <label className="form-label flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            className="cyber-checkbox"
            checked={sub.enabled}
            onChange={(e) => patchSubAgent(setSettings, { enabled: e.target.checked })}
          />
          <span className="text-neon-cyan">⬡ ENABLE_VISION_SUB_AGENT</span>
        </label>
        <p className="text-xs text-void-dim mt-1 font-mono leading-relaxed">
          When enabled, image_recall delegates vision analysis to the vision model below. The main
          agent receives text descriptions instead of raw image bytes. If the main model can see
          images itself, leave this off — it looks at the picture directly, which works better.
        </p>
      </div>

      {visionActive && (
        <SubAgentEndpointPicker
          role="vision"
          label="VISION"
          provider={visionProvider}
          model={sub.model}
          customProviderId={sub.customProviderId ?? ''}
          openrouterProviderOnly={sub.openrouterProviderOnly ?? ''}
          settings={settings}
          setSettings={setSettings}
          loadModels={loadModels}
          modelsLoading={modelsLoading}
          ollamaModels={ollamaModels}
          modelsError={modelsError}
        />
      )}

      {/* Coding toggle */}
      <div className="form-group">
        <label className="form-label flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            className="cyber-checkbox"
            checked={sub.codingEnabled}
            onChange={(e) => patchSubAgent(setSettings, { codingEnabled: e.target.checked })}
          />
          <span className="text-neon-cyan">⬡ ENABLE_CODING_SUB_AGENT</span>
        </label>
        <p className="text-xs text-void-dim mt-1 font-mono leading-relaxed">
          coding_explore and Team-mode workers (run_coding_workers) — both run on the coding model
          below (prefer text-capable, not vision-only). Same provider list and pins as the main
          model picker.
        </p>
      </div>

      {/* Hint toggle — same coding model, no coding tooling: the composer asks it to
          rewrite the draft, one tool-free call per press. */}
      <div className="form-group">
        <label className="form-label flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            className="cyber-checkbox"
            checked={sub.hintEnabled === true}
            onChange={(e) => patchSubAgent(setSettings, { hintEnabled: e.target.checked })}
          />
          <span className="text-neon-cyan">⬡ ENABLE_PROMPT_HINT</span>
        </label>
        <p className="text-xs text-void-dim mt-1 font-mono leading-relaxed">
          Adds a hint button to the composer: the CODING model below rewrites your draft using the
          whole text conversation (user messages and all agent replies, no tool output). One
          tool-free call per press; the main turn is never touched. Works without the coding
          sub-agent itself.
        </p>
      </div>

      {/* The hint runs on the coding model, so its picker must show for either toggle. */}
      {(codingActive || sub.hintEnabled === true) && (
        <SubAgentEndpointPicker
          role="coding"
          label="CODING"
          provider={codingProvider}
          model={sub.codingModel || sub.model}
          customProviderId={sub.codingCustomProviderId ?? sub.customProviderId ?? ''}
          openrouterProviderOnly={sub.codingOpenrouterProviderOnly ?? ''}
          settings={settings}
          setSettings={setSettings}
          loadModels={loadModels}
          modelsLoading={modelsLoading}
          ollamaModels={ollamaModels}
          modelsError={modelsError}
        />
      )}

      {(sub.enabled || sub.codingEnabled) && (
        <div className="form-group">
          <label className="form-label flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              className="cyber-checkbox"
              checked={sub.showAnalysisWindow !== false}
              onChange={(e) => patchSubAgent(setSettings, { showAnalysisWindow: e.target.checked })}
            />
            <span className="text-neon-cyan">⬡ SHOW_ANALYSIS_IN_CHAT</span>
          </label>
          <p className="text-xs text-void-dim mt-1 font-mono leading-relaxed">
            Collapsible card in the chat stream while vision / explore / workers run (progress and
            digests). Off = same behavior, no chat card.
          </p>
        </div>
      )}
    </div>
  )
}
