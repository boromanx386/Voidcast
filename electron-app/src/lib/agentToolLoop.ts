import type { OllamaChatUsage, TurnUsageTotals } from '@/lib/ollama'
import type { AgentToolUiPhase } from '@/lib/agentToolPhase'
import {
  isParallelSafeAgentTool,
  isSuccessfulRepoActionTool,
  TOOL_BUDGET_EXHAUSTED_FALLBACK_REPLY,
  TOOL_BUDGET_NO_REPO_ACTION_FALLBACK_REPLY,
} from '@/lib/agentToolUtils'
import { sanitizeImageToolResultForLlm } from '@/lib/openrouterImage'
import type { ProviderReasoningItem } from '@/lib/openrouter'

/**
 * Fallback text when a recalled image payload is dropped and no per-image
 * digest is available.
 */
export const RECALLED_IMAGE_PLACEHOLDER =
  '[Recalled image payload was shown in an earlier round. Call image_recall again if you need to look at the image.]'

/** Header for the digest block that replaces dropped image pixels. */
export const RECALLED_IMAGE_DIGEST_HEADER =
  '[Raw image pixels were dropped from this turn to save context. What you looked at:]'

/** Carried by the raw recalled-image payload itself (agents append it). */
export const RECALLED_IMAGE_ROUND_MESSAGE =
  'Recalled image(s) attached — visible for the next two rounds. Write down what you need from them within that time (what you see, numbers, text, layout, problems); the pixels are then removed and only your notes remain. Call image_recall again if you need another look later.'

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

/** A recalled image pushed into the conversation. */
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
 * (recalledImageRecords) stays valid.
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
    // The last text part is the image note; a tool result keeps its own text before it.
    const textPart = kept.filter((p) => p?.type === 'text').pop()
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
  /**
   * Put recalled pixels into the conversation. Return the indices of messages that now carry
   * them when an existing message was changed (e.g. the image_recall tool result); otherwise
   * every message appended by the call is tracked.
   */
  appendRuntimeRecalledImages?: (
    messages: TMessage[],
    recalled: RecalledImagePayload[],
  ) => number[] | void
  collectRecalledImages?: (ctx: {
    name: string
    argsRaw: string | Record<string, unknown> | undefined
    result: string
  }) => RecalledImagePayload[] | Promise<RecalledImagePayload[]>
  /**
   * How many streamRound calls may carry the raw recalled-image base64 payload.
   * 2 (default): pixels stay for the two rounds right after image_recall, then
   * the message becomes its digest. 1 = ephemeral (one round), 0 = never
   * inject raw bytes (text-only recall), -1 = legacy (bytes stay for the
   * whole turn).
   */
  keepRecalledImageRounds?: number
  /**
   * The conversation exactly as the next request sends it, called before every model call.
   * `initialLength` is where this turn's rounds start, so the caller can keep them for
   * replay in later turns. Copy what you keep: the loop goes on mutating this array.
   */
  onTranscript?: (messages: readonly TMessage[], initialLength: number) => void
  /**
   * A recalled image that still carries pixels at the end of the turn: replace
   * it with its digest version in the stored replay, so the next turn starts
   * from what the last request already contained (minus the pixels).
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
  /** Called at the start of each tool round; returns a user message to append. Empty string = skip. */
  injectWorkingSet?: () => string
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
  const recordRoundUsage = (usage: OllamaChatUsage | undefined) => {
    turnTotals.rounds += 1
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
  /** Recalled-image message positions per round. */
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
  /** Last injected message, so an unchanged one is not appended again. */
  let lastInjected = ''
  /** Rounds a recalled image's pixels may ride along (2 by default; -1 = whole turn). */
  const keepRecalledImageRounds = params.keepRecalledImageRounds ?? 2
  /** Strip expired image payloads before a request; `round` is where the age counts from. */
  const stripExpiredRecalledImages = (round: number) => {
    if (keepRecalledImageRounds < 0) return
    for (const rec of recalledImageRecords) {
      if (rec.cleared) continue
      if (round - rec.round <= keepRecalledImageRounds) continue
      const msg = messages[rec.index] as { content?: unknown; images?: unknown[] } | undefined
      if (msg) stripRecalledImagePayload(msg, recalledImageDigest(rec))
      rec.cleared = true
      debug({ t: 'image-stripped', round, fromRound: rec.round })
    }
  }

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

    // Expired recalled-image payloads. Raw base64 must reach the model so it can
    // actually see the image, but keeping every recall's bytes inflates the
    // context. The payload was pushed at the END of round N, so round N+1 is the
    // first request that carries it; with the default it stays for two rounds
    // and is stripped before round N+3, keeping the cache break small.
    if (round > 0) stripExpiredRecalledImages(round)

    // A round's injection (worker blackboard, steer) is appended, never rewritten: a sent
    // message that changes later breaks the prompt cache from that point on, and servers that
    // resume only from checkpoints then read the whole context again.
    const inject = params.injectWorkingSet
    if (inject && round > 0) {
      const hint = inject()
      if (hint && hint !== lastInjected) {
        messages.push({ role: 'user', content: hint } as unknown as TMessage)
        debug({ t: 'working-set', round, chars: hint.length })
      }
      lastInjected = hint || lastInjected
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
    // Notes refresh while the pixels are still in context, so the digest left
    // behind carries the latest round's notes, not just the first one's.
    for (const rec of recalledImageRecords) {
      if (rec.cleared || round - rec.round < 1) continue
      if (keepRecalledImageRounds < 2 && rec.notes !== undefined) continue
      const notes = recalledImageNotes(content ?? '', thinking)
      if (notes) rec.notes = notes
      else if (rec.notes === undefined && round - rec.round === 1) rec.notes = notes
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
      params.appendToolResult({
        messages,
        call,
        name: shared.name,
        result: resultForLlm,
        round,
      })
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
        const changed = params.appendRuntimeRecalledImages(messages, consumed)
        if (keepRecalledImageRounds !== -1) {
          const indices = Array.isArray(changed)
            ? changed
            : Array.from(
                { length: messages.length - beforeImagePushLen },
                (_, k) => beforeImagePushLen + k,
              )
          for (const i of indices) {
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
    stripExpiredRecalledImages(params.maxToolRounds)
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
