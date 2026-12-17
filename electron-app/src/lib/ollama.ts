import { normalizeBaseUrl, standardThinkLevel, type LlmThinkLevel } from './settings'
import type { OpenRouterMessage } from './openrouter'

export function toOllamaThinkBodyValue(level: LlmThinkLevel): boolean | string {
  if (level === 'off') return false
  if (level === 'on') return true
  return standardThinkLevel(level)
}

export function isThinkingUiEnabled(level: LlmThinkLevel): boolean {
  return level !== 'off'
}

/** Tool call fragment from Ollama stream (merged across chunks) */
export type OllamaToolCall = {
  id?: string
  type?: string
  index?: number
  function?: {
    name?: string
    /** Stream may send string fragments or a full object (never use String(object)). */
    arguments?: string | Record<string, unknown>
  }
}

/** Messages for Ollama /api/chat (includes tool turns) */
export type OllamaApiMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: string[] }
  | {
      role: 'assistant'
      content: string
      /** Ollama replay: include prior thinking trace when `think` was used */
      thinking?: string
      tool_calls?: OllamaToolCall[]
    }
  | { role: 'tool'; content: string; tool_name: string }
  /**
   * An earlier turn replayed in the cloud wire shape it was sent in. Only the cloud path sees
   * it, and `ollamaMessagesToOpenRouter` puts the messages back unchanged.
   */
  | { role: 'native'; messages: OpenRouterMessage[]; content?: undefined }

/** @deprecated use OllamaApiMessage — kept for imports expecting short name */
export type ChatMessage = OllamaApiMessage

/** Ollama List models — GET /api/tags (https://docs.ollama.com/api/tags) */
export type OllamaModelTag = {
  name: string
  model?: string
  size?: number
  modified_at?: string
}

/** HTTP statuses we consider transient (worth retrying once or twice). */
const OLLAMA_RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504])
const OLLAMA_MAX_RETRIES = 4

export function parseRetryAfterSeconds(value: string | null | undefined): number | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const asNumber = Number(trimmed)
  if (Number.isFinite(asNumber) && asNumber >= 0) return asNumber
  const asDate = Date.parse(trimmed)
  if (!Number.isFinite(asDate)) return undefined
  const diffMs = asDate - Date.now()
  return diffMs > 0 ? diffMs / 1000 : 0
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer)
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  } catch {
    return false
  }
}

function ollamaUnreachableError(url: string, cause: unknown): Error {
  let origin = url
  try {
    origin = new URL(url).origin
  } catch {
    /* keep the raw url */
  }
  const detail = cause instanceof Error && cause.message ? ` (${cause.message})` : ''
  return new Error(
    `Can't reach Ollama at ${origin}${detail}. Install it from https://ollama.com and make sure ` +
      'it is running, or pick another provider in the model switcher.',
  )
}

/** Ollama has no sensible default model, so an empty one must be chosen by the user. */
export function assertOllamaModel(model: string): void {
  if (model.trim()) return
  throw new Error(
    'No Ollama model selected. Pick one of the models installed in Ollama in the model ' +
      'switcher or Options → Agent (install one with `ollama pull <model>`).',
  )
}

/**
 * Fetch with retry for transient Ollama failures (503 overloaded, 429, 502, 504).
 * Honors `Retry-After` header when present, otherwise uses exponential backoff
 * with small jitter. Returns the final Response (caller checks `res.ok`).
 *
 * Exported so the agent tool loop (`streamOllamaChatOnce`) and other paths can
 * reuse the same retry policy across rounds — a 503 in round 1, round 2 after
 * a tool call, etc. all benefit from the same backoff.
 */
export async function fetchOllamaWithRetry(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  let lastErr: unknown
  for (let attempt = 0; attempt < OLLAMA_MAX_RETRIES; attempt += 1) {
    if (signal?.aborted) {
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
    }
    try {
      const res = await fetch(url, init)
      if (res.ok || !OLLAMA_RETRYABLE_STATUS.has(res.status)) return res
      if (attempt >= OLLAMA_MAX_RETRIES - 1) return res
      const retryAfter = parseRetryAfterSeconds(res.headers.get('retry-after'))
      const backoffSec = retryAfter ?? 2 ** attempt
      const jitterMs = Math.floor(Math.random() * 250)
      await res.body?.cancel().catch(() => undefined)
      await sleepWithAbort(backoffSec * 1000 + jitterMs, signal)
      continue
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e
      lastErr = e
      // A refused connection on this machine means Ollama is not running; waiting ~7s
      // for retries only delays the one message that tells the user what to do.
      if (isLoopbackUrl(url) || attempt >= OLLAMA_MAX_RETRIES - 1) {
        throw ollamaUnreachableError(url, e)
      }
      const backoffSec = 2 ** attempt
      const jitterMs = Math.floor(Math.random() * 250)
      await sleepWithAbort(backoffSec * 1000 + jitterMs, signal)
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Ollama request failed after retries')
}

export async function fetchOllamaModels(baseUrl: string): Promise<string[]> {
  const root = normalizeBaseUrl(baseUrl)
  const res = await fetchOllamaWithRetry(`${root}/api/tags`, {})
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Ollama GET /api/tags ${res.status}: ${errBody || res.statusText}`)
  }
  const data = (await res.json()) as { models?: OllamaModelTag[] }
  const names = (data.models ?? []).map((m) => (m.name ?? m.model ?? '').trim()).filter(Boolean)
  return [...new Set(names)].sort((a, b) => a.localeCompare(b))
}

/**
 * POST /api/show capabilities (e.g. ['completion', 'vision']); null when this Ollama
 * version does not report them.
 */
export async function fetchOllamaCapabilities(
  baseUrl: string,
  model: string,
): Promise<string[] | null> {
  const res = await fetch(`${normalizeBaseUrl(baseUrl)}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  })
  if (!res.ok) throw new Error(`Ollama POST /api/show ${res.status}`)
  const data = (await res.json()) as { capabilities?: unknown }
  return Array.isArray(data.capabilities)
    ? data.capabilities.filter((c): c is string => typeof c === 'string')
    : null
}

/** Fields for Ollama `options` in /api/chat (extend as needed). */
export type OllamaModelOptions = {
  temperature?: number
  /** Only set when the user chose it for this model; otherwise the server's default applies. */
  top_p?: number
  num_ctx?: number
}

/** Token usage summed over every model round of one agent turn (what the turn cost). */
export type TurnUsageTotals = {
  rounds: number
  promptTokens: number
  completionTokens: number
  cachedPromptTokens: number
  /** Rounds whose response carried no usage; when > 0 the sums are a lower bound. */
  unreportedRounds: number
  /**
   * Prompt tokens of the turn's first round: system, history and the new message,
   * before any tool result. This is what the next turn starts from, unlike the
   * last round, whose tool results do not carry over.
   */
  firstRoundPromptTokens?: number
  /** USD summed over the rounds whose provider reported a price (OpenRouter); absent otherwise. */
  costUsd?: number
}

/** Usage counters from Ollama chat response chunks/final object. */
export type OllamaChatUsage = {
  /** Set by the agent loop on its final usage; the fields below describe the last round only. */
  turnTotals?: TurnUsageTotals
  prompt_eval_count?: number
  /**
   * Prompt tokens served from the provider KV-cache this request.
   * Ollama: `prompt_eval_cached_count`. OpenAI/OpenRouter:
   * `prompt_tokens_details.cached_tokens`. DeepSeek: `prompt_cache_hit_tokens`.
   */
  cached_prompt_tokens?: number
  eval_count?: number
  /** USD charged for this request, when the provider reports it (OpenRouter). */
  cost_usd?: number
  total_duration?: number
  load_duration?: number
  prompt_eval_duration?: number
  eval_duration?: number
}

export type StreamOllamaChatParams = {
  baseUrl: string
  model: string
  messages: OllamaApiMessage[]
  signal?: AbortSignal
  onDelta: (fullText: string) => void
  /** Ollama `think` body value; always sent so models that default to thinking can be turned off. */
  thinkLevel?: LlmThinkLevel
  /** Accumulated thinking text for the current assistant message. */
  onThinkingDelta?: (fullThinking: string) => void
  /** Sent as request `options` (temperature, num_ctx, …). */
  modelOptions?: OllamaModelOptions
  tools?: unknown
}

function compactModelOptions(
  o: OllamaModelOptions | undefined,
): Record<string, number> | undefined {
  if (!o) return undefined
  const out: Record<string, number> = {}
  if (o.temperature !== undefined) out.temperature = o.temperature
  if (o.top_p !== undefined) out.top_p = o.top_p
  if (o.num_ctx !== undefined) out.num_ctx = o.num_ctx
  return Object.keys(out).length ? out : undefined
}

function pickUsageNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/**
 * Cache-hit tokens from any provider shape. Ollama uses
 * `prompt_eval_cached_count`; OpenAI/OpenRouter/Anthropic-via-OR use
 * `prompt_tokens_details.cached_tokens`; DeepSeek uses `prompt_cache_hit_tokens`.
 */
function pickCachedPromptTokens(o: Record<string, unknown>): number | undefined {
  const ollama = pickUsageNumber(o.prompt_eval_cached_count)
  if (ollama !== undefined) return ollama
  const details = o.prompt_tokens_details
  if (details && typeof details === 'object') {
    const cached = pickUsageNumber((details as Record<string, unknown>).cached_tokens)
    if (cached !== undefined) return cached
  }
  return pickUsageNumber(o.prompt_cache_hit_tokens)
}

/**
 * Extract usage counters from one Ollama chunk/object.
 * Usage fields usually arrive on the final chunk (`done: true`), but we
 * tolerate any chunk carrying counters.
 */
export function parseChatStreamUsage(obj: unknown): OllamaChatUsage | undefined {
  if (!obj || typeof obj !== 'object') return undefined
  const o = obj as Record<string, unknown>
  const usage: OllamaChatUsage = {
    prompt_eval_count: pickUsageNumber(o.prompt_eval_count),
    cached_prompt_tokens: pickCachedPromptTokens(o),
    eval_count: pickUsageNumber(o.eval_count),
    total_duration: pickUsageNumber(o.total_duration),
    load_duration: pickUsageNumber(o.load_duration),
    prompt_eval_duration: pickUsageNumber(o.prompt_eval_duration),
    eval_duration: pickUsageNumber(o.eval_duration),
  }
  return Object.values(usage).some((v) => v !== undefined) ? usage : undefined
}

/**
 * One-line prompt-cache summary, e.g. `cache 12,340 / 14,002 (88% hit)`.
 * Returns undefined when the provider did not report cached prompt tokens
 * (i.e. it has no prompt-cache telemetry), so callers can skip logging.
 */
export function formatCacheHitRate(usage: OllamaChatUsage | undefined): string | undefined {
  const prompt = usage?.prompt_eval_count
  const cached = usage?.cached_prompt_tokens
  if (typeof prompt !== 'number' || typeof cached !== 'number' || prompt <= 0) return undefined
  const hit = Math.min(prompt, Math.max(0, Math.round(cached)))
  return `cache ${hit.toLocaleString()} / ${prompt.toLocaleString()} (${Math.round((hit / prompt) * 100)}% hit)`
}

/** Fast, allocation-light 32-bit FNV-1a hash — for prefix fingerprinting in logs. */
function fnv1a(str: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Minimal message shape needed to fingerprint the cache prefix (any provider). */
type FingerprintMessage = { role: string; content?: unknown }

/**
 * Fingerprint of the prompt we actually sent. `head` hashes the first system
 * message (the stable prefix that MUST stay byte-identical for cache hits);
 * `pre` hashes every message except the final user turn (the cacheable body);
 * `n` is the message count. Two lines side by side separate a payload bust
 * (head/pre changed) from a server-side eviction (unchanged, yet 0%).
 */
function promptFingerprint(messages?: FingerprintMessage[]): string | undefined {
  if (!messages || messages.length === 0) return undefined
  const head = messages.find((m) => m.role === 'system')
  const pre = messages
    .slice(0, Math.max(0, messages.length - 1))
    .map((m) => `${m.role}\u0000${typeof m.content === 'string' ? m.content : ''}`)
    .join('\u0001')
  return `head=${head ? fnv1a(String(head.content)) : 'none'} pre=${fnv1a(pre)} n=${messages.length}`
}

/**
 * Diagnostic passthrough: log the provider-reported prompt-cache hit rate plus a
 * prefix fingerprint for this single API request, then return the usage
 * unchanged so it can be wrapped inline at a return site.
 */
export function logPromptCache(
  usage: OllamaChatUsage | undefined,
  messages?: FingerprintMessage[],
): OllamaChatUsage | undefined {
  const line = formatCacheHitRate(usage)
  if (line) {
    const fp = promptFingerprint(messages)
    console.info(`[voidcast] prompt ${line}${fp ? ` · ${fp}` : ''}`)
  }
  return usage
}

function choosePreferredNumber(
  prev: number | undefined,
  next: number | undefined,
): number | undefined {
  if (next === undefined) return prev
  if (prev === undefined) return next
  // Preserve existing positive values; some servers emit 0 from cache paths.
  if (next === 0 && prev > 0) return prev
  return next
}

/** Merge usage objects while preserving known-good counters. */
export function mergeOllamaUsage(
  prev: OllamaChatUsage | undefined,
  next: OllamaChatUsage | undefined,
): OllamaChatUsage | undefined {
  if (!prev) return next
  if (!next) return prev
  return {
    prompt_eval_count: choosePreferredNumber(prev.prompt_eval_count, next.prompt_eval_count),
    cached_prompt_tokens: choosePreferredNumber(
      prev.cached_prompt_tokens,
      next.cached_prompt_tokens,
    ),
    eval_count: choosePreferredNumber(prev.eval_count, next.eval_count),
    total_duration: choosePreferredNumber(prev.total_duration, next.total_duration),
    load_duration: choosePreferredNumber(prev.load_duration, next.load_duration),
    prompt_eval_duration: choosePreferredNumber(
      prev.prompt_eval_duration,
      next.prompt_eval_duration,
    ),
    eval_duration: choosePreferredNumber(prev.eval_duration, next.eval_duration),
  }
}

/**
 * Stream Ollama chat completion; calls onDelta with accumulated assistant text.
 */
export async function streamOllamaChat(
  options: StreamOllamaChatParams,
): Promise<{ content: string; thinking: string; usage?: OllamaChatUsage }> {
  assertOllamaModel(options.model)
  const root = normalizeBaseUrl(options.baseUrl)
  const opts = compactModelOptions(options.modelOptions)
  const body: Record<string, unknown> = {
    model: options.model,
    messages: options.messages,
    stream: true,
  }
  if (opts) body.options = opts
  if (options.tools !== undefined) body.tools = options.tools
  body.think = toOllamaThinkBodyValue(options.thinkLevel ?? 'off')

  const res = await fetchOllamaWithRetry(
    `${root}/api/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: options.signal,
      body: JSON.stringify(body),
    },
    options.signal,
  )
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`Ollama /api/chat ${res.status}: ${errText || res.statusText}`)
  }
  if (!res.body) throw new Error('No response body')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  let fullThinking = ''
  let usage: OllamaChatUsage | undefined

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let obj: unknown
      try {
        obj = JSON.parse(trimmed)
      } catch {
        continue
      }
      const chunk = obj as {
        message?: { content?: string; thinking?: string }
        error?: string
      }
      if (chunk.error) throw new Error(chunk.error)
      usage = mergeOllamaUsage(usage, parseChatStreamUsage(obj))
      const thinkPiece = chunk.message?.thinking
      if (thinkPiece && isThinkingUiEnabled(options.thinkLevel ?? 'off')) {
        fullThinking += thinkPiece
        options.onThinkingDelta?.(fullThinking)
      }
      const piece = chunk.message?.content
      if (piece) {
        full += piece
        options.onDelta(full)
      }
    }
  }
  const tail = buffer.trim()
  if (tail) {
    try {
      const last = JSON.parse(tail) as {
        message?: { content?: string; thinking?: string }
        error?: string
      }
      if (last.error) throw new Error(last.error)
      usage = mergeOllamaUsage(usage, parseChatStreamUsage(last))
      const thinkPiece = last.message?.thinking
      if (thinkPiece && isThinkingUiEnabled(options.thinkLevel ?? 'off')) {
        fullThinking += thinkPiece
        options.onThinkingDelta?.(fullThinking)
      }
      const piece = last.message?.content
      if (piece) {
        full += piece
        options.onDelta(full)
      }
    } catch {
      /* ignore trailing parse noise */
    }
  }
  return { content: full, thinking: fullThinking, usage: logPromptCache(usage, options.messages) }
}
