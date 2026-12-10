import { getLlmProvider } from '@/lib/llmProviders'
import type { OllamaApiMessage } from '@/lib/ollama'
import type { OpenRouterContentPart, OpenRouterMessage } from '@/lib/openrouter'
import type { AppSettings } from '@/lib/settings'
import type { LoopTranscript, UiMessage } from '@/types/chat'

/**
 * A turn as it was sent — the user message (runtime tail and tool record included) and every
 * round after it — kept so later turns can replay it verbatim. Verbatim is the point: the next
 * request then starts byte-identical to the previous one, and the provider's prompt cache holds.
 */

/** Earlier turns are replayed while the request stays within this share of the context window. */
export const LOOP_REPLAY_MAX_RATIO = 0.5

/**
 * After this long without a request the provider's prompt cache is cold (Anthropic's default
 * lifetime is 5 minutes), so dropping older replays costs no cache and the first request after
 * the pause pays for less. The newest turn still goes back whole, for "continue".
 */
export const LOOP_REPLAY_IDLE_MS = 5 * 60_000

const IMAGE_NOTE =
  '[Image(s) were attached here; they are not repeated. Use image_recall to look again.]'

/** Which model a transcript belongs to: replaying it to another model would mix wire formats. */
export function loopTranscriptKey(
  settings: Pick<AppSettings, 'llmProvider'> & Record<string, unknown>,
): string {
  const ref = getLlmProvider(settings.llmProvider)?.currentModelRef(settings as never) ?? ''
  return `${settings.llmProvider}:${ref}`
}

export function approxTranscriptTokens(messages: readonly unknown[]): number {
  return Math.ceil(JSON.stringify(messages).length / 4)
}

function withoutImagesOllama(m: OllamaApiMessage): OllamaApiMessage {
  if (m.role !== 'user' || !m.images?.length) return m
  return { role: 'user', content: m.content ? `${m.content}\n\n${IMAGE_NOTE}` : IMAGE_NOTE }
}

function withoutImagesOpenRouter(m: OpenRouterMessage): OpenRouterMessage {
  if (m.role !== 'user' || typeof m.content === 'string') return m
  if (!m.content.some((p) => p.type === 'image_url')) return m
  const parts: OpenRouterContentPart[] = m.content.filter((p) => p.type === 'text')
  parts.push({ type: 'text', text: IMAGE_NOTE })
  return { role: 'user', content: parts }
}

/**
 * The transcript without any reasoning, for a turn that runs with thinking Off: a strict
 * server may reject reasoning fields or items in a request that asks for none.
 */
export function transcriptWithoutReasoning(t: LoopTranscript): LoopTranscript {
  const strip = <T>(m: T): T => {
    const r = m as Record<string, unknown>
    if (r.role !== 'assistant') return m
    const { thinking: _t, reasoning: _r, reasoning_content: _rc, reasoning_items: _ri, ...rest } = r
    return rest as T
  }
  return t.format === 'ollama'
    ? { ...t, messages: t.messages.map(strip) }
    : { ...t, messages: t.messages.map(strip) }
}

/** An assistant tool call with no result yet (Stop mid-round): every API rejects it. */
function dropUnansweredToolCalls<T>(messages: T[]): T[] {
  const out = [...messages]
  while (out.length) {
    const last = out[out.length - 1] as { role?: string; tool_calls?: unknown[] }
    if (last.role === 'assistant' && last.tool_calls?.length) out.pop()
    else break
  }
  return out
}

/**
 * The transcript to store, from the loop's own messages starting at the as-sent user message.
 * Images leave (they live one turn, as everywhere else). Reasoning stays, text or signed: it
 * was in every later request of the turn, and dropping it would break the cache right there.
 */
export function sanitizeTranscriptForStorage(
  key: string,
  format: LoopTranscript['format'],
  messages: readonly unknown[],
): LoopTranscript | undefined {
  if (!messages.length) return undefined
  if (format === 'ollama') {
    const clean = dropUnansweredToolCalls(
      (messages as OllamaApiMessage[]).map((m) => withoutImagesOllama(m)),
    )
    return clean.length
      ? { key, format, messages: clean, approxTokens: approxTranscriptTokens(clean) }
      : undefined
  }
  const clean = dropUnansweredToolCalls(
    (messages as OpenRouterMessage[]).map((m) => withoutImagesOpenRouter(m)),
  )
  return clean.length
    ? { key, format, messages: clean, approxTokens: approxTranscriptTokens(clean) }
    : undefined
}

/**
 * Assistant messages whose transcript can be replayed now, oldest first. Replays must form an
 * unbroken run up to the newest turn: a transcript for another model ends the run, and it and
 * everything older fall back to the tool record.
 */
export function replayCandidates(history: readonly UiMessage[], key: string): UiMessage[] {
  const out: UiMessage[] = []
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.role !== 'assistant') continue
    if (!m.loopTranscript || m.loopTranscript.key !== key) break
    // The transcript replaces its user message, so that message must be in the slice too.
    if (history[i - 1]?.role !== 'user') break
    out.unshift(m)
  }
  return out
}

/** Transcripts that exist but will not be replayed: the caller drops them for good. */
export function transcriptsToCollapse(
  history: readonly UiMessage[],
  keep: ReadonlySet<string>,
): string[] {
  return history
    .filter((m) => m.role === 'assistant' && m.loopTranscript && !keep.has(m.id))
    .map((m) => m.id)
}

/** Rough tokens of plain text, the same chars / 4 the transcripts use. */
function approxTextTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/**
 * Which transcripts to replay this turn (by assistant message id). The size of the coming
 * request starts from the newest turn's last request, which already counts the system prompt,
 * tools and every replay, plus its reply and the new message. While that is over half the
 * window, the oldest replay falls back to its tool record, so the newest turns stay whole.
 * Without a measured size it is estimated from the text.
 */
export function planLoopReplay(opts: {
  /** History after the compressed part, without this turn's user message. */
  history: readonly UiMessage[]
  key: string
  maxTokens: number
  newUserText: string
  ratio?: number
  /** Now, in ms; with `idleMs`, a pause longer than that keeps only the newest turn. */
  now?: number
  idleMs?: number
}): Set<string> {
  const candidates = replayCandidates(opts.history, opts.key)
  if (!candidates.length || !(opts.maxTokens > 0)) return new Set()
  const limit = (opts.ratio ?? LOOP_REPLAY_MAX_RATIO) * opts.maxTokens
  const newest = candidates[candidates.length - 1]
  const measured = newest.loopTranscript?.requestTokens
  const replayIds = new Set(candidates.map((m) => m.id))
  let estimate =
    measured && measured > 0
      ? measured + approxTextTokens(newest.content) + approxTextTokens(opts.newUserText)
      : candidates.reduce((n, m) => n + (m.loopTranscript?.approxTokens ?? 0), 0) +
        opts.history.reduce(
          (n, m, i) =>
            replayIds.has(m.id) || replayIds.has(opts.history[i + 1]?.id ?? '')
              ? n + (m.role === 'assistant' ? approxTextTokens(m.content) : 0)
              : n + approxTextTokens(m.content),
          0,
        ) +
        approxTextTokens(opts.newUserText)
  let first = 0
  const endedAt = newest.turnEndedAt
  const idle =
    opts.now !== undefined &&
    opts.idleMs !== undefined &&
    typeof endedAt === 'number' &&
    opts.now - endedAt > opts.idleMs
  // Cold cache: older replays would be paid as new input anyway, so they fall back now.
  while (idle && first < candidates.length - 1) {
    estimate -= candidates[first].loopTranscript?.approxTokens ?? 0
    first++
  }
  while (estimate > limit && first < candidates.length) {
    estimate -= candidates[first].loopTranscript?.approxTokens ?? 0
    first++
  }
  return new Set(candidates.slice(first).map((m) => m.id))
}
