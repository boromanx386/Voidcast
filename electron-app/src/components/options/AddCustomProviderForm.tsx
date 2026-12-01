import { useState, type Dispatch, type SetStateAction } from 'react'
import { fetchCustomLlmModels } from '@/lib/cloudLlm'
import { customLlmRoute } from '@/lib/llmProviders'
import { addCustomProvider, CUSTOM_PROVIDER_TEMPLATES } from '@/lib/customProviders'
import type { AppSettings, CustomLlmApiStyle } from '@/lib/settings'
import { CUSTOM_API_STYLE_OPTIONS } from '@/components/options/CustomLlmFields'

type Props = {
  settings: AppSettings
  setSettings: Dispatch<SetStateAction<AppSettings>>
  onDone: () => void
}

/** Options → Agent: create a Custom provider profile from a template, test it, add it. */
export function AddCustomProviderForm({ settings, setSettings, onDone }: Props) {
  const first = CUSTOM_PROVIDER_TEMPLATES[0]
  const [templateKey, setTemplateKey] = useState(first.key)
  const [name, setName] = useState(first.name)
  const [baseUrl, setBaseUrl] = useState(first.baseUrl)
  const [apiStyle, setApiStyle] = useState<CustomLlmApiStyle>(first.apiStyle)
  const [apiKey, setApiKey] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [model, setModel] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)

  const template = CUSTOM_PROVIDER_TEMPLATES.find((t) => t.key === templateKey) ?? first

  const pickTemplate = (key: string) => {
    const t = CUSTOM_PROVIDER_TEMPLATES.find((x) => x.key === key)
    if (!t) return
    setTemplateKey(t.key)
    setName(t.key === 'other' ? '' : t.name)
    setBaseUrl(t.baseUrl)
    setApiStyle(t.apiStyle)
    setModels([])
    setModel('')
    setTestResult(null)
  }

  const testConnection = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const ids = await fetchCustomLlmModels({
        route: customLlmRoute({ customBaseUrl: baseUrl, customApiStyle: apiStyle }),
        apiKey,
        ttsBaseUrl: settings.ttsBaseUrl,
      })
      setModels(ids)
      setModel((m) => m || ids[0] || '')
      setTestResult(
        ids.length > 0
          ? { ok: true, text: `Connected — ${ids.length} models found.` }
          : { ok: true, text: 'Connected, but the endpoint listed no models. Type one later.' },
      )
    } catch (e) {
      setModels([])
      setTestResult({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setTesting(false)
    }
  }

  const canAdd = name.trim() !== '' && baseUrl.trim() !== ''

  const add = () => {
    if (!canAdd) return
    setSettings((s) => addCustomProvider(s, { name, baseUrl, apiStyle, apiKey, model }).settings)
    onDone()
  }

  return (
    <div className="grid gap-4 rounded border border-neon-cyan/30 bg-void-muted/10 p-3">
      <div className="font-mono text-xs tracking-wide text-neon-cyan">ADD_PROVIDER</div>
      <div className="form-group">
        <label className="form-label">
          <span className="text-neon-purple mr-2">◇</span> TEMPLATE
        </label>
        <select
          className="form-select"
          value={templateKey}
          onChange={(e) => pickTemplate(e.target.value)}
        >
          {CUSTOM_PROVIDER_TEMPLATES.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
              {t.local ? ' (local)' : ''}
            </option>
          ))}
        </select>
        <p className="text-xs text-void-dim mt-1">
          Fills in the endpoint below. Everything stays editable, here and after adding.
        </p>
      </div>
      <div className="form-group">
        <label className="form-label">
          <span className="text-neon-purple mr-2">◇</span> NAME
        </label>
        <input
          className="cyber-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Shown in the provider list and model switcher"
        />
      </div>
      <div className="form-group">
        <label className="form-label">
          <span className="text-neon-purple mr-2">◇</span> API_FORMAT
        </label>
        <select
          className="form-select"
          value={apiStyle}
          onChange={(e) => setApiStyle(e.target.value as CustomLlmApiStyle)}
        >
          {CUSTOM_API_STYLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label} ({o.path})
            </option>
          ))}
        </select>
      </div>
      <div className="form-group">
        <label className="form-label">
          <span className="text-neon-purple mr-2">◇</span> BASE_URL
        </label>
        <input
          className="cyber-input"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://host/v1"
        />
      </div>
      <div className="form-group">
        <label className="form-label">
          <span className="text-neon-purple mr-2">◇</span> API_KEY
        </label>
        <input
          type="password"
          className="cyber-input"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={template.local ? 'Not needed for a local server' : 'Required by most clouds'}
          autoComplete="off"
        />
      </div>
      {models.length > 0 && (
        <div className="form-group">
          <label className="form-label">
            <span className="text-neon-cyan mr-2">◈</span> MODEL
          </label>
          <select className="form-select" value={model} onChange={(e) => setModel(e.target.value)}>
            {models.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </div>
      )}
      {testResult && (
        <p className={`text-xs break-words ${testResult.ok ? 'text-neon-cyan' : 'text-neon-red'}`}>
          {testResult.text}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="cyber-btn text-xs disabled:opacity-40"
          onClick={() => void testConnection()}
          disabled={testing || !baseUrl.trim()}
        >
          {testing ? 'Testing…' : 'Test connection'}
        </button>
        <button
          type="button"
          className="cyber-btn text-xs disabled:opacity-40"
          onClick={add}
          disabled={!canAdd}
        >
          Add provider
        </button>
        <button type="button" className="cyber-btn text-xs" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  )
}
