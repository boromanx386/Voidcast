import type {
  AppSettings,
  CustomLlmApiStyle,
  CustomProviderProfile,
  LlmProvider,
  LlmThinkLevel,
} from '@/lib/settings'
import { customLlmProxyBaseUrl } from '@/lib/platform'
import { customLlmRoute, getLlmProvider } from '@/lib/llmProviders'
import { ANTHROPIC_VERSION } from '@/lib/anthropicMessages'

export function cloudLlmProviderLabel(provider: LlmProvider): string {
  const p = getLlmProvider(provider)
  return p?.cloud ? p.label : 'Cloud LLM'
}

export function assertCloudLlmApiKey(provider: LlmProvider, apiKey: string): void {
  if (apiKey.trim()) return
  // A custom endpoint is often a local server that takes no key at all.
  const p = getLlmProvider(provider)
  if (p?.cloud && !p.requiresApiKey) return
  const label = cloudLlmProviderLabel(provider)
  throw new Error(
    `${label} API key is missing. Open Options → General, paste your ${label} key, and try again. ` +
      'If keys disappeared after a recent app restart, re-enter them once (a settings sync bug may have cleared them).',
  )
}

export function isOpenAiCompatibleCloudLlmProvider(provider: LlmProvider): boolean {
  return getLlmProvider(provider)?.cloud === true
}

/** Header that carries a Custom endpoint's real base URL to the local tools proxy. */
export const CUSTOM_LLM_UPSTREAM_HEADER = 'x-voidcast-upstream'

/** Port of the Claude Agent bridge in the main process (claudeAgentBridge.ts). */
const CLAUDE_AGENT_BRIDGE_URL = /^https?:\/\/(127\.0\.0\.1|localhost):8799(\/|$)/i

/**
 * True for a Custom endpoint that is the local Claude Agent bridge. Its SDK session keeps
 * the whole conversation itself and takes only the newest message from each request.
 */
export function isClaudeAgentBridgeUrl(url: string | undefined): boolean {
  return CLAUDE_AGENT_BRIDGE_URL.test((url ?? '').trim())
}

/** Header that tells the Claude Agent bridge which chat a request belongs to. */
export const CLAUDE_AGENT_BRIDGE_CHAT_HEADER = 'x-bridge-chat'

/** Where a Custom provider request really goes, and which wire format it speaks. */
export type CustomLlmRoute = {
  upstream: string
  apiStyle: CustomLlmApiStyle
}

export { customLlmRoute }

/**
 * Model ids a Custom endpoint lists on `GET {base}/models`. OpenAI, Anthropic and the local
 * servers (LM Studio, vLLM, llama.cpp, Ollama's /v1) all answer `{ data: [{ id }] }`; only the
 * auth header differs, and Anthropic wants a version header too.
 */
export async function fetchCustomLlmModels(opts: {
  route: CustomLlmRoute
  apiKey: string
  ttsBaseUrl?: string
  signal?: AbortSignal
}): Promise<string[]> {
  assertCustomLlmRoute(opts.route)
  const headers: Record<string, string> = { [CUSTOM_LLM_UPSTREAM_HEADER]: opts.route.upstream }
  const key = opts.apiKey.trim()
  if (opts.route.apiStyle === 'messages') {
    headers['anthropic-version'] = ANTHROPIC_VERSION
    if (key) headers['x-api-key'] = key
  } else if (key) {
    headers.Authorization = `Bearer ${key}`
  }
  const res = await fetch(`${customLlmProxyBaseUrl(opts.ttsBaseUrl)}/models`, {
    headers,
    signal: opts.signal,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    // llama.cpp, LM Studio, vLLM and most others serve under /v1, which is easy to leave off.
    const hint =
      res.status === 404 && !/\/v\d+$/i.test(opts.route.upstream)
        ? ' — most servers want the base URL to end in /v1'
        : ''
    throw new Error(`GET /models ${res.status}: ${text.slice(0, 300) || res.statusText}${hint}`)
  }
  const body = (await res.json()) as {
    data?: Array<{ id?: unknown }>
    models?: Array<{ id?: unknown }>
  }
  const list = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : []
  const ids = list
    .map((m) => (typeof m?.id === 'string' ? m.id.trim() : ''))
    .filter((id): id is string => Boolean(id))
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b))
}

/** A clear error before any request when Custom has no endpoint to send it to. */
export function assertCustomLlmRoute(route: CustomLlmRoute): void {
  if (/^https?:\/\/[^/]/i.test(route.upstream)) return
  throw new Error(
    'Custom provider has no base URL. Open Options → Agent, set the endpoint (for example https://api.openai.com/v1 or http://localhost:1234/v1), and try again.',
  )
}

export type CloudLlmChatConfig = {
  baseUrl: string
  apiKey: string
  model: string
  thinkLevel?: LlmThinkLevel
  /** OpenRouter provider slug lock (provider.only, no fallbacks). */
  providerOnly?: string
  /** Set for the Custom provider: `baseUrl` is then the local proxy root. */
  custom?: CustomLlmRoute
}

export type CloudLlmSettingsSlice = {
  openrouterBaseUrl: string
  openrouterApiKey: string
  openrouterModel: string
  openrouterProviderOnly?: string
  nvidiaBaseUrl?: string
  nvidiaApiKey?: string
  nvidiaModel?: string
  deepseekBaseUrl?: string
  deepseekApiKey?: string
  deepseekModel?: string
  /** Whole settings: the active profile is used. */
  customProviders?: CustomProviderProfile[]
  activeCustomProviderId?: string
  /** Narrow slices without profiles carry the active Custom endpoint flat. */
  customBaseUrl?: string
  customApiKey?: string
  customModel?: string
  customApiStyle?: CustomLlmApiStyle
  opencodeGoBaseUrl?: string
  opencodeGoApiKey?: string
  opencodeGoModel?: string
  /** Used to reach local TTS reverse proxy for OpenCode Go (no CORS on upstream). */
  ttsBaseUrl?: string
  llmThinkLevel?: LlmThinkLevel
}

export function resolveCloudLlmChatConfig(
  settings: Pick<AppSettings, 'llmProvider'> & CloudLlmSettingsSlice,
): CloudLlmChatConfig | null {
  return resolveCloudLlmChatConfigForProvider(settings.llmProvider, settings)
}

export function resolveCloudLlmChatConfigForProvider(
  provider: LlmProvider,
  settings: CloudLlmSettingsSlice,
  modelOverride?: string,
): CloudLlmChatConfig | null {
  return getLlmProvider(provider)?.chatConfig(settings, modelOverride) ?? null
}
