import { useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { AppSettings } from '@/lib/settings'
import { currentPinnedModelId, parsePinnedId, pinnedIdLabel } from '@/lib/pinnedModels'
import { modelSamplingOverride, withModelSampling, type ModelSampling } from '@/lib/modelSampling'

type Props = {
  settings: AppSettings
  setSettings: Dispatch<SetStateAction<AppSettings>>
}

function modelLabel(pinId: string): string {
  const provider = parsePinnedId(pinId)?.provider
  return provider ? `${provider} · ${pinnedIdLabel(pinId)}` : pinId
}

/** Empty means "not set": the field then follows the global value instead of a number. */
function OptionalNumberInput({
  value,
  min,
  max,
  placeholder,
  label,
  onCommit,
}: {
  value: number | undefined
  min: number
  max: number
  placeholder: string
  label: string
  onCommit: (value: number | undefined) => void
}) {
  const shown = value === undefined ? '' : String(value)
  const [draft, setDraft] = useState(shown)
  const focusedRef = useRef(false)

  useEffect(() => {
    if (!focusedRef.current) setDraft(shown)
  }, [shown])

  const commit = (raw: string) => {
    const t = raw.trim().replace(',', '.')
    if (!t) {
      setDraft('')
      if (value !== undefined) onCommit(undefined)
      return
    }
    const n = Number(t)
    if (!Number.isFinite(n)) {
      setDraft(shown)
      return
    }
    const clamped = Math.min(max, Math.max(min, n))
    setDraft(String(clamped))
    if (clamped !== value) onCommit(clamped)
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      aria-label={label}
      className="form-input font-mono w-24"
      placeholder={placeholder}
      value={draft}
      onFocus={() => {
        focusedRef.current = true
      }}
      onBlur={(e) => {
        focusedRef.current = false
        commit(e.target.value)
      }}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          setDraft(shown)
          e.currentTarget.blur()
        }
      }}
    />
  )
}

/** Temperature / top_p for the selected model only, on top of the global slider. */
export function ModelSamplingFields({ settings, setSettings }: Props) {
  const pinId = currentPinnedModelId(settings)
  const override = modelSamplingOverride(settings, pinId)
  const others = Object.entries(settings.modelSampling ?? {}).filter(([id]) => id !== pinId)

  const update = (patch: Partial<ModelSampling>) =>
    setSettings((s) => {
      const id = currentPinnedModelId(s)
      const next = { ...modelSamplingOverride(s, id), ...patch }
      return { ...s, ...withModelSampling(s, id, next) }
    })

  const clear = (id: string) => setSettings((s) => ({ ...s, ...withModelSampling(s, id, null) }))

  return (
    <div className="form-group">
      <label className="form-label">
        <span className="text-neon-magenta mr-2">◉</span> THIS_MODEL_SAMPLING
      </label>
      {pinId ? (
        <>
          <p className="text-xs text-void-dim mb-2 font-mono break-all">{modelLabel(pinId)}</p>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-void-dim">temperature</span>
            <OptionalNumberInput
              label="Temperature for this model"
              value={override?.temperature}
              min={0}
              max={2}
              placeholder={`${settings.llmTemperature.toFixed(2)} (global)`}
              onCommit={(temperature) => update({ temperature })}
            />
            <span className="text-xs text-void-dim">top_p</span>
            <OptionalNumberInput
              label="top_p for this model"
              value={override?.topP}
              min={0}
              max={1}
              placeholder="server default"
              onCommit={(topP) => update({ topP })}
            />
            {override && (
              <button type="button" className="cyber-btn text-xs" onClick={() => clear(pinId)}>
                Use global
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="text-xs text-void-dim">Pick a model first.</p>
      )}
      <p className="text-xs text-void-dim mt-1">
        Empty fields follow the global value. top_p is sent only when set here. Anthropic and
        Responses API models ignore both.
      </p>
      {others.length > 0 && (
        <ul className="mt-2 space-y-1">
          {others.map(([id, o]) => (
            <li key={id} className="flex items-center gap-2 text-xs font-mono text-void-dim">
              <span className="break-all">{modelLabel(id)}</span>
              <span className="text-neon-cyan">
                {o.temperature !== undefined ? `T ${o.temperature}` : ''}
                {o.temperature !== undefined && o.topP !== undefined ? ' · ' : ''}
                {o.topP !== undefined ? `top_p ${o.topP}` : ''}
              </span>
              <button
                type="button"
                className="ml-auto hover:text-neon-magenta"
                aria-label={`Remove override for ${id}`}
                onClick={() => clear(id)}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
