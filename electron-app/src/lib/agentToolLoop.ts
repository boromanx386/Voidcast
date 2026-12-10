import type { OllamaChatUsage, TurnUsageTotals } from '@/lib/ollama'
import type { AgentToolUiPhase } from '@/lib/agentToolPhase'
import {
  isParallelSafeAgentTool,
  isSuccessfulRepoActionTool,
  TOOL_BUDGET_EXHAUSTED_FALLBACK_REPLY,
  TOOL_BUDGET_NO_REPO_ACTION_FALLBACK_REPLY,
} from '@/lib/agentToolUtils'
import { shouldEvictOldToolResult } from '@/lib/codingSubAgent'
import { sanitizeImageToolResultForLlm } from '@/lib/openrouterImage'
import type { ProviderReasoningItem } from '@/lib/openrouter'

/** Strip all http(s) URLs from message content so the model can't recycle
 *  hallucinated URLs from previous rounds when it skips tool calls. Earlier turns keep their
 *  URLs on purpose: they are replayed byte-identical for the prompt cache. */
function stripUrlsFromMessages(
  messages: Array<{ content?: string | unknown }>,
  /** Only this turn's rounds: earlier turns are replayed verbatim and must stay byte-identical. */
  from: number,
): void {
  const urlRegex = /https?:\/\/[^\s)>]+/g
  for (const msg of messages.slice(from)) {
    if (typeof msg.content === 'string') {
      msg.content = msg.content.replace(urlRegex, '[URL removed]')
    }
  }
}

/**
 * Fallback text when an ephemeral image payload is dropped and no per-image
 * digest is available.
 */
export const RECALLED_IMAGE_PLACEHOLDER =
  '[Recalled image payload was shown in an earlier round. Call image_recall again if you need to look at the image.]'

/** Header for the digest block that replaces dropped image pixels. */
export const RECALLED_IMAGE_DIGEST_HEADER =
  '[Raw image pixels were dropped from this turn to save context. What you looked at:]'

/** Carried by the raw recalled-image payload itself (agents append it). */
export const RECALLED_IMAGE_ROUND_MESSAGE =
  'Recalled image(s) attached — visible for THIS round only. Write down what you need from them now (what you see, numbers, text, layout, problems); the pixels are removed before your next round and only your notes remain. Call image_recall again if you need another look later.'

/** Longest slice of the model's own notes kept in the digest once pixels are dropped. */
const RECALLED_IMAGE_NOTES_MAX_CHARS = 600

/**
 * What the model wrote in the round it saw the image. Reasoning models often look at
 * the image only in their thinking, which is not replayed to the provider, so
 * without this the digest is the only trace of what they saw.
 */
function recalledImageNotes(content: string, thinking: string): string {
  const source = thinking.trim() || content.trim()
  const flat = source.replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  return flat.length > RECALLED_IMAGE_NOTES_MAX_CHARS
    ? `${flat.slice(0, RECALLED_IMAGE_NOTES_MAX_CHARS)}…`
    : flat
}

/** A recalled image pushed into the conversation for one round. */
export type RecalledImagePayload = {
  base64: string
  mime: string
  /** One-line digest left in place once the pixels are dropped. */
  digest?: string
}

/**
 * Remove raw image bytes from a recalled-image message IN PLACE, leaving a text
 * digest (preferred) or a generic placeholder. Handles both provider shapes:
 *   - Ollama: `content: string` + `images: string[]`
 *   - OpenRouter: `content: [{type:'text'},{type:'image_url'}]`
 * Message count and positions are preserved, so index bookkeeping
 * (toolResultRecords) stays valid.
 */
function stripRecalledImagePayload(
  msg: {
    content?: unknown
    images?: unknown[]
  },
  replacement?: string,
): boolean {
  const text = replacement?.trim() || RECALLED_IMAGE_PLACEHOLDER
  const hasImageField = Array.isArray(msg.images) && msg.images.length > 0
  const parts = Array.isArray(msg.content)
    ? (msg.content as Array<{ type?: string; text?: string }>)
    : null
  const hasImageParts = parts?.some((p) => p?.type === 'image_url') ?? false
  if (!hasImageField && !hasImageParts) return false

  if (hasImageField) msg.images = []

  if (parts && hasImageParts) {
    const kept = parts.filter((p) => p?.type !== 'image_url')
    const textPart = kept.find((p) => p?.type === 'text')
    if (textPart) textPart.text = text
    else kept.unshift({ type: 'text', text })
    msg.content = kept
  } else if (hasImageField) {
    msg.content = text
  }
  return true
}

export type SharedToolCall = {
  name: string
  argsRaw: string | Record<string, unknown> | undefined
  raw: unknown
}

/**
 * One entry of the optional per-round debug log. It exists to answer "what did the
 * model actually have in context at round N" after the fact, which the saved chat
 * (reply text only) cannot.
 */
export type AgentLoopDebugEvent =
  | {
      t: 'round'
      round: number
      promptTokens?: number
      cachedTokens?: number
      completionTokens?: number
      contentChars: number
      thinkingChars: number
      toolCalls: string[]
    }
  | {
      t: 'tool'
      round: number
      name: string
      args: string
      /** Full argument length; `args` is cut at 500 chars. */
      argsChars: number
      resultChars: number
      llmChars: number
      head: string
    }
  | {
      t: 'cleared'
      round: number
      fromRound: number
      name: string
      chars: number
      /** Prompt size that triggered the clear, when clearing is pressure-based. */
      promptTokens?: number
    }
  | { t: 'image-stripped'; round: number; fromRound: number }
  | {
      t: 'working-set'
      round: number
      chars: number
      /** Same text as the message already in context, so nothing was added. */
      unchanged?: boolean
    }
  | { t: 'reprompt'; round: number; kind: 'tool-required' | 'budget-warning' | 'budget-exhausted' }

const DEBUG_ARGS_CHARS = 500
const DEBUG_HEAD_CHARS = 300

function debugArgs(raw: string | Record<string, unknown> | undefined): {
  args: string
  argsChars: number
} {
  const s = typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : ''
  return {
    args: s.length > DEBUG_ARGS_CHARS ? `${s.slice(0, DEBUG_ARGS_CHARS)}…` : s,
    argsChars: s.length,
  }
}

/** Left in place of a superseded working-set message, so message indices stay put. */
export const WORKING_SET_SUPERSEDED_PLACEHOLDER = '[Working memory moved to a newer message below.]'

export type SharedToolLoopParams<TMessage, TProviderToolCall> = {
  initialMessages: TMessage[]
  maxToolRounds: number
  /** Maximum number of adjacent read-only tool calls executed concurrently. */
  maxParallelToolCalls?: number
  maxRequiredToolReprompts: number
  mustCallTool: boolean
  signal?: AbortSignal
  streamRound: (ctx: {
    messages: TMessage[]
    signal?: AbortSignal
    onDelta: (fullText: string) => void
    onThinkingDelta: (fullThinking: string) => void
  }) => Promise<{
    content: string
    thinking: string
    toolCalls: TProviderToolCall[]
    usage?: OllamaChatUsage
    /** Provider-native reasoning (signed / encrypted); the loop only hands it back. */
    reasoningItems?: ProviderReasoningItem[]
  }>
  toSharedToolCalls: (calls: TProviderToolCall[]) => SharedToolCall[]
  appendAssistantWithToolCalls: (ctx: {
    messages: TMessage[]
    content: string
    thinking: string
    toolCalls: TProviderToolCall[]
    reasoningItems?: ProviderReasoningItem[]
  }) => void
  appendToolResult: (ctx: {
    messages: TMessage[]
    call: TProviderToolCall
    name: string
    result: string
    round: number
  }) => void
  appendToolRequiredReprompt: (messages: TMessage[]) => void
  /**
   * Soft nudge when two rounds remain: prefer wrapping up soon.
   * Called at most once per turn (entering maxToolRounds - 2).
   */
  appendToolBudgetWarningReprompt?: (messages: TMessage[]) => void
  /**
   * Hard wrap-up after the tool budget is exhausted without a final text reply.
   * Loop will stream one more round and ignore further tool calls.
   */
  appendToolBudgetExhaustedReprompt?: (messages: TMessage[]) => void
  /**
   * When true (Agent/Team + coding), budget wrap-up must not present model prose as
   * repo work unless a successful file/shell/git mutation occurred this turn.
   */
  guardRepoActionTruth?: boolean
  appendRuntimeRecalledImages?: (messages: TMessage[], recalled: RecalledImagePayload[]) => void
  collectRecalledImages?: (ctx: {
    name: string
    argsRaw: string | Record<string, unknown> | undefined
    result: string
  }) => RecalledImagePayload[] | Promise<RecalledImagePayload[]>
  /**
   * How many streamRound calls may carry the raw recalled-image base64 payload.
   * 1 (default) = ephemeral: the model sees the image in the round right after
   * image_recall, then the bytes are replaced by the digest carried on
   * {@link RecalledImagePayload.digest} (or a generic placeholder).
   * 0 = never inject raw bytes (text-only recall). < 0 = legacy (bytes stay for
   * the whole turn).
   */
  keepRecalledImageRounds?: number
  /**
   * The conversation exactly as the next request sends it, called before every model call.
   * `initialLength` is where this turn's rounds start, so the caller can keep them for
   * replay in later turns. Copy what you keep: the loop goes on mutating this array.
   */
  onTranscript?: (messages: readonly TMessage[], initialLength: number) => void
  /**
   * A recalled image the turn ended on: it was sent with its pixels and never swapped for
   * its digest. `message` is the digest version of `messages[index]`, for the stored replay.
   */
  onRecalledImageDigest?: (index: number, message: TMessage) => void
  onNoToolCalls?: (ctx: {
    round: number
    messages: TMessage[]
    thinking: string
    hasExecutedToolInTurn: boolean
    runSyntheticTool: (
      name: string,
      argsRaw: string | Record<string, unknown> | undefined,
      callFactory: () => TProviderToolCall,
    ) => Promise<void>
  }) => Promise<boolean>
  executeToolCall: (
    name: string,
    argsRaw: string | Record<string, unknown> | undefined,
  ) => Promise<string>
  /** Optional deterministic trim of noisy tool results for the LLM only (UI still gets raw). */
  trimToolResultForLlm?: (name: string, resultForLlm: string) => string
  /**
   * Optional clearing of old, re-fetchable tool results (ToolOutputTrimmer pattern):
   * results from rounds older than `keepRecentRounds` are replaced with a placeholder.
   */
  oldToolResultClearing?: {
    keepRecentRounds: number
    /** Per-tool override for how many recent rounds to keep full (e.g. read_file longer). */
    keepRecentRoundsByTool?: Record<string, number>
    /**
     * Always keep the last N results of this tool full (most recent by round/index),
     * even if they fall outside keepRecentRounds — used to pin working-set reads.
     */
    pinRecentByTool?: Record<string, number>
    minChars: number
    /**
     * Clear only once the prompt reaches this many tokens (the larger of last round's
     * reported prompt size and a chars/4 estimate). Unset = clear by age alone.
     */
    triggerPromptTokens?: number
    shouldClear: (name: string) => boolean
    /** Replaces cleared body; `content` is the full result about to be evicted. */
    placeholder: (name: string, chars: number, content: string) => string
  }
  parseArgsForToolResult?: (
    raw: string | Record<string, unknown> | undefined,
  ) => Record<string, unknown>
  onDelta: (fullText: string) => void
  onThinkingDelta?: (fullThinking: string) => void
  onToolPhase?: (phase: AgentToolUiPhase | null) => void
  toolPhaseForName?: (name: string) => AgentToolUiPhase | null
  /** Captures a streamed draft before the next tool round replaces it. */
  onIntermediateResponse?: (ctx: { round: number; content: string }) => void
  /** Lifecycle callbacks for rendering multiple concurrent tool calls. */
  onToolStart?: (ctx: {
    id: string
    name: string
    phase: AgentToolUiPhase | null
    /** Raw tool arguments, so the UI can read a declared timeout for the countdown. */
    args?: Record<string, unknown>
  }) => void
  onToolFinish?: (ctx: { id: string; name: string; phase: AgentToolUiPhase | null }) => void
  onToolResult?: (payload: { name: string; result: string; args?: Record<string, unknown> }) => void
  /** Called at the start of each tool round; returns a user message to inject (e.g. working-set cache). Empty string = skip. */
  injectWorkingSet?: (unclearedPaths: string[]) => string
  /** Called when the agent requests to escalate into Plan mode (enter_plan_mode tool). The orchestrator flips the composer to Plan mode and re-sends as a plan turn. */
  onEscalateToPlan?: (ctx: { messages: TMessage[] }) => void
  /** Optional per-round debug log (VOIDCAST_AGENT_DEBUG=1). Must not throw. */
  onDebugEvent?: (event: AgentLoopDebugEvent) => void
}

function defaultParseArgs(
  raw: string | Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!raw) return {}
  if (typeof raw === 'object') return raw
  const s = String(raw).trim()
  if (!s) return {}
  try {
    return JSON.parse(s) as Record<string, unknown>
  } catch {
    return {}
  }
}

/** Rough prompt size for providers that report no usage (~4 chars per token). */
function estimatePromptTokens(messages: Array<{ content?: unknown }>): number {
  let chars = 0
  for (const m of messages) {
    if (typeof m.content === 'string') chars += m.content.length
  }
  return Math.ceil(chars / 4)
}

function abortedError(): Error {
  const err = new Error('Aborted')
  err.name = 'AbortError'
  return err
}

/** Clear streamed reply text only; thinking stays accumulated across tool rounds. */
function clearStreamedAssistantContent(params: { onDelta: (fullText: string) => void }) {
  params.onDelta('')
}

function preserveIntermediateResponse<TMessage>(
  params: Pick<SharedToolLoopParams<TMessage, unknown>, 'onIntermediateResponse'>,
  round: number,
  content: string,
): void {
  const trimmed = content.trim()
  if (!trimmed) return
  params.onIntermediateResponse?.({ round, content: trimmed })
}

function appendThinkingRound(prefix: string, thinking: string): string {
  if (!thinking.trim()) return prefix
  return `${prefix}${thinking.trim()}\n\n---\n\n`
}

export async function runSharedToolLoop<
  TMessage extends { content?: string | unknown },
  TProviderToolCall,
>(
  params: SharedToolLoopParams<TMessage, TProviderToolCall>,
): Promise<{ content: string; usage?: OllamaChatUsage }> {
  const parseArgs = params.parseArgsForToolResult ?? defaultParseArgs
  // A broken debug sink must never fail the turn it is observing.
  const debug = (event: AgentLoopDebugEvent) => {
    if (!params.onDebugEvent) return
    try {
      params.onDebugEvent(event)
    } catch {
      /* ignore */
    }
  }
  const messages = [...params.initialMessages]
  const runtimeRecalledImages: RecalledImagePayload[] = []
  let lastAssistantText = ''
  let persistedThinkingPrefix = ''
  let lastUsage: OllamaChatUsage | undefined
  const turnTotals: TurnUsageTotals = {
    rounds: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedPromptTokens: 0,
    unreportedRounds: 0,
  }
  /** Prompt size of the last model call; undefined when that call reported no usage. */
  let lastRoundPromptTokens: number | undefined
  const recordRoundUsage = (usage: OllamaChatUsage | undefined) => {
    turnTotals.rounds += 1
    lastRoundPromptTokens = usage?.prompt_eval_count || undefined
    if (!usage) {
      turnTotals.unreportedRounds += 1
      return
    }
    lastUsage = usage
    if (turnTotals.rounds === 1 && usage.prompt_eval_count) {
      turnTotals.firstRoundPromptTokens = usage.prompt_eval_count
    }
    turnTotals.promptTokens += usage.prompt_eval_count ?? 0
    turnTotals.completionTokens += usage.eval_count ?? 0
    turnTotals.cachedPromptTokens += usage.cached_prompt_tokens ?? 0
  }
  const finalUsage = (): OllamaChatUsage | undefined =>
    lastUsage ? { ...lastUsage, turnTotals: { ...turnTotals } } : undefined
  let requiredToolRepromptCount = 0
  let hasExecutedToolInTurn = false
  let hasExecutedRepoActionInTurn = false
  const maxParallelToolCalls = Number.isFinite(params.maxParallelToolCalls)
    ? Math.max(1, Math.floor(params.maxParallelToolCalls!))
    : 10
  /** Tool-result message positions per round, for old-result clearing. */
  const toolResultRecords: Array<{ index: number; round: number; name: string; cleared: boolean }> =
    []
  /** Recalled-image message positions per round, for ephemeral image payloads. */
  const recalledImageRecords: Array<{
    index: number
    round: number
    cleared: boolean
    /** Digest block left in place once the raw pixels are dropped. */
    digest?: string
    /** The model's own notes from the round that saw the pixels. */
    notes?: string
  }> = []
  const recalledImageDigest = (rec: { digest?: string; notes?: string }): string | undefined =>
    rec.notes
      ? `${rec.digest ?? RECALLED_IMAGE_PLACEHOLDER}\nYour notes from the round you saw it: ${rec.notes}`
      : rec.digest
  // The replay keeps the digest the next round would have swapped in, not a generic note.
  const reportUnclearedRecalledImages = (): void => {
    if (!params.onRecalledImageDigest) return
    for (const rec of recalledImageRecords) {
      if (rec.cleared || !messages[rec.index]) continue
      const copy = JSON.parse(JSON.stringify(messages[rec.index])) as TMessage
      stripRecalledImagePayload(
        copy as { content?: unknown; images?: unknown[] },
        recalledImageDigest(rec),
      )
      params.onRecalledImageDigest(rec.index, copy)
    }
  }
  /** Position of the current working-set message, -1 when none is in context. */
  let workingSetIndex = -1
  /** How many streamRound calls may carry raw recalled-image base64 (1 = ephemeral). */
  const keepRecalledImageRounds = params.keepRecalledImageRounds ?? 1

  for (let round = 0; round < params.maxToolRounds; round++) {
    if (params.signal?.aborted) throw abortedError()

    if (
      params.appendToolBudgetWarningReprompt &&
      hasExecutedToolInTurn &&
      round === params.maxToolRounds - 2 &&
      params.maxToolRounds >= 3
    ) {
      params.appendToolBudgetWarningReprompt(messages)
      debug({ t: 'reprompt', round, kind: 'budget-warning' })
    }

    const clearing = params.oldToolResultClearing
    const promptTokensNow =
      clearing?.triggerPromptTokens !== undefined && round > 0
        ? // Ollama can report only the tokens it re-evaluated past its KV cache, so take
          // whichever of the reported and estimated sizes is larger.
          Math.max(lastRoundPromptTokens ?? 0, estimatePromptTokens(messages))
        : undefined
    const underPressure =
      clearing?.triggerPromptTokens === undefined ||
      (promptTokensNow ?? 0) >= clearing.triggerPromptTokens
    if (clearing && round > 0 && underPressure) {
      for (const rec of toolResultRecords) {
        if (rec.cleared) continue
        if (
          !shouldEvictOldToolResult({
            rec,
            currentRound: round,
            keepRecentRounds: clearing.keepRecentRounds,
            keepRecentRoundsByTool: clearing.keepRecentRoundsByTool,
            pinRecentByTool: clearing.pinRecentByTool,
            allRecords: toolResultRecords,
          })
        ) {
          continue
        }
        if (!clearing.shouldClear(rec.name)) continue
        const msg = messages[rec.index] as { content?: unknown } | undefined
        if (!msg || typeof msg.content !== 'string') continue
        if (msg.content.length < clearing.minChars) continue
        debug({
          t: 'cleared',
          round,
          fromRound: rec.round,
          name: rec.name,
          chars: msg.content.length,
          ...(promptTokensNow !== undefined ? { promptTokens: promptTokensNow } : {}),
        })
        msg.content = clearing.placeholder(rec.name, msg.content.length, msg.content)
        rec.cleared = true
      }
    }

    // Ephemeral recalled-image payloads. Raw base64 must reach the model once so it
    // can actually see the image, but re-sending it on every later round is what
    // inflates the context. The payload was pushed at the END of round N, so round
    // N+1 is the first request that carries it; strip before round N+2.
    if (keepRecalledImageRounds >= 0 && round > 0) {
      for (const rec of recalledImageRecords) {
        if (rec.cleared) continue
        if (round - rec.round <= keepRecalledImageRounds) continue
        const msg = messages[rec.index] as { content?: unknown; images?: unknown[] } | undefined
        if (msg) stripRecalledImagePayload(msg, recalledImageDigest(rec))
        rec.cleared = true
        debug({ t: 'image-stripped', round, fromRound: rec.round })
      }
    }

    // Inject working-set cache at top of each round so the model sees current file contents.
    const inject = params.injectWorkingSet
    if (inject && round > 0) {
      const uncleared = toolResultRecords
        .filter((r) => !r.cleared && (r.name === 'read_file' || r.name === 'find_symbols'))
        .map((r) => {
          const msg = messages[r.index] as { content?: unknown } | undefined
          if (typeof msg?.content === 'string') {
            // Extract file path from content (first line typically has the path).
            const firstLine = msg.content.split('\n')[0]
            const m = firstLine?.match(/^\[File:?\s*(.+?)\]/) ?? firstLine?.match(/^(\S+?):/)
            return m ? m[1].trim() : ''
          }
          return ''
        })
        .filter(Boolean)
      const hint = inject(uncleared)
      // One working-set message at a time. Appending a fresh copy every round left every
      // older copy in history, ~1.5k chars per round that were never removed.
      const prev =
        workingSetIndex >= 0
          ? (messages[workingSetIndex] as { content?: unknown } | undefined)
          : undefined
      if (hint && prev?.content === hint) {
        // Already in context; editing nothing keeps the prompt cache intact.
        debug({ t: 'working-set', round, chars: hint.length, unchanged: true })
      } else {
        if (prev) prev.content = WORKING_SET_SUPERSEDED_PLACEHOLDER
        workingSetIndex = -1
        if (hint) {
          workingSetIndex = messages.length
          messages.push({ role: 'user', content: hint } as unknown as TMessage)
          debug({ t: 'working-set', round, chars: hint.length })
        }
      }
    }

    params.onTranscript?.(messages, params.initialMessages.length)
    const { content, thinking, toolCalls, usage, reasoningItems } = await params.streamRound({
      messages,
      signal: params.signal,
      onDelta: (full) => {
        lastAssistantText = full
        params.onDelta(full)
      },
      onThinkingDelta: (fullRound) => {
        params.onThinkingDelta?.(`${persistedThinkingPrefix}${fullRound}`)
      },
    })

    lastAssistantText = content ?? lastAssistantText
    if (lastAssistantText) {
      params.onDelta(lastAssistantText)
    }
    if (thinking.trim()) {
      params.onThinkingDelta?.(`${persistedThinkingPrefix}${thinking}`)
    }

    recordRoundUsage(usage)
    for (const rec of recalledImageRecords) {
      if (rec.cleared || rec.notes !== undefined || round - rec.round !== 1) continue
      rec.notes = recalledImageNotes(content ?? '', thinking)
    }
    const sharedCalls = params.toSharedToolCalls(toolCalls)
    const validCalls = sharedCalls
      .filter((x) => Boolean(x.name))
      .map((x) => ({ shared: x, provider: x.raw as TProviderToolCall }))
    debug({
      t: 'round',
      round,
      promptTokens: usage?.prompt_eval_count,
      cachedTokens: usage?.cached_prompt_tokens,
      completionTokens: usage?.eval_count,
      contentChars: (content ?? '').length,
      thinkingChars: thinking.length,
      toolCalls: validCalls.map((v) => v.shared.name),
    })

    const executeToolCallSafely = async (
      name: string,
      argsRaw: string | Record<string, unknown> | undefined,
    ): Promise<string> => {
      try {
        return await params.executeToolCall(name, argsRaw)
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw error
        }
        const message = error instanceof Error ? error.message : String(error)
        return `Error: ${message}`
      }
    }

    const executeToolCallWithActivity = async (
      name: string,
      argsRaw: string | Record<string, unknown> | undefined,
      id: string,
    ) => {
      const phase = params.toolPhaseForName?.(name) ?? null
      params.onToolPhase?.(phase)
      // `args` lets the busy strip show a timeout countdown for long shell/tool calls.
      params.onToolStart?.({ id, name, phase, args: parseArgs(argsRaw) })
      try {
        return await executeToolCallSafely(name, argsRaw)
      } finally {
        params.onToolFinish?.({ id, name, phase })
      }
    }

    const runSyntheticTool = async (
      name: string,
      argsRaw: string | Record<string, unknown> | undefined,
      callFactory: () => TProviderToolCall,
    ) => {
      const result = await executeToolCallWithActivity(
        name,
        argsRaw,
        `round-${round}-synthetic-${name}`,
      )
      const syntheticCall = callFactory()
      params.appendAssistantWithToolCalls({
        messages,
        content: '',
        thinking: '',
        toolCalls: [syntheticCall],
      })
      params.appendToolResult({
        messages,
        call: syntheticCall,
        name,
        result,
        round,
      })
      hasExecutedToolInTurn = true
      params.onToolResult?.({ name, result, args: parseArgs(argsRaw) })
    }

    if (validCalls.length === 0) {
      stripUrlsFromMessages(messages, params.initialMessages.length)

      const handled = await params.onNoToolCalls?.({
        round,
        messages,
        thinking,
        hasExecutedToolInTurn,
        runSyntheticTool,
      })
      if (handled) {
        preserveIntermediateResponse(params, round, lastAssistantText || content)
        lastAssistantText = ''
        persistedThinkingPrefix = appendThinkingRound(persistedThinkingPrefix, thinking)
        clearStreamedAssistantContent(params)
        continue
      }

      const assistantText = (lastAssistantText || content).trim()
      if (
        params.mustCallTool &&
        !hasExecutedToolInTurn &&
        requiredToolRepromptCount < params.maxRequiredToolReprompts
      ) {
        requiredToolRepromptCount += 1
        params.appendToolRequiredReprompt(messages)
        debug({ t: 'reprompt', round, kind: 'tool-required' })
        preserveIntermediateResponse(params, round, assistantText)
        lastAssistantText = ''
        persistedThinkingPrefix = appendThinkingRound(persistedThinkingPrefix, thinking)
        clearStreamedAssistantContent(params)
        continue
      }
      if (params.mustCallTool && !hasExecutedToolInTurn) {
        throw new Error('Tool-required request was answered without invoking any tool.')
      }
      reportUnclearedRecalledImages()
      return { content: lastAssistantText || content, usage: finalUsage() }
    }

    params.appendAssistantWithToolCalls({
      messages,
      content: content ?? '',
      thinking,
      toolCalls,
      reasoningItems,
    })

    const planEscalation = validCalls.find((v) => v.shared.name === 'enter_plan_mode')
    if (planEscalation) {
      const shared = planEscalation.shared
      const call = planEscalation.provider
      const phase = params.toolPhaseForName?.('enter_plan_mode') ?? null
      params.onToolPhase?.(phase)
      const result = await executeToolCallWithActivity(
        'enter_plan_mode',
        shared.argsRaw,
        `round-${round}-plan`,
      )
      params.appendToolResult({
        messages,
        call,
        name: 'enter_plan_mode',
        result,
        round,
      })
      params.onToolResult?.({
        name: 'enter_plan_mode',
        result,
        args: parseArgs(shared.argsRaw),
      })
      params.onToolPhase?.(null)
      // Refuse (e.g. Team mode) must not flip the composer into Plan.
      const refused = /^\s*error\s*:/i.test(result.trim())
      if (refused) {
        hasExecutedToolInTurn = true
        continue
      }
      params.onEscalateToPlan?.({ messages })
      // Keep the pre-escalation draft instead of discarding it: the UI can show it
      // as a "plan handoff" note rather than making the answer vanish.
      reportUnclearedRecalledImages()
      return { content: lastAssistantText || content, usage: finalUsage() }
    }

    // submit_plan is the end of a Plan turn: once it validates there is nothing left to do,
    // so stop here instead of paying another model round. Other calls in the batch are dropped.
    const planSubmission = validCalls.find((v) => v.shared.name === 'submit_plan')
    if (planSubmission) {
      const shared = planSubmission.shared
      params.onToolPhase?.(params.toolPhaseForName?.('submit_plan') ?? null)
      const result = await executeToolCallWithActivity(
        'submit_plan',
        shared.argsRaw,
        `round-${round}-submit-plan`,
      )
      params.appendToolResult({
        messages,
        call: planSubmission.provider,
        name: 'submit_plan',
        result,
        round,
      })
      hasExecutedToolInTurn = true
      params.onToolResult?.({ name: 'submit_plan', result, args: parseArgs(shared.argsRaw) })
      params.onToolPhase?.(null)
      if (/^\s*error\s*:/i.test(result.trim())) continue
      reportUnclearedRecalledImages()
      return { content: lastAssistantText || content, usage: finalUsage() }
    }

    preserveIntermediateResponse(params, round, content ?? lastAssistantText)

    const executeToolCallForLoop = async (valid: (typeof validCalls)[number], index: number) => {
      return executeToolCallWithActivity(
        valid.shared.name,
        valid.shared.argsRaw,
        `round-${round}-tool-${index}`,
      )
    }

    const commitToolResult = async (valid: (typeof validCalls)[number], result: string) => {
      const shared = valid.shared
      const call = valid.provider
      let resultForLlm = sanitizeImageToolResultForLlm(shared.name, result)
      if (params.trimToolResultForLlm) {
        resultForLlm = params.trimToolResultForLlm(shared.name, resultForLlm)
      }
      const beforeAppendLen = messages.length
      params.appendToolResult({
        messages,
        call,
        name: shared.name,
        result: resultForLlm,
        round,
      })
      for (let i = beforeAppendLen; i < messages.length; i++) {
        toolResultRecords.push({ index: i, round, name: shared.name, cleared: false })
      }
      debug({
        t: 'tool',
        round,
        name: shared.name,
        ...debugArgs(shared.argsRaw),
        resultChars: result.length,
        llmChars: resultForLlm.length,
        head: resultForLlm.slice(0, DEBUG_HEAD_CHARS),
      })
      hasExecutedToolInTurn = true
      if (isSuccessfulRepoActionTool(shared.name, result)) {
        hasExecutedRepoActionInTurn = true
      }
      params.onToolResult?.({
        name: shared.name,
        result,
        args: parseArgs(shared.argsRaw),
      })
      if (params.collectRecalledImages) {
        const recalled = await params.collectRecalledImages({
          name: shared.name,
          argsRaw: shared.argsRaw,
          result,
        })
        if (recalled.length) runtimeRecalledImages.push(...recalled)
      }
    }

    // Execute adjacent read-only calls concurrently, but commit all results in
    // provider order. Any serial tool acts as a barrier for the surrounding batch.
    for (let index = 0; index < validCalls.length;) {
      const current = validCalls[index]!
      if (!isParallelSafeAgentTool(current.shared.name)) {
        const result = await executeToolCallForLoop(current, index)
        await commitToolResult(current, result)
        index += 1
        continue
      }

      const batch = [] as Array<(typeof validCalls)[number]>
      while (
        index + batch.length < validCalls.length &&
        batch.length < maxParallelToolCalls &&
        isParallelSafeAgentTool(validCalls[index + batch.length]!.shared.name)
      ) {
        batch.push(validCalls[index + batch.length]!)
      }

      const results = await Promise.all(
        batch.map((valid, batchIndex) => executeToolCallForLoop(valid, index + batchIndex)),
      )
      for (let batchIndex = 0; batchIndex < batch.length; batchIndex++) {
        await commitToolResult(batch[batchIndex]!, results[batchIndex]!)
      }
      index += batch.length
    }

    if (runtimeRecalledImages.length > 0 && params.appendRuntimeRecalledImages) {
      const consumed = runtimeRecalledImages.splice(0, runtimeRecalledImages.length)
      // keepRecalledImageRounds === 0 → never inject raw bytes (recall stays text-only).
      if (keepRecalledImageRounds !== 0) {
        // Digest left behind once the pixels are dropped, so later rounds still know
        // *what* was looked at (see RecalledImagePayload.digest).
        const digestLines = consumed
          .map((img) => img.digest?.trim())
          .filter((line): line is string => !!line)
        const digestBlock =
          digestLines.length > 0
            ? [RECALLED_IMAGE_DIGEST_HEADER, ...digestLines].join('\n')
            : RECALLED_IMAGE_PLACEHOLDER
        const beforeImagePushLen = messages.length
        params.appendRuntimeRecalledImages(messages, consumed)
        if (keepRecalledImageRounds > 0) {
          for (let i = beforeImagePushLen; i < messages.length; i++) {
            recalledImageRecords.push({ index: i, round, cleared: false, digest: digestBlock })
          }
        }
      }
    }

    params.onToolPhase?.(null)
    lastAssistantText = ''
    persistedThinkingPrefix = appendThinkingRound(persistedThinkingPrefix, thinking)
    clearStreamedAssistantContent(params)
  }

  // Budget exhausted after tool rounds often leaves empty streamed content — ask once for a final reply.
  if (
    !(lastAssistantText || '').trim() &&
    hasExecutedToolInTurn &&
    params.appendToolBudgetExhaustedReprompt
  ) {
    if (params.signal?.aborted) throw abortedError()
    params.appendToolBudgetExhaustedReprompt(messages)
    debug({ t: 'reprompt', round: params.maxToolRounds, kind: 'budget-exhausted' })
    params.onToolPhase?.(null)
    params.onTranscript?.(messages, params.initialMessages.length)
    const wrap = await params.streamRound({
      messages,
      signal: params.signal,
      onDelta: (full) => {
        lastAssistantText = full
        params.onDelta(full)
      },
      onThinkingDelta: (fullRound) => {
        params.onThinkingDelta?.(`${persistedThinkingPrefix}${fullRound}`)
      },
    })
    recordRoundUsage(wrap.usage)
    const text = (wrap.content || lastAssistantText || '').trim()
    const rejectWrapAsRepoTruth =
      params.guardRepoActionTruth && !hasExecutedRepoActionInTurn && Boolean(text)
    // Ignore further tool calls — budget is done; force a user-visible close.
    if (text && !rejectWrapAsRepoTruth) {
      lastAssistantText = text
      params.onDelta(lastAssistantText)
    } else if (rejectWrapAsRepoTruth) {
      lastAssistantText = TOOL_BUDGET_NO_REPO_ACTION_FALLBACK_REPLY
      params.onDelta(lastAssistantText)
    } else {
      lastAssistantText = TOOL_BUDGET_EXHAUSTED_FALLBACK_REPLY
      params.onDelta(lastAssistantText)
    }
  }

  reportUnclearedRecalledImages()
  return { content: lastAssistantText, usage: finalUsage() }
}
