export type ChatRole = 'user' | 'assistant'

/** Composer / turn mode: Agent implements; Ask answers read-only (no plan); Plan explores read-only then proposes steps; Team parallel workers. */
export type AgentChatMode = 'agent' | 'ask' | 'plan' | 'team'

/** Normalize stored/settings values; unknown → agent. */
export function normalizeAgentChatMode(value: unknown): AgentChatMode {
  if (value === 'ask') return 'ask'
  if (value === 'plan') return 'plan'
  if (value === 'team') return 'team'
  return 'agent'
}

/** Plan mode produces a plan artifact; only plan does. */
export function isPlanChatMode(mode: AgentChatMode | string | undefined | null): boolean {
  return mode === 'plan'
}

/** Read-only modes (Ask and Plan) share the mutating-tool filter; agent and team share mutating tools. */
export function isReadOnlyAgentMode(mode: AgentChatMode | string | undefined | null): boolean {
  return mode === 'ask' || mode === 'plan'
}

export function isTeamChatMode(mode: AgentChatMode | string | undefined | null): boolean {
  return mode === 'team'
}

const CHAT_THINK_LEVELS = new Set<LlmThinkLevel>(['off', 'low', 'medium', 'high', 'max', 'on'])

/** Per-chat think level override; undefined = follow the global `llmThinkLevel`. */
export function normalizeChatThinkLevel(value: unknown): LlmThinkLevel | undefined {
  return typeof value === 'string' && CHAT_THINK_LEVELS.has(value as LlmThinkLevel)
    ? (value as LlmThinkLevel)
    : undefined
}

export type PlanStep = {
  id: string
  text: string
  done?: boolean
}

/** Competing approaches (A/B/C, optional D) — user picks one before Approve & Build. */
export type PlanApproach = {
  id: string
  label: string
  summary?: string
  steps: PlanStep[]
}

/** Compact Plan-mode findings carried into Approve & Build so Build skips re-exploration. */
export type PlanResearch = {
  keyFiles: string[]
  findings: string
  searches?: string[]
}

export type PlanArtifact = {
  title: string
  summary?: string
  steps: PlanStep[]
  status: 'draft' | 'approved' | 'built'
  /** Alternative approaches when the model offers A/B/C (+ optional D). */
  approaches?: PlanApproach[]
  /** Selected approach id (A/B/C/D); steps mirror that approach once chosen. */
  selectedApproachId?: string
  /** Research snapshot from Plan exploration (model-authored and/or tool-harvested). */
  research?: PlanResearch
  /** Model prose that came with the plan — lives in the plan file, not the chat bubble. */
  notes?: string
  /** Markdown mirror of this plan inside the chat's project, rewritten on every change. */
  file?: PlanFileRef
}

export type PlanFileRef = {
  projectPath: string
  /** Project-relative, forward slashes (e.g. `.voidcast/plans/2026-10-27-foo.md`). */
  path: string
}

export type FileAttachmentSnapshot = {
  id: string
  name: string
  path: string
  mime: string
  size: number
  ext: string
  content?: string
  truncated?: boolean
  /**
   * Path-only reference (no snapshot text). Added by the coding panel's `＋`
   * tree action: the model receives the path and reads the file itself with
   * `read_file` instead of being handed the contents.
   */
  referenceOnly?: boolean
}

/** Assistant-only progress captured before a tool round replaces the draft reply. */
export type AgentProgressBlock = {
  round: number
  content: string
}

/** See UiMessage.loopTranscript. Messages are in the wire shape of the loop that ran. */
export type LoopTranscript = {
  /** `provider:modelRef` — replayed only to the same model. */
  key: string
  /** Rough size (chars / 4) for the half-the-window replay limit. */
  approxTokens: number
  /** Prompt tokens the provider reported for the turn's last request, when it did. */
  requestTokens?: number
} & (
  | { format: 'ollama'; messages: OllamaApiMessage[] }
  | { format: 'openrouter'; messages: OpenRouterMessage[] }
)

export type TurnToolUse = {
  name: string
  calls: number
  /** Calls whose result started with "Error:". */
  failed: number
  /** What successful calls read or searched (query, URL, MCP tool), for web-type tools only. */
  sources?: string[]
}

export type UiMessage = {
  id: string
  role: ChatRole
  content: string
  /** Assistant only: epoch ms when this turn started (drives the per-bubble duration chip). */
  turnStartedAt?: number
  /** Assistant only: epoch ms when this turn ended (stamped in the run's finally block). */
  turnEndedAt?: number
  /** Assistant only: USD the turn's main-model rounds cost, when the provider reports it. */
  turnCostUsd?: number
  /**
   * Assistant only: streamed model reasoning (Ollama `thinking` / OpenRouter `reasoning`).
   * Shown above the main reply when non-empty.
   */
  thinking?: string
  /** Assistant only: intermediate drafts produced before a subsequent tool round. */
  agentProgress?: AgentProgressBlock[]
  /**
   * User only: this message aborted a running agent turn to redirect it (steer).
   */
  steered?: boolean
  /**
   * Assistant only: this reply was the agent-mode answer that triggered a plan-mode
   * escalation. Kept on screen (not discarded) as context before the plan turn.
   */
  planHandoffDraft?: boolean
  /** Raw base64 for Ollama `images` (no data-URL prefix). User messages only. */
  images?: string[]
  /** Parallel MIME types for rendering (e.g. image/png). Not persisted (see chatSessionsStorage strip). */
  imageMimes?: string[]
  /** Optional original image file names, parallel with `images`. */
  imageNames?: string[]
  /** Optional original absolute file paths (when available), parallel with `images`. */
  imagePaths?: string[]
  /** Persisted file attachments for user messages. */
  fileAttachments?: FileAttachmentSnapshot[]
  /** Assistant-generated image URLs (persisted for chat history rendering/fallback). */
  generatedImageUrls?: string[]
  /** Assistant-generated local image file paths (desktop source-of-truth). */
  generatedImagePaths?: string[]
  /** Assistant-generated local audio file paths (TTS / saved music). */
  generatedAudioPaths?: string[]
  /** Assistant only: structured plan from Plan mode (editable until approved/built). */
  plan?: PlanArtifact
  /**
   * Assistant only: collapsible sub-agent activity card for this turn
   * (vision / explore / coding workers). Anchored to the reply so it stays
   * in timeline order after later user prompts.
   */
  subAgentActivity?: SubAgentPanelState
  /**
   * Assistant only: every tool called this turn, by name, in first-call order.
   * Absent on turns that ran without tools offered and on messages older than this field.
   */
  turnTools?: TurnToolUse[]
  /**
   * Assistant only: the turn as sent (user message and every round), replayed verbatim in
   * later turns. Removed for good once the turn falls back to its tool record.
   */
  loopTranscript?: LoopTranscript
  /**
   * Assistant only: tool-log evidence for Agent/Team coding turns (files, shell, git).
   * Language-neutral; derived from CodingTurnLog, not assistant prose.
   */
  codingTurnEvidence?: {
    filesChanged: number
    filePaths?: string[]
    commandsRun: number
    commandSummaries?: string[]
    gitMutations: number
    gitSummaries?: string[]
    hadRepoAction: boolean
    hadAnyToolEvents: boolean
  }
}

import type { CodingContextMemo } from '@/lib/codingContextMemo'
import type { OllamaApiMessage } from '@/lib/ollama'
import type { OpenRouterMessage } from '@/lib/openrouter'
import type { LlmThinkLevel } from '@/lib/settings'
import type { ImageVisionCache } from '@/lib/imageVisionCache'
import type { SubAgentPanelState } from '@/lib/subAgentPanelState'

export type ChatSessionMessage = UiMessage

export type ChatSession = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: ChatSessionMessage[]
  /** Think level picked in this chat's composer. Missing = follow the global default. */
  thinkLevel?: LlmThinkLevel
  /**
   * Agent mode owned by this chat (agent / ask / plan / team).
   * Hydration back-fills legacy sessions from `settings.agentMode`; afterwards
   * `settings.agentMode` only seeds brand-new chats, so plan mode can never leak
   * onto whichever chat happens to be on screen.
   */
  agentMode?: AgentChatMode
  /**
   * Scoped LLM pin (`provider:modelId`, same format as `pinnedModels`) this chat is locked
   * to — written and cleared by the chat-header padlock. Absent means the chat follows the
   * app-level model from Options, live.
   */
  model?: string
  /**
   * Internal compressed memory for long chats.
   * Never rendered as a visible chat message.
   */
  hiddenContextSummary?: string
  /**
   * Messages before this index are omitted from the LLM payload when
   * hiddenContextSummary is set (still visible in the chat UI).
   */
  contextCompressedThroughIndex?: number
  /** Coding tool context for this session (files read, failures, commands, etc.). */
  codingContextMemo?: CodingContextMemo
  /** Project path this memo was built against; invalidated when settings path changes. */
  codingProjectPath?: string
  /** Sub-agent vision descriptions keyed by image catalog key (path or base64 prefix). */
  imageVisionCache?: ImageVisionCache
  /**
   * Sticky multi-session id while auto-save is off: lives in memory/sidebar so you can
   * return after switching chats; omitted from IndexedDB until the user hits Save.
   */
  unsaved?: boolean
}

export type ChatSessionsState = {
  sessions: ChatSession[]
  activeSessionId: string | null
}
