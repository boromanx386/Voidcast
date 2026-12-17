import { openRouterCost, type OpenRouterCostFields } from '@/lib/openrouterCost'
import type {
  OllamaApiMessage,
  OllamaChatUsage,
  OllamaModelOptions,
  OllamaToolCall,
} from './ollama'
import { logPromptCache, parseRetryAfterSeconds } from './ollama'
import {
  assertCloudLlmApiKey,
  assertCustomLlmRoute,
  CLAUDE_AGENT_BRIDGE_CHAT_HEADER,
  CUSTOM_LLM_UPSTREAM_HEADER,
  isClaudeAgentBridgeUrl,
  type CustomLlmRoute,
} from '@/lib/cloudLlm'
import { isElectron } from './platform'
import { normalizeBaseUrl, standardThinkLevel, type LlmThinkLevel } from './settings'
import type { CloudLlmApiStyle } from './cloudLlmPresets'
import { openCodeGoApiStyle, rememberOpenCodeGoApiStyle } from './cloudLlmPresets'
import { imageDetailForPrompt, resolveSendableImageMime, toDataImageUri } from './imageMime'
import {
  anthropicMaxTokensFallback,
  anthropicMessagesHeaders,
  applyAnthropicStreamEvent,
  buildAnthropicMessagesBody,
  createAnthropicStreamState,
} from './anthropicMessages'
import {
  applyResponsesStreamEvent,
  buildResponsesBody,
  createResponsesStreamState,
  responsesHeaders,
  responsesMaxTokensFallback,
} from './openResponses'

/** `detail` hint on an image part; servers that do not know the field ignore it. */
export type OpenRouterImageDetail = 'low' | 'high' | 'auto'

export type OpenRouterContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: OpenRouterImageDetail } }

export type OpenRouterMessage =
  | { role: 'system' | 'assistant'; content: string }
  | { role: 'user'; content: string | OpenRouterContentPart[] }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: OpenRouterToolCall[]
      /** Replay for reasoning models (OpenRouter / upstream). */
      reasoning?: string | null
      /** Provider-native reasoning replayed within the same turn; never sent as-is. */
      reasoning_items?: ProviderReasoningItem[]
    }
  // Parts only for image_recall: pixels ride in the tool result, not a mid-turn user message.
  | { role: 'tool'; content: string | OpenRouterContentPart[]; tool_call_id: string; name?: string }

/**
 * Reasoning the provider accepts back only in its own signed or encrypted form. Each
 * converter emits only its own format: OpenCode Go can switch protocol inside one turn.
 */
export type ProviderReasoningItem =
  | {
      format: 'anthropic'
      block:
        | { type: 'thinking'; thinking: string; signature: string }
        | { type: 'redacted_thinking'; data: string }
    }
  | { format: 'responses'; item: Record<string, unknown> }

export type OpenRouterToolCall = {
  id: string
  type: 'function'
  index?: number
  function: {
    name: string
    arguments: string
  }
}

export type OpenRouterUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  /** OpenAI/DeepSeek/Anthropic-via-OR cache detail. */
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
  /** DeepSeek-native cache fields (passthrough). */
  prompt_cache_hit_tokens?: number
  prompt_cache_miss_tokens?: number
  /** OpenRouter-reported USD saved by cache hits for this request. */
  cache_discount?: number
} & OpenRouterCostFields

export type StreamOpenRouterChatParams = {
  baseUrl: string
  apiKey: string
  model: string
  messages: OpenRouterMessage[]
  signal?: AbortSignal
  onDelta: (fullText: string) => void
  /** Some models stream `delta.reasoning` (or `reasoning_content`) alongside content. */
  onThinkingDelta?: (fullReasoning: string) => void
  modelOptions?: OllamaModelOptions
  tools?: unknown
  /** DeepSeek thinking mode; ignored for other providers. */
  thinkLevel?: LlmThinkLevel
  /** OpenRouter provider slug; when set, routes only to that provider (no fallbacks). */
  providerOnly?: string
  /** Stable per-chat id: OpenCode Go `x-opencode-session`, and OpenRouter `session_id` sticky-routing key. */
  opencodeSessionId?: string
  /**
   * Chat id for the Claude Agent bridge, which keys its SDK session by chat and system prompt.
   * Set only for the chat's own turns: a side request such as compression has one fixed system
   * prompt, so with the chat id every compression would resume the previous one's transcript.
   */
  bridgeChat?: string
  /** Output cap for Anthropic `/messages` models; defaults to ANTHROPIC_DEFAULT_MAX_TOKENS. */
  maxTokens?: number
  /**
   * Custom provider: `baseUrl` is the local proxy root, this names the real endpoint and the
   * wire format the user picked. Unlike OpenCode Go there is no probing between formats: a
   * user-typed server answers an unsupported path with anything from 404 to a hang.
   */
  custom?: CustomLlmRoute
}

/** Label in errors and logs, and the provider whose key rules apply, for the non-chat paths. */
function altPathIdentity(options: StreamOpenRouterChatParams): {
  label: string
  provider: 'custom' | 'opencode-go'
} {
  return options.custom
    ? { label: 'Custom', provider: 'custom' }
    : { label: 'OpenCode Go', provider: 'opencode-go' }
}

/** Upstream header for a Custom request; nothing for every other provider. */
function customUpstreamHeaders(options: StreamOpenRouterChatParams): Record<string, string> {
  if (!options.custom) return {}
  const headers: Record<string, string> = { [CUSTOM_LLM_UPSTREAM_HEADER]: options.custom.upstream }
  // Only the local bridge gets the chat id: it keys SDK sessions by it, so two chats that
  // open with the same message never resume each other. Other Custom servers never see it.
  const chat = options.bridgeChat?.trim()
  if (chat && isClaudeAgentBridgeUrl(options.custom.upstream)) {
    headers[CLAUDE_AGENT_BRIDGE_CHAT_HEADER] = chat.slice(0, 256)
  }
  return headers
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504])
const MAX_RETRIES_PER_MODEL = 3

/** Build OpenRouter `provider` body when a slug is configured. */
export function openRouterProviderRoutingBody(
  providerOnly: string | undefined,
): { only: string[]; allow_fallbacks: false } | undefined {
  const slug = (providerOnly || '').trim()
  if (!slug) return undefined
  return { only: [slug], allow_fallbacks: false }
}

// ── Model endpoints (providers) ─────────────────────────────────────────

export type OpenRouterModelEndpoint = {
  /** Provider slug, e.g. "anthropic", "openai", "deepinfra". */
  tag: string
  provider_name: string
  name: string
  context_length: number
  max_completion_tokens?: number
  pricing?: {
    prompt?: string
    completion?: string
    /** Price of a cached prompt token (cache hit). */
    input_cache_read?: string
    request?: string
    image?: string
  }
  uptime_last_30m?: number
  status?: number
  /** e.g. "fp8", "fp4", "bf16"; "unknown" when the host does not say. */
  quantization?: string
}

/**
 * Per-token USD price string → dollars per million tokens for the LIST ALL table.
 * Cache-hit prices are often fractions of a cent, so small values keep two significant
 * digits instead of rounding to 0.00.
 */
export function formatPricePerMillion(perToken: string | undefined): string {
  // toPrecision(6) drops float noise: 1e-7 * 1e6 is 0.09999999999999999, not 0.1.
  const n = Number((Number(perToken) * 1e6).toPrecision(6))
  if (!perToken || !Number.isFinite(n)) return '—'
  if (n === 0) return '0'
  return n >= 0.1 ? n.toFixed(2) : String(Number(n.toPrecision(2)))
}

/** Provider name plus the tag's variant ("deepinfra/fp8/flex" → "fp8/flex"), which tells same-name rows apart. */
export function endpointVariant(tag: string): string {
  const slash = tag.indexOf('/')
  return slash < 0 ? '' : tag.slice(slash + 1)
}

/** Quantization for display; hosts that do not report one show a dash. */
export function endpointQuant(quantization: string | undefined): string {
  const q = (quantization || '').trim()
  return !q || q === 'unknown' ? '—' : q
}

export type OpenRouterModelEndpointsResult = {
  id: string
  name: string
  endpoints: OpenRouterModelEndpoint[]
  /** e.g. ['text', 'image']; null when OpenRouter does not say (routers like openrouter/free). */
  inputModalities: string[] | null
}

/**
 * GET /api/v1/models/{author}/{slug}/endpoints — list every provider that
 * serves the model. Works from the desktop app (direct) and from the LAN
 * web client (through the TTS-server OpenRouter proxy, key stays server-side).
 */
export async function fetchOpenRouterModelEndpoints(options: {
  model: string
  baseUrl?: string
  apiKey?: string
  signal?: AbortSignal
}): Promise<OpenRouterModelEndpointsResult> {
  const model = (options.model || '').trim()
  if (!model) throw new Error('No OpenRouter model selected')
  const [author, ...rest] = model.split('/')
  const slug = rest.join('/')
  if (!author || !slug) throw new Error(`Invalid model id: ${model}`)

  const baseUrl = normalizeBaseUrl(options.baseUrl || 'https://openrouter.ai/api/v1')

  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if ((options.apiKey || '').trim()) {
    headers.Authorization = `Bearer ${(options.apiKey || '').trim()}`
  }

  const url = `${baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`
  const res = await fetch(url, { method: 'GET', headers, signal: options.signal })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`OpenRouter endpoints ${res.status}: ${errText || res.statusText}`)
  }

  const json = (await res.json()) as {
    data?: {
      id?: string
      name?: string
      endpoints?: OpenRouterModelEndpoint[]
      architecture?: { input_modalities?: unknown }
    }
  }
  const data = json.data ?? {}
  const modalities = data.architecture?.input_modalities
  return {
    id: data.id || model,
    name: data.name || model,
    endpoints: Array.isArray(data.endpoints) ? data.endpoints : [],
    inputModalities: Array.isArray(modalities)
      ? modalities.filter((m): m is string => typeof m === 'string')
      : null,
  }
}

function compactOpenRouterOptions(
  o: OllamaModelOptions | undefined,
): Record<string, number> | undefined {
  if (!o) return undefined
  const out: Record<string, number> = {}
  if (o.temperature !== undefined) out.temperature = o.temperature
  if (o.top_p !== undefined) out.top_p = o.top_p
  if (Object.keys(out).length === 0) return undefined
  return out
}

function mergeToolCallDeltas(
  acc: OpenRouterToolCall[],
  incoming: OpenRouterToolCall[] | undefined,
): void {
  if (!incoming?.length) return
  for (const delta of incoming) {
    const idx = typeof delta.index === 'number' ? delta.index : Math.max(0, acc.length - 1)
    while (acc.length <= idx) {
      acc.push({
        id: '',
        type: 'function',
        index: acc.length,
        function: { name: '', arguments: '' },
      })
    }
    const cur = acc[idx]
    if (delta.id) cur.id = delta.id
    cur.type = 'function'
    if (typeof delta.index === 'number') cur.index = delta.index
    if (delta.function?.name) cur.function.name = delta.function.name
    if (delta.function?.arguments != null) {
      cur.function.arguments =
        (typeof cur.function.arguments === 'string' ? cur.function.arguments : '') +
        String(delta.function.arguments)
    }
  }
}

export function mapOpenRouterUsageToOllama(
  usage: OpenRouterUsage | undefined,
): OllamaChatUsage | undefined {
  if (!usage) return undefined
  const prompt = usage.prompt_tokens
  const completion = usage.completion_tokens
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens
  if (prompt === undefined && completion === undefined && cached === undefined) return undefined
  return {
    prompt_eval_count: typeof prompt === 'number' ? prompt : undefined,
    cached_prompt_tokens: typeof cached === 'number' ? cached : undefined,
    eval_count: typeof completion === 'number' ? completion : undefined,
  }
}

/** Only for OpenRouter itself: another host's `cost` field may not be a price in USD. */
function withOpenRouterCost(
  mapped: OllamaChatUsage | undefined,
  raw: OpenRouterUsage | undefined,
): OllamaChatUsage | undefined {
  const costUsd = openRouterCost(raw)
  return costUsd === undefined ? mapped : { ...mapped, cost_usd: costUsd }
}

/** Exact hostname match; a substring test would also accept e.g. `evil.com/?api.openai.com`. */
function hasHost(url: string, host: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === host
  } catch {
    return false
  }
}

function normalizeNvidiaBaseUrl(root: string): string {
  if (!hasHost(root, 'integrate.api.nvidia.com')) return root
  const withoutEndpoint = root.replace(/\/chat\/completions\/?$/i, '')
  return /\/v1(?:\/|$)/.test(withoutEndpoint) ? withoutEndpoint : `${withoutEndpoint}/v1`
}

function isDeepSeekApi(baseUrl: string): boolean {
  const root = normalizeBaseUrl(baseUrl)
  return hasHost(root, 'api.deepseek.com') || root.includes('/api/deepseek')
}

function isOpenCodeGoApi(baseUrl: string): boolean {
  const root = normalizeBaseUrl(baseUrl)
  return root.includes('opencode.ai/zen/go') || root.includes('/api/opencode-go')
}

/**
 * OpenCode Go (DeepSeek / Kimi / etc.) expects OpenAI-compatible payloads but:
 * - use `reasoning_content` (not OpenRouter-style `reasoning`)
 * - after a tool call, that assistant turn's reasoning MUST be echoed back
 *   or upstream returns 400 (see DeepSeek/Kimi thinking + tools via zen/go).
 * Docs: https://opencode.ai/docs/go
 */
function sanitizeMessagesForOpenCodeGo(
  messages: OpenRouterMessage[],
  /** The Messages and Responses converters read `reasoning_items`; a chat body must not carry it. */
  keepReasoningItems = false,
): OpenRouterMessage[] {
  type WireAssistant = {
    role: 'assistant'
    content: string | null
    tool_calls?: OpenRouterToolCall[]
    reasoning_content?: string
    reasoning_items?: ProviderReasoningItem[]
  }

  const needsReasoningEcho = messages.some((m) => {
    if (m.role !== 'assistant') return false
    const raw = m as {
      reasoning?: string | null
      reasoning_content?: string | null
      tool_calls?: OpenRouterToolCall[]
    }
    return Boolean(raw.tool_calls?.length || raw.reasoning?.trim() || raw.reasoning_content?.trim())
  })

  return messages.map((m) => {
    if (m.role === 'tool') {
      return {
        role: 'tool',
        content: m.content,
        tool_call_id: m.tool_call_id,
      }
    }
    if (m.role !== 'assistant') return m

    const raw = m as {
      role: 'assistant'
      content: string | null
      tool_calls?: OpenRouterToolCall[]
      reasoning?: string | null
      reasoning_content?: string | null
      reasoning_items?: ProviderReasoningItem[]
    }
    const toolCalls = raw.tool_calls
      ?.filter((tc) => Boolean(tc.function?.name))
      .map((tc, idx) => ({
        id: tc.id || `tool_call_${idx + 1}`,
        type: 'function' as const,
        function: {
          name: tc.function.name,
          arguments:
            typeof tc.function.arguments === 'string'
              ? tc.function.arguments
              : JSON.stringify(tc.function.arguments ?? {}),
        },
      }))
    const hasTools = Boolean(toolCalls?.length)
    const content =
      hasTools && (raw.content == null || String(raw.content).trim() === '')
        ? null
        : (raw.content ?? '')
    const reasoningText =
      (typeof raw.reasoning_content === 'string' && raw.reasoning_content) ||
      (typeof raw.reasoning === 'string' && raw.reasoning) ||
      ''
    const out: WireAssistant = {
      role: 'assistant',
      content,
      ...(hasTools ? { tool_calls: toolCalls } : {}),
    }
    // Never send OpenRouter `reasoning`; echo DeepSeek/Kimi `reasoning_content`.
    if (needsReasoningEcho || reasoningText.trim()) {
      out.reasoning_content = reasoningText
    }
    if (keepReasoningItems && raw.reasoning_items?.length) {
      out.reasoning_items = raw.reasoning_items
    }
    return out as OpenRouterMessage
  })
}

/** Chat Completions has no field for provider-native reasoning, so it never goes on that wire. */
export function stripReasoningItems(messages: OpenRouterMessage[]): OpenRouterMessage[] {
  return messages.map((m) => {
    if (m.role !== 'assistant' || !('reasoning_items' in m) || !m.reasoning_items) return m
    const { reasoning_items: _drop, ...rest } = m
    return rest
  })
}

/**
 * Images NVIDIA accepts in one request, history included. Measured on qwen4-35b-a3b: four pass,
 * a fifth gets the same misleading 422 as below. Some models there allow eight; four fits all.
 */
export const NVIDIA_MAX_IMAGES = 4

/** Keeps the newest images; an older one becomes a note telling the model how to see it again. */
function capImageParts(messages: OpenRouterMessage[], max: number): OpenRouterMessage[] {
  const count = messages.reduce(
    (n, m) =>
      n + (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url').length : 0),
    0,
  )
  let drop = count - max
  if (drop <= 0) return messages
  return messages.map((m) => {
    if (drop <= 0 || !Array.isArray(m.content)) return m
    const content = m.content.map((p) => {
      if (p.type !== 'image_url' || drop <= 0) return p
      drop--
      return {
        type: 'text' as const,
        text: `[Older image left out: this provider accepts ${max} images per request. Call image_recall if you need to see it again.]`,
      }
    })
    return { ...m, content } as OpenRouterMessage
  })
}

/**
 * NVIDIA's hosted API refuses assistant / tool messages with keys outside the OpenAI schema,
 * and reports it as 422 "input rejected by content safety screening". So no `name` on tool
 * results, and reasoning goes back as `reasoning_content`, the key NVIDIA knows.
 */
export function sanitizeMessagesForNvidia(messages: OpenRouterMessage[]): OpenRouterMessage[] {
  return capImageParts(messages, NVIDIA_MAX_IMAGES).map((m) => {
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content }
    }
    if (m.role !== 'assistant') return m
    const toolCalls = 'tool_calls' in m ? m.tool_calls : undefined
    const reasoning = 'reasoning' in m ? m.reasoning?.trim() : ''
    return {
      role: 'assistant',
      content: m.content,
      ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
      ...(reasoning ? { reasoning_content: reasoning } : {}),
    } as OpenRouterMessage
  })
}

function apiLabelForBaseUrl(baseUrl: string): string {
  if (isDeepSeekApi(baseUrl)) return 'DeepSeek'
  if (hasHost(baseUrl, 'integrate.api.nvidia.com') || baseUrl.includes('/api/nvidia'))
    return 'NVIDIA'
  if (isOpenCodeGoApi(baseUrl)) return 'OpenCode Go'
  return 'OpenRouter'
}

function applyDeepSeekThinkingBody(
  body: Record<string, unknown>,
  thinkLevel: LlmThinkLevel | undefined,
): void {
  if (!thinkLevel || thinkLevel === 'off') {
    body.thinking = { type: 'disabled' }
    return
  }
  body.thinking = { type: 'enabled' }
  const effort = thinkLevel === 'on' ? 'medium' : thinkLevel
  if (effort === 'low' || effort === 'medium' || effort === 'high') {
    body.reasoning_effort = effort
  }
}

/**
 * GPT-5.x on Chat Completions rejects function tools unless reasoning_effort is
 * explicitly 'none' (default reasoning is on). Tool agent loop must force none.
 */
function applyOpenAiReasoningBody(
  body: Record<string, unknown>,
  thinkLevel: LlmThinkLevel | undefined,
  hasTools: boolean,
): void {
  if (hasTools) {
    body.reasoning_effort = 'none'
    return
  }
  if (!thinkLevel || thinkLevel === 'off') {
    body.reasoning_effort = 'none'
    return
  }
  const effort = thinkLevel === 'on' ? 'medium' : thinkLevel
  if (effort === 'low' || effort === 'medium' || effort === 'high') {
    body.reasoning_effort = effort
  }
}

/**
 * Reasoning effort for a Custom Chat Completions request. OpenAI itself needs its own rule
 * (see applyOpenAiReasoningBody); any other server gets `reasoning_effort` only when the user
 * asked for a level, since strict servers reject fields they do not know.
 */
function applyCustomReasoningBody(
  body: Record<string, unknown>,
  options: StreamOpenRouterChatParams,
): void {
  if (options.custom && hasHost(options.custom.upstream, 'api.openai.com')) {
    applyOpenAiReasoningBody(body, options.thinkLevel, options.tools !== undefined)
    return
  }
  if (options.thinkLevel === 'off') {
    // Saying nothing leaves a local thinking model on its default, which is thinking.
    // `reasoning_effort: none` is the OpenAI-style switch (Basalt, Groq); the template kwarg
    // is what llama.cpp and vLLM honor for Qwen-style templates. A server that rejects
    // either gets the request again without them (see THINKING_REJECTED).
    body.reasoning_effort = 'none'
    body.chat_template_kwargs = { enable_thinking: false }
    return
  }
  const effort = options.thinkLevel === 'on' ? 'medium' : options.thinkLevel
  if (effort === 'low' || effort === 'medium' || effort === 'high') body.reasoning_effort = effort
}

/**
 * OpenRouter's normalized `reasoning` object. Without it every model runs on its own
 * default, so the think level did nothing there. `on` is `enabled: true` (medium).
 */
export function openRouterReasoningBody(
  thinkLevel: LlmThinkLevel | undefined,
): Record<string, unknown> | undefined {
  if (!thinkLevel) return undefined
  if (thinkLevel === 'off') return { effort: 'none' }
  if (thinkLevel === 'on') return { enabled: true }
  return { effort: thinkLevel }
}

/**
 * Upstreams (base URL + model) that answered 400 to the thinking fields this app adds: a model
 * whose reasoning is mandatory, or a strict server that does not know the field. They get the
 * request without those fields for the rest of the app run instead of failing every turn.
 */
const THINKING_REJECTED = new Set<string>()
const THINKING_REJECTION_RE = /reason|effort|thinking|chat_template/i

/**
 * Responses upstreams that refused `include: ['reasoning.encrypted_content']` or a replayed
 * reasoning item. They run as before: reasoning is not carried between rounds.
 */
const ENCRYPTED_REASONING_REJECTED = new Set<string>()
const ENCRYPTED_REASONING_REJECTION_RE = /include|encrypted/i

function withoutEncryptedReasoning(body: Record<string, unknown>): Record<string, unknown> {
  const next = { ...body }
  delete next.include
  if (Array.isArray(next.input)) {
    next.input = next.input.filter((it) => (it as { type?: unknown })?.type !== 'reasoning')
  }
  return next
}

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function throwAbortError(): never {
  throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
}

async function fetchWithHardAbort(
  input: RequestInfo | URL,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  if (!signal) return fetch(input, init)
  if (signal.aborted) throwAbortError()
  return await new Promise<Response>((resolve, reject) => {
    const onAbort = () => {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    fetch(input, init)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** Caps a provider-requested wait so one retry never stalls a turn for minutes. */
const MAX_RETRY_AFTER_SECONDS = 30

async function parseOpenRouterError(res: Response): Promise<{
  text: string
  retryAfterSeconds?: number
}> {
  const txt = await res.text().catch(() => '')
  let fromBody: number | undefined
  try {
    const parsed = JSON.parse(txt) as {
      error?: { metadata?: { retry_after_seconds?: number } }
    }
    fromBody = parsed?.error?.metadata?.retry_after_seconds
  } catch {
    // Non-JSON body; the header and message hint below still apply.
  }
  // OpenRouter puts the wait in metadata; others use the header, and OpenCode Go
  // only writes it into the message text ("retry shortly (after 13 s)").
  const fromMessage = /\bafter\s+(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?)?)?\b/i.exec(txt)?.[1]
  const candidates = [
    fromBody,
    parseRetryAfterSeconds(res.headers.get('retry-after')),
    fromMessage ? Number(fromMessage) : undefined,
  ]
  const retryAfterSeconds = candidates.find(
    (s): s is number => typeof s === 'number' && Number.isFinite(s) && s > 0,
  )
  return {
    text: txt,
    retryAfterSeconds:
      retryAfterSeconds === undefined
        ? undefined
        : Math.min(retryAfterSeconds, MAX_RETRY_AFTER_SECONDS),
  }
}

/**
 * POST with hard abort and bounded retry on transient statuses (429/502/503/504),
 * mirroring the streaming path. Returns the last Response (ok or not) plus the last
 * upstream error text. The body is not read on success, so the caller can consume it.
 */
export async function postJsonWithRetry(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<{ res: Response; errorText: string }> {
  let res: Response | null = null
  let errorText = ''
  for (let attempt = 0; attempt < MAX_RETRIES_PER_MODEL; attempt++) {
    res = await fetchWithHardAbort(url, init, signal)
    if (res.ok) return { res, errorText: '' }
    const err = await parseOpenRouterError(res)
    errorText = err.text || res.statusText
    if (!RETRYABLE_STATUS.has(res.status)) return { res, errorText }
    if (attempt >= MAX_RETRIES_PER_MODEL - 1) break
    const retrySec =
      typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
        ? err.retryAfterSeconds
        : 2 ** attempt
    await sleepMs(retrySec * 1000, signal)
  }
  if (!res) throw new Error('Request failed')
  return { res, errorText }
}

export function ollamaMessagesToOpenRouter(messages: OllamaApiMessage[]): OpenRouterMessage[] {
  const out: OpenRouterMessage[] = []
  for (const m of messages) {
    if (m.role === 'native') {
      // A replayed earlier turn: already in this wire shape, and must stay byte-identical.
      out.push(...m.messages)
      continue
    }
    if (m.role === 'tool') {
      out.push({
        role: 'tool',
        content: m.content,
        tool_call_id: m.tool_name || 'tool_call_unknown',
        name: m.tool_name,
      })
      continue
    }
    if (m.role === 'assistant') {
      const toolCalls: OpenRouterToolCall[] | undefined = m.tool_calls?.length
        ? m.tool_calls
            .filter(
              (t): t is OllamaToolCall & { function: NonNullable<OllamaToolCall['function']> } =>
                Boolean(t.function?.name),
            )
            .map((t, idx) => ({
              id: t.id || `tool_call_${idx + 1}`,
              type: 'function',
              index: t.index ?? idx,
              function: {
                name: t.function!.name!,
                arguments:
                  typeof t.function!.arguments === 'string'
                    ? t.function!.arguments
                    : JSON.stringify(t.function!.arguments ?? {}),
              },
            }))
        : undefined
      const reasoning =
        'thinking' in m && typeof (m as { thinking?: string }).thinking === 'string'
          ? (m as { thinking?: string }).thinking?.trim() || undefined
          : undefined
      out.push({
        role: 'assistant',
        content: m.content ?? '',
        ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
        ...(reasoning ? { reasoning } : {}),
      })
      continue
    }
    if (m.role === 'user' && m.images?.length) {
      // Images first, then the text: Anthropic documents better results in that order, and a
      // label per image keeps multi-image requests unambiguous. The same part shape travels on
      // to the Responses and Anthropic converters, so the ordering is set once, here.
      const detail = imageDetailForPrompt(typeof m.content === 'string' ? m.content : '')
      const parts: OpenRouterContentPart[] = []
      const labelled = m.images.length > 1
      m.images.forEach((img, i) => {
        const part = toImagePartOrNote(img, detail)
        if (labelled && part.type === 'image_url') {
          parts.push({ type: 'text', text: `Image ${i + 1}:` })
        }
        parts.push(part)
      })
      if (typeof m.content === 'string' && m.content.trim()) {
        parts.push({ type: 'text', text: m.content })
      }
      out.push({ role: 'user', content: parts })
      continue
    }
    out.push({ role: m.role, content: m.content })
  }
  return out
}

/**
 * Build one `image_url` part — or a text note when the payload is a format no hosted vision API
 * accepts (HEIC, TIFF, SVG, …). Without the note the whole request dies as a provider 400 that
 * never says which attachment was the problem.
 */
function toImagePartOrNote(img: string, detail?: OpenRouterImageDetail): OpenRouterContentPart {
  const raw = (img || '').trim()
  if (!raw) return { type: 'text', text: '[image omitted: empty payload]' }
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    return { type: 'image_url', image_url: { url: raw, ...(detail ? { detail } : {}) } }
  }
  const isDataUri = raw.startsWith('data:')
  const sep = raw.indexOf(';')
  const base64 = isDataUri ? raw.slice(raw.indexOf(',') + 1) : raw
  const declared = isDataUri && sep > 5 ? raw.slice(5, sep) : ''
  if (!resolveSendableImageMime(base64, declared)) {
    return {
      type: 'text',
      text: '[image omitted: this format is not supported by vision models — convert it to PNG, JPEG or WebP and attach it again]',
    }
  }
  return {
    type: 'image_url',
    image_url: { url: toDataImageUri(raw), ...(detail ? { detail } : {}) },
  }
}

function pickReasoningDelta(d: unknown): string {
  if (!d || typeof d !== 'object') return ''
  const o = d as Record<string, unknown>
  const r = o.reasoning
  if (typeof r === 'string') return r
  const rc = o.reasoning_content
  if (typeof rc === 'string') return rc
  return ''
}

/**
 * Anthropic Messages path (`{base}/messages`, SSE). Reached for OpenCode Go models that
 * `openCodeGoApiStyle` lists as `anthropic-messages`, and for a Custom endpoint set to Messages.
 */
async function streamAnthropicMessages(
  options: StreamOpenRouterChatParams,
  root: string,
): Promise<{
  content: string
  reasoning: string
  tool_calls: OpenRouterToolCall[]
  /** Signed / encrypted reasoning to replay next round (Messages and Responses only). */
  reasoning_items?: ProviderReasoningItem[]
  usage?: OllamaChatUsage
}> {
  const who = altPathIdentity(options)
  assertCloudLlmApiKey(who.provider, options.apiKey)
  const messages = sanitizeMessagesForOpenCodeGo(options.messages, true)
  let body: Record<string, unknown> = buildAnthropicMessagesBody({
    model: options.model,
    messages,
    tools: options.tools,
    thinkLevel: options.thinkLevel,
    maxTokens: options.maxTokens,
  })
  const headers = {
    ...anthropicMessagesHeaders({
      apiKey: options.apiKey,
      sessionId: options.custom ? undefined : options.opencodeSessionId,
      sendAuth: true,
    }),
    ...customUpstreamHeaders(options),
  }

  let res: Response | null = null
  let lastErr = ''
  // Models with a lower hard output cap reject max_tokens with 400. Walk the
  // ladder in ANTHROPIC_MAX_TOKENS_FALLBACKS (16384 -> 8192 -> 4096) instead of
  // failing the whole turn; a non-max-token 400 still throws immediately.
  let fallbackIdx = 0
  for (let attempt = 0; attempt < MAX_RETRIES_PER_MODEL; attempt++) {
    res = await fetchWithHardAbort(
      `${root}/messages`,
      {
        method: 'POST',
        headers,
        signal: options.signal,
        body: JSON.stringify(body),
      },
      options.signal,
    )
    if (res.ok) break
    const err = await parseOpenRouterError(res)
    lastErr = `${who.label} /messages ${res.status}: ${err.text || res.statusText}`
    const currentMax = typeof body.max_tokens === 'number' ? body.max_tokens : 0
    const fallbackMax = anthropicMaxTokensFallback(
      res.status,
      err.text || '',
      currentMax,
      fallbackIdx,
    )
    if (fallbackMax !== null) {
      body = { ...body, max_tokens: fallbackMax }
      fallbackIdx++
      continue
    }
    if (!RETRYABLE_STATUS.has(res.status)) throw new Error(lastErr)
    if (attempt >= MAX_RETRIES_PER_MODEL - 1) break
    const retrySec =
      typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
        ? err.retryAfterSeconds
        : 2 ** attempt
    await sleepMs(retrySec * 1000, options.signal)
  }
  if (!res || !res.ok) throw new Error(lastErr || `${who.label} /messages request failed`)
  if (!res.body) throw new Error('No response body')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const state = createAnthropicStreamState()
  let buffer = ''

  const handleLine = (raw: string) => {
    const line = raw.trim()
    if (!line.startsWith('data:')) return
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') return
    let obj: unknown
    try {
      obj = JSON.parse(payload)
    } catch {
      return
    }
    const { textChanged, reasoningChanged } = applyAnthropicStreamEvent(state, obj)
    if (reasoningChanged) options.onThinkingDelta?.(state.reasoning)
    if (textChanged) options.onDelta(state.text)
  }

  while (true) {
    if (options.signal?.aborted) throwAbortError()
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const raw of parts) handleLine(raw)
  }
  if (buffer) handleLine(buffer)

  const toolCalls = state.toolCalls.filter((t) => Boolean(t.function.name))
  // An empty assistant turn (no text, no tool call) must never end a turn silently:
  // it looks like the agent "stopped" with no explanation. Surface why.
  if (!state.text.trim() && toolCalls.length === 0) {
    const reason = state.stopReason ? ` (stop_reason: ${state.stopReason})` : ''
    const hint =
      state.stopReason === 'max_tokens'
        ? ' The output token budget was exhausted before any text or tool call — raise max tokens or lower thinking effort.'
        : ' The model returned neither text nor a tool call.'
    throw new Error(`${who.label} /messages returned an empty assistant turn${reason}.${hint}`)
  }

  return {
    content: state.text,
    reasoning: state.reasoning,
    ...(state.reasoningItems.length ? { reasoning_items: state.reasoningItems } : {}),
    tool_calls: toolCalls,
    usage: logPromptCache(mapOpenRouterUsageToOllama(state.usage), options.messages),
  }
}

/**
 * OpenAI Responses API path (`{base}/responses`, SSE). Reached for OpenCode Go models that
 * `openCodeGoApiStyle` marks `opencode-responses`, and for a Custom endpoint set to Responses.
 */
async function streamOpenCodeResponses(
  options: StreamOpenRouterChatParams,
  root: string,
): Promise<{
  content: string
  reasoning: string
  tool_calls: OpenRouterToolCall[]
  /** Signed / encrypted reasoning to replay next round (Messages and Responses only). */
  reasoning_items?: ProviderReasoningItem[]
  usage?: OllamaChatUsage
}> {
  const who = altPathIdentity(options)
  assertCloudLlmApiKey(who.provider, options.apiKey)
  const messages = sanitizeMessagesForOpenCodeGo(options.messages, true)
  let body: Record<string, unknown> = buildResponsesBody({
    model: options.model,
    messages,
    tools: options.tools,
    thinkLevel: options.thinkLevel,
    maxTokens: options.maxTokens,
  })
  // Leaving `reasoning` out runs the model on its default effort, which is not zero. `none`
  // turns it off on current GPT models; an older one that rejects it gets the request
  // again without it and is remembered (THINKING_REJECTED).
  const thinkingKey = `${options.custom?.upstream ?? root}|${options.model}|responses`
  let thinkingOffSent = false
  if (options.thinkLevel === 'off' && !THINKING_REJECTED.has(thinkingKey)) {
    body.reasoning = { effort: 'none' }
    thinkingOffSent = true
  }
  const headers = {
    ...responsesHeaders({
      apiKey: options.apiKey,
      sessionId: options.custom ? undefined : options.opencodeSessionId,
      sendAuth: true,
    }),
    ...customUpstreamHeaders(options),
  }

  if (ENCRYPTED_REASONING_REJECTED.has(thinkingKey)) body = withoutEncryptedReasoning(body)

  let res: Response | null = null
  let lastErr = ''
  // Models with a lower hard output cap reject max_output_tokens with 400. Walk the
  // ladder in RESPONSES_MAX_OUTPUT_TOKENS_FALLBACKS (16384 -> 8192 -> 4096) instead of
  // failing the whole turn; a non-cap 400 still throws immediately.
  let fallbackIdx = 0
  for (let attempt = 0; attempt < MAX_RETRIES_PER_MODEL; attempt++) {
    res = await fetchWithHardAbort(
      `${root}/responses`,
      {
        method: 'POST',
        headers,
        signal: options.signal,
        body: JSON.stringify(body),
      },
      options.signal,
    )
    if (res.ok) break
    const err = await parseOpenRouterError(res)
    lastErr = `${who.label} /responses ${res.status}: ${err.text || res.statusText}`
    const currentMax = typeof body.max_output_tokens === 'number' ? body.max_output_tokens : 0
    const fallbackMax = responsesMaxTokensFallback(
      res.status,
      err.text || '',
      currentMax,
      fallbackIdx,
    )
    if (fallbackMax !== null) {
      body = { ...body, max_output_tokens: fallbackMax }
      fallbackIdx++
      continue
    }
    if (
      body.include !== undefined &&
      (res.status === 400 || res.status === 422) &&
      ENCRYPTED_REASONING_REJECTION_RE.test(err.text || '')
    ) {
      ENCRYPTED_REASONING_REJECTED.add(thinkingKey)
      body = withoutEncryptedReasoning(body)
      console.warn(
        `[voidcast] ${who.label} ${options.model} rejected encrypted reasoning; retrying without it`,
      )
      attempt--
      continue
    }
    if (
      thinkingOffSent &&
      (res.status === 400 || res.status === 422) &&
      THINKING_REJECTION_RE.test(err.text || '')
    ) {
      thinkingOffSent = false
      THINKING_REJECTED.add(thinkingKey)
      body = { ...body }
      delete body.reasoning
      console.warn(
        `[voidcast] ${who.label} ${options.model} rejected reasoning; retrying without it`,
      )
      attempt--
      continue
    }
    if (!RETRYABLE_STATUS.has(res.status)) throw new Error(lastErr)
    if (attempt >= MAX_RETRIES_PER_MODEL - 1) break
    const retrySec =
      typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
        ? err.retryAfterSeconds
        : 2 ** attempt
    await sleepMs(retrySec * 1000, options.signal)
  }
  if (!res || !res.ok) throw new Error(lastErr || `${who.label} /responses request failed`)
  if (!res.body) throw new Error('No response body')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const state = createResponsesStreamState()
  let buffer = ''

  const handleLine = (raw: string) => {
    const line = raw.trim()
    if (!line.startsWith('data:')) return
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') return
    let obj: unknown
    try {
      obj = JSON.parse(payload)
    } catch {
      return
    }
    const { textChanged, reasoningChanged } = applyResponsesStreamEvent(state, obj)
    if (reasoningChanged) options.onThinkingDelta?.(state.reasoning)
    if (textChanged) options.onDelta(state.text)
  }

  while (true) {
    if (options.signal?.aborted) throwAbortError()
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const raw of parts) handleLine(raw)
  }
  if (buffer) handleLine(buffer)

  const toolCalls = state.toolCalls.filter((t) => Boolean(t.function.name))
  // An empty assistant turn (no text, no tool call) must never end a turn silently:
  // it looks like the agent "stopped" with no explanation. Surface why.
  if (!state.text.trim() && toolCalls.length === 0) {
    const reason = state.incompleteReason
      ? ` (incomplete: ${state.incompleteReason})`
      : state.status
        ? ` (status: ${state.status})`
        : ''
    const hint =
      state.incompleteReason === 'max_output_tokens'
        ? ' The output token budget was exhausted before any text or tool call — raise max tokens or lower reasoning effort.'
        : ' The model returned neither text nor a tool call.'
    throw new Error(`${who.label} /responses returned an empty assistant turn${reason}.${hint}`)
  }

  return {
    content: state.text,
    reasoning: state.reasoning,
    ...(state.reasoningItems.length ? { reasoning_items: state.reasoningItems } : {}),
    tool_calls: toolCalls,
    usage: logPromptCache(mapOpenRouterUsageToOllama(state.usage), options.messages),
  }
}

/** Resolve the API root exactly the way `streamOpenRouterChatInner` does. */
function resolveOpenRouterRoot(baseUrl: string | undefined): string {
  return normalizeNvidiaBaseUrl(normalizeBaseUrl(baseUrl || 'https://openrouter.ai/api/v1'))
}

/**
 * OpenCode Go answers `/chat/completions` with this when the model exists on the gateway
 * but is only served on another wire format — a protocol mismatch, not a bad model name.
 *
 * That distinction is what makes the turn safe to replay elsewhere: the 400 comes back
 * before the SSE body opens, so no delta has been emitted to the caller yet.
 */
export function isOpenCodeGoProtocolUnsupportedError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? '')
  return /ModelProtocolUnsupported/i.test(text) || /does not support this protocol/i.test(text)
}

/**
 * Which endpoint an OpenCode Go turn should be replayed on, or `null` to keep the error.
 * Only fires for models routed to `/chat/completions`: the Anthropic and Responses sets
 * are already routed away from that path, so they never reach here.
 */
export function openCodeGoProtocolFallback(
  root: string,
  model: string,
  error: unknown,
): CloudLlmApiStyle | null {
  if (!isOpenCodeGoApi(root)) return null
  if (openCodeGoApiStyle(model) !== 'openai-chat') return null
  if (!isOpenCodeGoProtocolUnsupportedError(error)) return null
  return 'opencode-responses'
}

/**
 * The think level a request may carry. `max` reaches only a Custom Messages endpoint; every
 * other wire format, OpenCode Go's Messages models included, gets `high`.
 */
export function wireThinkLevel(
  level: LlmThinkLevel | undefined,
  custom: Pick<CustomLlmRoute, 'apiStyle'> | undefined,
): LlmThinkLevel | undefined {
  return level === 'max' && custom?.apiStyle !== 'messages' ? standardThinkLevel(level) : level
}

/**
 * Entry point for one LLM chat turn, over whichever cloud wire format the provider needs.
 *
 * OpenCode Go does not publish which format a model speaks, so a model routed to
 * `/chat/completions` can come back with `ModelProtocolUnsupported`. When that happens the
 * turn is replayed on `/responses`, and the format is remembered so later turns route
 * straight there — the probe costs one extra request per model per app run, not per turn.
 */
export async function streamOpenRouterChat(options: StreamOpenRouterChatParams): Promise<{
  content: string
  reasoning: string
  tool_calls: OpenRouterToolCall[]
  /** Signed / encrypted reasoning to replay next round (Messages and Responses only). */
  reasoning_items?: ProviderReasoningItem[]
  usage?: OllamaChatUsage
}> {
  const thinkLevel = wireThinkLevel(options.thinkLevel, options.custom)
  if (thinkLevel !== options.thinkLevel) options = { ...options, thinkLevel }
  try {
    return await streamOpenRouterChatInner(options)
  } catch (error) {
    const root = resolveOpenRouterRoot(options.baseUrl)
    if (openCodeGoProtocolFallback(root, options.model, error) !== 'opencode-responses') {
      throw error
    }
    // OpenCode Go serves three wire formats and will not say which one a model needs.
    // `/chat/completions` has already refused, so try the other two before giving up.
    try {
      const result = await streamOpenCodeResponses(options, root)
      rememberOpenCodeGoApiStyle(options.model, 'opencode-responses')
      return result
    } catch (responsesError) {
      if (!isOpenCodeGoProtocolUnsupportedError(responsesError)) throw responsesError
      // Not Responses either — Anthropic Messages is the only format left.
      const result = await streamAnthropicMessages(options, root)
      rememberOpenCodeGoApiStyle(options.model, 'anthropic-messages')
      return result
    }
  }
}

async function streamOpenRouterChatInner(options: StreamOpenRouterChatParams): Promise<{
  content: string
  reasoning: string
  tool_calls: OpenRouterToolCall[]
  /** Signed / encrypted reasoning to replay next round (Messages and Responses only). */
  reasoning_items?: ProviderReasoningItem[]
  usage?: OllamaChatUsage
}> {
  const root = resolveOpenRouterRoot(options.baseUrl)
  const isNvidia = hasHost(root, 'integrate.api.nvidia.com')
  const canUseElectronNvidiaProxy =
    isElectron() && isNvidia && Boolean(window.voidcast?.llmChatProxy)

  if (options.custom) {
    assertCustomLlmRoute(options.custom)
    if (options.custom.apiStyle === 'messages') return streamAnthropicMessages(options, root)
    if (options.custom.apiStyle === 'responses') return streamOpenCodeResponses(options, root)
  }

  // OpenCode Go models served only on Anthropic `/messages` (e.g. claude-haiku-5-5).
  if (isOpenCodeGoApi(root) && openCodeGoApiStyle(options.model) === 'anthropic-messages') {
    return streamAnthropicMessages(options, root)
  }

  // OpenCode Go models served only on the Responses API (the Contributor tier).
  if (isOpenCodeGoApi(root) && openCodeGoApiStyle(options.model) === 'opencode-responses') {
    return streamOpenCodeResponses(options, root)
  }

  const extra = compactOpenRouterOptions(options.modelOptions)
  const models = [options.model]
  const apiLabel = options.custom ? 'Custom' : apiLabelForBaseUrl(root)
  const isOpenCodeGo = isOpenCodeGoApi(root)
  const cloudProvider =
    apiLabel === 'Custom'
      ? 'custom'
      : apiLabel === 'DeepSeek'
        ? 'deepseek'
        : apiLabel === 'NVIDIA'
          ? 'nvidia'
          : apiLabel === 'OpenCode Go'
            ? 'opencode-go'
            : 'openrouter'
  assertCloudLlmApiKey(cloudProvider, options.apiKey)
  let res: Response | null = null
  let lastErr = ''

  for (const model of models) {
    const thinkingKey = `${options.custom?.upstream ?? root}|${model}`
    let thinkingDropped = false
    for (let attempt = 0; attempt < MAX_RETRIES_PER_MODEL; attempt++) {
      const messages = isOpenCodeGo
        ? sanitizeMessagesForOpenCodeGo(options.messages)
        : apiLabel === 'NVIDIA'
          ? sanitizeMessagesForNvidia(options.messages)
          : stripReasoningItems(options.messages)
      const body: Record<string, unknown> = {
        model,
        messages,
        stream: true,
        // OpenAI (and most OpenAI-compatible hosts) omit usage on streams unless asked.
        stream_options: { include_usage: true },
      }
      if (extra) Object.assign(body, extra)
      if (options.tools !== undefined) body.tools = options.tools
      if (isDeepSeekApi(root)) applyDeepSeekThinkingBody(body, options.thinkLevel)
      const keysBeforeThinking = new Set(Object.keys(body))
      // OpenCode Go: only `reasoning_effort`. The gateway rejects unknown fields
      // (json: unknown field "thinking"), so no `thinking` or template kwargs. `none` is
      // the only way to turn a thinking model off; a model that refuses it falls back
      // through THINKING_REJECTED like any other.
      if (isOpenCodeGo && options.thinkLevel !== undefined) {
        const effort = options.thinkLevel === 'on' ? 'medium' : options.thinkLevel
        if (effort === 'off') body.reasoning_effort = 'none'
        else if (effort === 'low' || effort === 'medium' || effort === 'high') {
          body.reasoning_effort = effort
        }
      }
      if (options.custom) applyCustomReasoningBody(body, options)
      if (apiLabel === 'OpenRouter') {
        const reasoning = openRouterReasoningBody(options.thinkLevel)
        if (reasoning) body.reasoning = reasoning
      }
      const thinkingKeys = Object.keys(body).filter((k) => !keysBeforeThinking.has(k))
      if (THINKING_REJECTED.has(thinkingKey)) for (const k of thinkingKeys) delete body[k]
      if (apiLabel === 'OpenRouter') {
        const provider = openRouterProviderRoutingBody(options.providerOnly)
        if (provider) body.provider = provider
        // Sticky-routing key. Without it OpenRouter derives the route by hashing
        // the opening messages — which change as context evolves — so each turn
        // can land on a different endpoint with its own cold KV-cache and prompt
        // caching never warms up (and stickiness only starts AFTER a first hit,
        // which then never comes). Reuse the same stable per-chat id already used
        // for OpenCode Go so the conversation stays pinned to the warm endpoint.
        const sessionId = (options.opencodeSessionId || '').trim()
        if (sessionId) body.session_id = sessionId.slice(0, 256)
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      if (isOpenCodeGo && options.opencodeSessionId?.trim()) {
        headers['x-opencode-session'] = options.opencodeSessionId.trim()
      }
      if (options.apiKey.trim()) {
        headers.Authorization = `Bearer ${options.apiKey.trim()}`
      }
      Object.assign(headers, customUpstreamHeaders(options))

      try {
        res = await fetchWithHardAbort(
          `${root}/chat/completions`,
          {
            method: 'POST',
            headers,
            signal: options.signal,
            body: JSON.stringify(body),
          },
          options.signal,
        )
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') throw e
        if (!canUseElectronNvidiaProxy || model !== options.model) throw e
        // NVIDIA rejects `stream_options` on a non-streaming request with a 400, which
        // would hide the network error that sent us down this fallback.
        const { stream_options: _streamOptions, ...proxyBody } = body
        const proxyRes = await window.voidcast!.llmChatProxy({
          api_base_url: root,
          api_key: options.apiKey,
          body: { ...proxyBody, stream: false },
        })
        if (!proxyRes.ok) {
          throw new Error(
            `NVIDIA /chat/completions ${proxyRes.status ?? ''}: ${proxyRes.detail}`.trim(),
          )
        }
        const data = proxyRes.data as {
          choices?: Array<{
            message?: { content?: string | null; tool_calls?: OpenRouterToolCall[] }
          }>
          usage?: OpenRouterUsage
          error?: { message?: string } | string
        }
        const errMsg = typeof data.error === 'string' ? data.error : data.error?.message
        if (errMsg) throw new Error(errMsg)
        const msg = data.choices?.[0]?.message
        const content = msg?.content ?? ''
        const toolCalls = msg?.tool_calls ?? []
        const reasoning =
          msg && typeof (msg as { reasoning?: string }).reasoning === 'string'
            ? (msg as { reasoning: string }).reasoning
            : ''
        options.onDelta(content)
        if (reasoning) options.onThinkingDelta?.(reasoning)
        return {
          content,
          tool_calls: toolCalls.filter((t) => Boolean(t.function?.name)),
          usage: logPromptCache(mapOpenRouterUsageToOllama(data.usage), messages),
          reasoning,
        }
      }
      if (res.ok) break

      const err = await parseOpenRouterError(res)
      lastErr = `${apiLabel} /chat/completions ${res.status}: ${err.text || res.statusText}`
      if (
        !thinkingDropped &&
        thinkingKeys.length > 0 &&
        (res.status === 400 || res.status === 422) &&
        THINKING_REJECTION_RE.test(err.text || '')
      ) {
        thinkingDropped = true
        THINKING_REJECTED.add(thinkingKey)
        console.warn(
          `[voidcast] ${apiLabel} ${model} rejected ${thinkingKeys.join(', ')}; retrying without them`,
        )
        attempt--
        continue
      }
      if (!RETRYABLE_STATUS.has(res.status)) {
        throw new Error(lastErr)
      }

      const isLastAttempt = attempt >= MAX_RETRIES_PER_MODEL - 1
      // Each retry is a fresh HTTP POST, so a provider that only exposes a
      // per-key request count (no per-request log) reports more calls than the
      // success lines do. Log every failed attempt so the two reconcile:
      // provider calls = "prompt cache" lines + "api retry" lines.
      console.warn(
        `[voidcast] api retry ${attempt + 1}/${MAX_RETRIES_PER_MODEL} ${apiLabel} ${model} ${res.status}${isLastAttempt ? ' (giving up)' : ''}`,
      )
      if (isLastAttempt) break
      const retrySec =
        typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
          ? err.retryAfterSeconds
          : 2 ** attempt
      await sleepMs(retrySec * 1000, options.signal)
    }
    if (res?.ok) break
  }

  if (!res || !res.ok) {
    throw new Error(lastErr || `${apiLabel} /chat/completions request failed`)
  }
  if (!res.body) throw new Error('No response body')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  let fullReasoning = ''
  const toolCalls: OpenRouterToolCall[] = []
  let usage: OpenRouterUsage | undefined

  while (true) {
    if (options.signal?.aborted) throwAbortError()
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const raw of parts) {
      const line = raw.trim()
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      let obj: unknown
      try {
        obj = JSON.parse(payload)
      } catch {
        continue
      }
      const chunk = obj as {
        choices?: Array<{
          delta?: { content?: string | null; tool_calls?: OpenRouterToolCall[] }
          message?: { content?: string | null; tool_calls?: OpenRouterToolCall[] }
          error?: { message?: string }
        }>
        error?: { message?: string } | string
        usage?: OpenRouterUsage
      }
      const errMsg =
        typeof chunk.error === 'string'
          ? chunk.error
          : chunk.error?.message || chunk.choices?.[0]?.error?.message
      if (errMsg) throw new Error(errMsg)
      if (chunk.usage) usage = chunk.usage
      const choice = chunk.choices?.[0]
      const delta = choice?.delta
      const msg = choice?.message
      if (delta?.tool_calls?.length) mergeToolCallDeltas(toolCalls, delta.tool_calls)
      if (msg?.tool_calls?.length) mergeToolCallDeltas(toolCalls, msg.tool_calls)
      const rPiece = pickReasoningDelta(delta) || pickReasoningDelta(msg)
      if (rPiece) {
        fullReasoning += rPiece
        options.onThinkingDelta?.(fullReasoning)
      }
      const piece = delta?.content ?? msg?.content
      if (piece) {
        full += piece
        options.onDelta(full)
      }
    }
  }

  return {
    content: full,
    reasoning: fullReasoning,
    tool_calls: toolCalls.filter((t) => Boolean(t.function?.name)),
    usage: withOpenRouterCost(
      logPromptCache(mapOpenRouterUsageToOllama(usage), options.messages),
      apiLabel === 'OpenRouter' ? usage : undefined,
    ),
  }
}
