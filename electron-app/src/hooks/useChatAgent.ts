import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react'
import { buildAgentTurnContext } from '@/lib/buildAgentTurnContext'
import { uid } from '@/lib/chatUid'
import { invokeReadCodingFile } from '@/lib/codingTools'
import type { PendingChatImage } from '@/lib/chatImageCatalog'
import { applyAgentToolResult, type AgentToolResultPayload } from '@/lib/applyAgentToolResult'
import { compressConversationContext } from '@/lib/contextCompress'
import {
  CONTEXT_COMPRESS_RATIO_RESET,
  estimateContextUsage,
  estimateContextUsageAfterCompression,
  restoredHistoryNeedsCompression,
} from '@/lib/contextUsage'
import { resolveContextLimit } from '@/lib/contextLimit'
import type { CodingContextMemo, CodingFileCache } from '@/lib/codingContextMemo'
import {
  applyTurnSummary,
  buildCodingTurnSummary,
  buildCodingTurnSummaryDetails,
  buildPlanHandoffContextHint,
  buildPlanHandoffUiDraftContent,
  dropMemoPaths,
  emptyCodingContextMemo,
  findGoneMemoPaths,
  emptyCodingFileCache,
  emptyCodingTurnLog,
  recordCodingToolInTurnLog,
  summarizeCodingTurnEvidence,
} from '@/lib/codingContextMemo'
import { isImplementAgentMode } from '@/lib/agentToolUtils'
import { filterProcessesForAgent, type ActiveCodingProcess } from '@/lib/codingActiveProcesses'
import { mergeImageVisionCache, type ImageVisionCache } from '@/lib/imageVisionCache'
import { activeCustomEndpointFields } from '@/lib/llmProviders'
import { applyScopedModelToSettings, currentPinnedModelId } from '@/lib/pinnedModels'
import { resolveModelSampling } from '@/lib/modelSampling'
import { cancelActiveMcpCalls } from '@/lib/mcpTools'
import { stopSessionRun } from '@/lib/sessionRunControl'
import { touchMemoryUsage } from '@/lib/longMemoryStorage'
import { runOllamaChatWithTools } from '@/lib/ollamaAgent'
import {
  applyPlanProgressUpdate,
  attachResearchToPlan,
  emptyPlanResearchHarvest,
  extractPlanArtifactFromReply,
  finalizePlanAfterBuild,
  formatPlanForBuildPrompt,
  formatPlanForRevisePrompt,
  harvestPlanToolIntoBuffer,
  planArtifactFromSubmitArgs,
  planHasResearch,
  reopenPlanAsDraft,
  stripPlanJsonFenceFromContent,
  withPlanFile,
  type PlanResearchHarvest,
} from '@/lib/planArtifact'
import { schedulePlanFileWrite } from '@/lib/planFile'
import { anyToolEnabled } from '@/lib/toolDefinitions'
import { type AgentToolUiPhase } from '@/lib/agentToolPhase'
import { isTimeoutMessage, readToolTimeoutSec } from '@/lib/turnTimer'
import { streamOllamaChat, isThinkingUiEnabled, type OllamaChatUsage } from '@/lib/ollama'
import { runOpenRouterChatWithTools } from '@/lib/openrouterAgent'
import { isClaudeAgentBridgeUrl, resolveCloudLlmChatConfig } from '@/lib/cloudLlm'
import { createAgentDebugSink } from '@/lib/agentDebugLog'
import { ollamaMessagesToOpenRouter, streamOpenRouterChat } from '@/lib/openrouter'
import { playNotificationSound } from '@/lib/notificationSounds'
import { notifyAgentDone } from '@/lib/agentDoneNotification'
import {
  getOpenRouterImageProfile,
  loadSettings,
  type AppSettings,
  type LlmThinkLevel,
} from '@/lib/settings'
import type { SubAgentUiCallbacks } from '@/lib/subAgent'
import {
  applyCodingDone,
  applyCodingEvent,
  applyCodingStart,
  applyVisionDone,
  applyVisionProgress,
  applyVisionStart,
  closeSubAgentPanel,
  emptySubAgentPanelState,
  setSubAgentPanelCollapsed as setSubAgentPanelCollapsedState,
  type SubAgentPanelState,
} from '@/lib/subAgentPanelState'
import { createWorkerSteerQueue, pushWorkerSteer } from '@/lib/workerSteer'
import { buildSteerCourseCorrectionText, toConversationTurns } from '@/lib/chatHints'
import { resolveGeneratedImageOutputDir } from '@/lib/saveImage'
import {
  COMPRESSION_KEEP_MAX_RATIO,
  contextWindowAfterEdit,
  historyBeforeCurrentUserTurn,
  pickCompressionKeepFrom,
  resolveContextCompressedThroughIndex,
  sliceUiHistoryForContext,
  type ContextWindow,
} from '@/lib/chatMessages'
import {
  DRAFT_RUNTIME_KEY,
  isRealSessionRuntimeKey,
  MAX_CONCURRENT_AGENT_RUNS,
  sessionAgentStore,
  useSessionAgentSlot,
  type SessionAgentKeyHandle,
} from '@/lib/sessionAgentStore'
import type {
  AgentChatMode,
  FileAttachmentSnapshot,
  PlanArtifact,
  TurnToolUse,
  UiMessage,
} from '@/types/chat'
import { recordTurnToolUse } from '@/lib/turnToolRecord'
import {
  loopTranscriptKey,
  planLoopReplay,
  sanitizeTranscriptForStorage,
  transcriptsToCollapse,
} from '@/lib/loopTranscript'
import { normalizeAgentChatMode } from '@/types/chat'
import type { TerminalLine } from '@/types/coding'
import type { TtsReadOptions } from '@/hooks/useTtsPlayback'
import { spokenBriefAvailable } from '@/lib/spokenBrief'

export type UseChatAgentDeps = {
  settings: AppSettings
  effectivePdfOutputDir: string

  /**
   * Runtime key for the visible chat: session id or DRAFT_RUNTIME_KEY.
   * Agent runs bind to a mutable handle so draft → session rekey mid-run works.
   */
  runtimeKey: string
  /** Latest runtime key (view) — used to gate coding-panel side effects while backgrounded. */
  runtimeKeyRef: MutableRefObject<string>

  hiddenContextSummary: string
  setHiddenContextSummary: (summary: string) => void
  contextCompressedThroughIndex: number
  setContextCompressedThroughIndex: (index: number) => void
  imageVisionCache: ImageVisionCache
  setImageVisionCache: Dispatch<SetStateAction<ImageVisionCache>>
  codingContextMemo: CodingContextMemo
  codingContextMemoRef: MutableRefObject<CodingContextMemo>
  codingFileCacheRef: React.MutableRefObject<CodingFileCache>
  /** Live per-chat think level (undefined = global) — read at send time. */
  thinkLevelRef: MutableRefObject<LlmThinkLevel | undefined>
  /** Live per-chat agent mode — read at send time so the sender's chat wins. */
  activeAgentModeRef: MutableRefObject<AgentChatMode>
  /** Live per-chat model pin (`provider:modelId`) — read at send time. */
  activeModelIdRef: MutableRefObject<string>
  /**
   * Folder bound to the chat that owns a run, resolved by its runtime key. Reading it
   * from settings would give the app default (or another chat's folder) for a
   * background run.
   */
  codingProjectPathForRuntimeKey: (runtimeKey: string) => string
  onContextCompressed?: (params: {
    summary: string
    throughIndex: number
    activeSessionId: string | null
  }) => void
  /**
   * Persist coding memo for a non-visible session (background agent).
   * Visible session still uses setCodingContextMemo.
   */
  patchSessionCodingMemo?: (sessionId: string, action: SetStateAction<CodingContextMemo>) => void
  /**
   * Auto-save: allocate a session id for the draft and rekey the runtime before
   * the first message turns into a mid-run draft → id transition race.
   */
  claimSessionIdForDraft?: () => string | null
  /**
   * Persist agent mode onto the chat that owns a run (background runs included).
   * The session owns the mode; the viewed chat's composer only mirrors it.
   */
  setAgentModeForSession?: (sessionId: string, mode: AgentChatMode) => void
  /** Composer-mode target for plan actions (approve / revise) — the session on screen. */
  setAgentModeForActiveChat?: (mode: AgentChatMode) => void
  /** Persist vision-cache entries onto the chat that owns a run (background included). */
  patchSessionImageVision?: (sessionId: string, entries: ImageVisionCache) => void

  pendingImages: PendingChatImage[]
  setPendingImages: Dispatch<SetStateAction<PendingChatImage[]>>
  pendingFiles: FileAttachmentSnapshot[]
  setPendingFiles: Dispatch<SetStateAction<FileAttachmentSnapshot[]>>
  input: string
  setInput: (value: string) => void

  onRead: (msg: UiMessage, opts?: TtsReadOptions) => Promise<void>
  ttsOk: boolean | null
  /** Live clone reference for local TTS (generate_tts). */
  ttsCloneRef?: { blob: Blob; fileName: string } | null
  /** Live voice anchor for local TTS design mode. */
  ttsVoiceAnchor?: import('@/lib/voiceAnchorStorage').StoredVoiceAnchor | null

  refreshLongMemories: () => void | Promise<void>
  activeSessionUseLongMemory: boolean

  setCodingContextMemo: Dispatch<SetStateAction<CodingContextMemo>>
  setCodingTerminalFeed: Dispatch<SetStateAction<TerminalLine[]>>
  setCodingFileTreeNonce: Dispatch<SetStateAction<number>>
  setCodingGitNonce: Dispatch<SetStateAction<number>>
  revealCodingFile: (path: string) => void
  activeCodingProcesses: ActiveCodingProcess[]

  onSessionDirty: () => void
}

export type OnSendOptions = {
  text?: string
  /** Short user-bubble label shown instead of `text` (build prompt stays internal). */
  displayText?: string
  history?: UiMessage[]
  skipAddUserMsg?: boolean
  /** Override settings.agentMode for this turn (Approve → Build: Agent, or Team if already selected). */
  forceAgentMode?: AgentChatMode
  /** Model pin (`provider:modelId`) for this turn — plan handoff keeps its run's model. */
  forceModel?: string
  /** Think level for this turn, ahead of the chat's own pick (control API). */
  forceThinkLevel?: LlmThinkLevel
  /** OpenRouter provider slug for this turn only; ignored when the turn runs on another provider. */
  forceOpenRouterProvider?: string
  /** After a successful build turn, mark this plan message as built. */
  buildFromPlanMessageId?: string
  /** enter_plan_mode handoff: reuse attachments from the last user message in history. */
  planHandoff?: boolean
  /** Prior agent-turn exploration text injected into the Plan turn system/tools hint. */
  planHandoffContext?: string
  /**
   * Agent-mode reply kept on screen when escalating to Plan.
   * UI only — not included in the Plan turn's LLM history.
   */
  planHandoffUiDraft?: UiMessage
  /**
   * Summary state for this turn when the caller just changed it: the hook's values are
   * still the previous render's until React commits.
   */
  contextWindow?: ContextWindow
  /**
   * Mid-turn course correction: model gets a steer prefix; bubble stays plain user text.
   * Caller must abort the active run first (`onSteer` / `onStop`) so `busy` is clear.
   */
  steer?: boolean
  /**
   * Bind this turn to an exact session runtime key instead of re-deriving it
   * from the currently viewed chat (`claimSessionIdForDraft` returns the *active*
   * session, which is not necessarily the one this turn belongs to).
   * Required for the internal plan-mode escalation, which re-enters `onSend`
   * while the escalating chat may be in the background.
   */
  sessionKey?: string
}

function reopenPlanAsDraftAndSync(plan: PlanArtifact): PlanArtifact {
  const next = reopenPlanAsDraft(plan)
  schedulePlanFileWrite(next)
  return next
}

function finalizePlanAndSync(plan: PlanArtifact): PlanArtifact {
  const next = finalizePlanAfterBuild(plan)
  schedulePlanFileWrite(next)
  return next
}

function lastUserMessage(history: UiMessage[]): UiMessage | undefined {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i]?.role === 'user') return history[i]
  }
  return undefined
}

function attachmentsFromUserMessage(msg: UiMessage): {
  queued: PendingChatImage[]
  queuedFiles: FileAttachmentSnapshot[]
} {
  const queued: PendingChatImage[] = []
  if (msg.images?.length) {
    msg.images.forEach((base64, i) => {
      queued.push({
        base64,
        mime: msg.imageMimes?.[i] || 'image/jpeg',
        name: msg.imageNames?.[i] || '',
        path: msg.imagePaths?.[i] || '',
        kind: 'attachment',
      })
    })
  }
  return {
    queued,
    queuedFiles: msg.fileAttachments ?? [],
  }
}

function sessionIdFromRuntimeKey(key: string): string | null {
  return isRealSessionRuntimeKey(key) ? key : null
}

function resolveAction<T>(prev: T, action: SetStateAction<T>): T {
  return typeof action === 'function' ? (action as (p: T) => T)(prev) : action
}

export function useChatAgent(deps: UseChatAgentDeps) {
  const {
    settings,
    effectivePdfOutputDir,
    runtimeKey,
    runtimeKeyRef,
    hiddenContextSummary,
    setHiddenContextSummary,
    contextCompressedThroughIndex,
    setContextCompressedThroughIndex,
    imageVisionCache,
    setImageVisionCache,
    codingContextMemo,
    codingContextMemoRef,
    codingFileCacheRef,
    thinkLevelRef,
    activeAgentModeRef,
    activeModelIdRef,
    codingProjectPathForRuntimeKey,
    onContextCompressed,
    patchSessionCodingMemo,
    claimSessionIdForDraft,
    setAgentModeForSession,
    setAgentModeForActiveChat,
    patchSessionImageVision,
    pendingImages,
    setPendingImages,
    pendingFiles,
    setPendingFiles,
    input,
    setInput,
    onRead,
    ttsOk,
    ttsCloneRef,
    ttsVoiceAnchor,
    refreshLongMemories,
    activeSessionUseLongMemory,
    setCodingContextMemo,
    setCodingTerminalFeed,
    setCodingFileTreeNonce,
    setCodingGitNonce,
    revealCodingFile,
    activeCodingProcesses,
    onSessionDirty,
  } = deps

  const slot = useSessionAgentSlot(runtimeKey)

  const setMessages = useCallback<Dispatch<SetStateAction<UiMessage[]>>>(
    (action) => sessionAgentStore.setMessages(runtimeKey, action),
    [runtimeKey],
  )
  const setBusy = useCallback(
    (busy: boolean) => sessionAgentStore.update(runtimeKey, { busy }),
    [runtimeKey],
  )
  const setError = useCallback<Dispatch<SetStateAction<string | null>>>(
    (action) => {
      const prev = sessionAgentStore.getSnapshot(runtimeKey).error
      const error = resolveAction(prev, action)
      sessionAgentStore.update(runtimeKey, { error })
    },
    [runtimeKey],
  )
  const setToolPhase = useCallback(
    (toolPhase: AgentToolUiPhase | null) => sessionAgentStore.update(runtimeKey, { toolPhase }),
    [runtimeKey],
  )
  const setContextUsageInfo = useCallback<
    Dispatch<SetStateAction<(typeof slot)['contextUsageInfo']>>
  >(
    (action) => {
      const prev = sessionAgentStore.getSnapshot(runtimeKey).contextUsageInfo
      sessionAgentStore.update(runtimeKey, {
        contextUsageInfo: resolveAction(prev, action),
      })
    },
    [runtimeKey],
  )
  const setContextWarnDismissed = useCallback<Dispatch<SetStateAction<boolean>>>(
    (action) => {
      const prev = sessionAgentStore.getSnapshot(runtimeKey).contextWarnDismissed
      sessionAgentStore.update(runtimeKey, {
        contextWarnDismissed: resolveAction(prev, action),
      })
    },
    [runtimeKey],
  )
  const setContextCompressBusy = useCallback(
    (contextCompressBusy: boolean) => sessionAgentStore.update(runtimeKey, { contextCompressBusy }),
    [runtimeKey],
  )
  const setToolResultBanner = useCallback<
    Dispatch<SetStateAction<(typeof slot)['toolResultBanner']>>
  >(
    (action) => {
      const prev = sessionAgentStore.getSnapshot(runtimeKey).toolResultBanner
      sessionAgentStore.update(runtimeKey, {
        toolResultBanner: resolveAction(prev, action),
      })
    },
    [runtimeKey],
  )
  const patchSubAgentPanel = useCallback(
    (reducer: (prev: SubAgentPanelState) => SubAgentPanelState) => {
      sessionAgentStore.update(runtimeKey, (prev) => ({
        ...prev,
        subAgentPanel: reducer(prev.subAgentPanel),
      }))
    },
    [runtimeKey],
  )
  const setSubAgentPanelOpen = useCallback(
    (open: boolean) => {
      if (!open) {
        patchSubAgentPanel((p) => closeSubAgentPanel(p))
        return
      }
      patchSubAgentPanel((p) => ({ ...p, open: true }))
    },
    [patchSubAgentPanel],
  )
  const setSubAgentPanelCollapsed = useCallback(
    (collapsed: boolean) => patchSubAgentPanel((p) => setSubAgentPanelCollapsedState(p, collapsed)),
    [patchSubAgentPanel],
  )
  const setMessageSubAgentActivity = useCallback(
    (messageId: string, activity: SubAgentPanelState | null) => {
      sessionAgentStore.update(runtimeKey, (prev) => ({
        ...prev,
        messages: prev.messages.map((m) => {
          if (m.id !== messageId) return m
          if (!activity) {
            const { subAgentActivity: _drop, ...rest } = m
            return rest
          }
          return { ...m, subAgentActivity: activity }
        }),
      }))
      onSessionDirty()
    },
    [onSessionDirty, runtimeKey],
  )

  const mediaView = sessionAgentStore.mediaSetters(runtimeKey)

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null)
  const [editInputValue, setEditInputValue] = useState('')
  const editingHistoryRef = useRef<UiMessage[] | null>(null)

  // Compat refs for session switch path (overflow latch lives on the slot).
  const contextOverflowLatchRef = useRef(false)
  contextOverflowLatchRef.current = slot.contextOverflowLatch
  const abortRef = useRef<AbortController | null>(null)
  abortRef.current = slot.abortController
  const activeChatRunIdRef = useRef(0)
  activeChatRunIdRef.current = slot.runId

  const resetAssistantMediaState = useCallback(() => {
    sessionAgentStore.resetMedia(runtimeKey)
  }, [runtimeKey])

  const resetContextUsage = useCallback(() => {
    sessionAgentStore.update(runtimeKey, {
      contextUsageInfo: null,
      contextWarnDismissed: false,
      contextOverflowLatch: false,
    })
  }, [runtimeKey])

  const {
    messages,
    busy,
    error,
    toolPhase,
    toolActivities,
    contextUsageInfo,
    contextWarnDismissed,
    contextCompressBusy,
    subAgentPanel,
    toolResultBanner,
    media,
  } = slot

  // Compression and its context limit follow the model this chat is on, like the turn
  // does. Window settings would name another provider: a chat on a local model would
  // send its history to a cloud one, and the limit would be some other model's.
  const chatModelSettings = useCallback(
    () =>
      applyScopedModelToSettings(
        settings,
        activeModelIdRef.current?.trim() || currentPinnedModelId(settings),
      ),
    [activeModelIdRef, settings],
  )

  const compressTurns = useCallback(
    (
      turns: ReturnType<typeof toConversationTurns>,
      existingSummary: string,
      verifiedCodingState: string,
    ) => {
      const settings = chatModelSettings()
      return compressConversationContext({
        provider: settings.llmProvider,
        ollamaBaseUrl: settings.ollamaBaseUrl,
        ollamaModel: settings.ollamaModel,
        openrouterBaseUrl: settings.openrouterBaseUrl,
        openrouterApiKey: settings.openrouterApiKey,
        openrouterModel: settings.openrouterModel,
        openrouterProviderOnly: settings.openrouterProviderOnly,
        nvidiaBaseUrl: settings.nvidiaBaseUrl,
        nvidiaApiKey: settings.nvidiaApiKey,
        nvidiaModel: settings.nvidiaModel,
        deepseekBaseUrl: settings.deepseekBaseUrl,
        deepseekApiKey: settings.deepseekApiKey,
        deepseekModel: settings.deepseekModel,
        ...activeCustomEndpointFields(settings),
        ttsBaseUrl: settings.ttsBaseUrl,
        opencodeGoBaseUrl: settings.opencodeGoBaseUrl,
        opencodeGoApiKey: settings.opencodeGoApiKey,
        opencodeGoModel: settings.opencodeGoModel,
        opencodeSessionId: runtimeKey,
        turns,
        existingSummary,
        verifiedCodingState,
        modelOptions: { temperature: settings.llmTemperature, num_ctx: settings.llmNumCtx },
      })
    },
    [chatModelSettings, runtimeKey],
  )

  const summarizeContextNow = useCallback(async () => {
    if (busy || contextCompressBusy) return
    const limit = resolveContextLimit(chatModelSettings())
    // Only messages the current summary does not cover yet are summarized, and the
    // newest ones stay verbatim: re-summarizing old turns drifts, and the latest
    // exchange is what the next turn needs word for word.
    const from = resolveContextCompressedThroughIndex(
      hiddenContextSummary,
      contextCompressedThroughIndex,
      messages.length,
    )
    const throughIndex = pickCompressionKeepFrom(
      messages,
      from,
      limit.maxTokens * COMPRESSION_KEEP_MAX_RATIO,
    )
    const turns = toConversationTurns(messages.slice(from, throughIndex))
    if (turns.length === 0) return
    const keptTurns = toConversationTurns(messages.slice(throughIndex))
    const previousTurns = toConversationTurns(messages.slice(from))

    setContextCompressBusy(true)
    setError(null)
    try {
      const compressed = await compressTurns(
        turns,
        hiddenContextSummary,
        codingContextMemo.lastTurnSummary,
      )
      const nextSummary = compressed.trim()
      if (!nextSummary) return
      // The compression await can span a chat switch, and these two are window-level
      // mirrors — writing them after switching would slice the *viewed* chat's history
      // with this chat's summary. The owning session is written by onContextCompressed
      // either way, so a switch only skips the mirror, never the persistence.
      if (runtimeKey === runtimeKeyRef.current) {
        setHiddenContextSummary(nextSummary)
        setContextCompressedThroughIndex(throughIndex)
      }
      setContextWarnDismissed(true)
      // Prevent auto-compress from immediately re-entering while the
      // post-compression usage is still only an estimate.
      sessionAgentStore.update(runtimeKey, { contextOverflowLatch: true })
      const estimatedUsage = estimateContextUsageAfterCompression(
        contextUsageInfo,
        previousTurns,
        hiddenContextSummary,
        nextSummary,
        keptTurns,
        limit,
      )
      if (estimatedUsage) setContextUsageInfo(estimatedUsage)
      onContextCompressed?.({
        summary: nextSummary,
        throughIndex,
        activeSessionId: sessionIdFromRuntimeKey(runtimeKey),
      })
    } catch (e) {
      sessionAgentStore.update(runtimeKey, { contextOverflowLatch: false })
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setContextCompressBusy(false)
    }
  }, [
    busy,
    chatModelSettings,
    contextCompressBusy,
    contextCompressedThroughIndex,
    contextUsageInfo,
    hiddenContextSummary,
    messages,
    codingContextMemo,
    compressTurns,
    onContextCompressed,
    runtimeKey,
    setContextCompressedThroughIndex,
    setContextCompressBusy,
    setContextUsageInfo,
    setContextWarnDismissed,
    setError,
    setHiddenContextSummary,
    settings,
  ])

  useEffect(() => {
    if (!contextUsageInfo) return
    if (contextUsageInfo.historyRatio < CONTEXT_COMPRESS_RATIO_RESET) {
      // Only clear when set — a no-op write + emit freezes React (infinite loop).
      if (slot.contextOverflowLatch) {
        sessionAgentStore.update(runtimeKey, { contextOverflowLatch: false })
      }
      return
    }
    if (!contextUsageInfo.shouldCompress) return
    if (!settings.contextAutoCompress) return
    if (busy || contextCompressBusy || slot.contextOverflowLatch) return
    if (messages.length < 4) return

    sessionAgentStore.update(runtimeKey, { contextOverflowLatch: true })
    void summarizeContextNow()
  }, [
    busy,
    contextCompressBusy,
    contextUsageInfo,
    messages.length,
    runtimeKey,
    settings.contextAutoCompress,
    slot.contextOverflowLatch,
    summarizeContextNow,
  ])

  const subAgentUi = useMemo<SubAgentUiCallbacks>(
    () => ({
      onStart: (imageCount) => {
        patchSubAgentPanel((p) => applyVisionStart(p, imageCount))
      },
      onProgress: (current, total) => {
        patchSubAgentPanel((p) => applyVisionProgress(p, current, total))
      },
      onDone: (formatted) => {
        patchSubAgentPanel((p) => applyVisionDone(p, formatted))
      },
      onCodingStart: (label) => {
        patchSubAgentPanel((p) => applyCodingStart(p, label))
      },
      onCodingDone: (formatted) => {
        patchSubAgentPanel((p) => applyCodingDone(p, formatted))
      },
      onCodingEvent: (event) => {
        patchSubAgentPanel((p) => applyCodingEvent(p, event))
      },
    }),
    [patchSubAgentPanel],
  )

  const onSend = useCallback(
    async (opts?: OnSendOptions) => {
      // An explicit owner key (internal re-entry, e.g. plan escalation) wins.
      // Otherwise: prefer a real session id before the turn so stream/bind never
      // race rekey — but note `claimSessionIdForDraft` returns the *viewed* chat,
      // so it must never be used to re-route a run that started elsewhere.
      const explicitKey = opts?.sessionKey?.trim() ?? ''
      const claimedId = explicitKey ? null : claimSessionIdForDraft?.()
      const startKey = explicitKey || (claimedId && claimedId.trim() ? claimedId : runtimeKey)

      const bind: SessionAgentKeyHandle = sessionAgentStore.createKeyHandle(startKey)
      if (claimedId && runtimeKey === DRAFT_RUNTIME_KEY) {
        // ensure handle points at rekeyed session
        bind.key = claimedId
      }
      const keyOf = () => bind.key
      const slotNow = () => sessionAgentStore.getSnapshot(keyOf())

      // Fresh steer queue for this turn: the composer pushes course corrections
      // while workers run; each worker drains it before its next round. Stored on
      // the slot so `onSteer` reaches exactly this run (and no other chat).
      const workerSteer = createWorkerSteerQueue()
      sessionAgentStore.update(keyOf(), { workerSteer })

      // Context compression is a hard gate: a turn started mid-compression would
      // race the summary write (hiddenContextSummary / contextCompressedThroughIndex)
      // and run against a half-updated history. The composer locks the UI; this is
      // the programmatic backstop for steer / plan re-entry and any direct caller.
      if (slotNow().contextCompressBusy) return

      const setMsgs: Dispatch<SetStateAction<UiMessage[]>> = (action) =>
        sessionAgentStore.setMessages(keyOf(), action)
      const setPhase = (toolPhase: AgentToolUiPhase | null) =>
        sessionAgentStore.update(keyOf(), { toolPhase })
      const setErr = (error: string | null) => sessionAgentStore.update(keyOf(), { error })
      const setBanner: Dispatch<SetStateAction<(typeof slot)['toolResultBanner']>> = (action) => {
        const prev = slotNow().toolResultBanner
        sessionAgentStore.update(keyOf(), {
          toolResultBanner: resolveAction(prev, action),
        })
      }
      const setUsage: Dispatch<SetStateAction<(typeof slot)['contextUsageInfo']>> = (action) => {
        const prev = slotNow().contextUsageInfo
        sessionAgentStore.update(keyOf(), {
          contextUsageInfo: resolveAction(prev, action),
        })
      }
      const setWarnDismissed = (contextWarnDismissed: boolean) =>
        sessionAgentStore.update(keyOf(), { contextWarnDismissed })
      const mediaRun = sessionAgentStore.mediaSetters(bind)

      const patchPanel = (reducer: (prev: SubAgentPanelState) => SubAgentPanelState) => {
        sessionAgentStore.update(keyOf(), (prev) => {
          const nextPanel = reducer(prev.subAgentPanel)
          return {
            ...prev,
            subAgentPanel: nextPanel,
            // Anchor activity to this turn's assistant message so it stays in
            // timeline order when later user prompts appear below.
            messages: prev.messages.map((m) =>
              m.id === asstId ? { ...m, subAgentActivity: nextPanel } : m,
            ),
          }
        })
        if (isViewingThisRun()) onSessionDirty()
      }
      const runSubAgentUi: SubAgentUiCallbacks = {
        onStart: (imageCount) => {
          patchPanel((p) => applyVisionStart(p, imageCount))
        },
        onProgress: (current, total) => {
          patchPanel((p) => applyVisionProgress(p, current, total))
        },
        onDone: (formatted) => {
          patchPanel((p) => applyVisionDone(p, formatted))
        },
        onCodingStart: (label) => {
          patchPanel((p) => applyCodingStart(p, label))
        },
        onCodingDone: (formatted) => {
          patchPanel((p) => applyCodingDone(p, formatted))
        },
        onCodingEvent: (event) => {
          patchPanel((p) => applyCodingEvent(p, event))
        },
      }

      const isViewingThisRun = () => keyOf() === runtimeKeyRef.current

      const isEdit = Boolean(opts?.skipAddUserMsg)
      const isPlanHandoff = Boolean(opts?.planHandoff)
      const isSteer = Boolean(opts?.steer) && !isEdit
      const activeHistory = opts?.history ?? slotNow().messages
      const plainText = isEdit
        ? (
            opts?.text ?? (isPlanHandoff ? (lastUserMessage(activeHistory)?.content ?? '') : '')
          ).trim()
        : (opts?.text ?? input).trim()
      // Model-facing text (steer wraps a course-correction header around the user body).
      const text = isSteer ? buildSteerCourseCorrectionText(plainText) : plainText
      let queued = isEdit || (opts?.text && !isPlanHandoff) ? [] : pendingImages
      let queuedFiles = isEdit || (opts?.text && !isPlanHandoff) ? [] : pendingFiles
      // The rewritten turn replaces the original, so its attachments must go out again.
      if (isEdit) {
        const lastUser = lastUserMessage(activeHistory)
        if (lastUser) {
          const recovered = attachmentsFromUserMessage(lastUser)
          queued = recovered.queued
          queuedFiles = recovered.queuedFiles
        }
      }
      if ((!plainText && queued.length === 0 && queuedFiles.length === 0) || slotNow().busy) {
        sessionAgentStore.releaseKeyHandle(bind)
        return
      }
      if (!sessionAgentStore.canStartRun(keyOf(), MAX_CONCURRENT_AGENT_RUNS)) {
        setErr(
          `Already running ${MAX_CONCURRENT_AGENT_RUNS} agents. Wait for one to finish or stop another chat.`,
        )
        sessionAgentStore.releaseKeyHandle(bind)
        return
      }
      setErr(null)
      if (!isEdit) {
        if (!opts?.text) {
          setPendingImages([])
          setPendingFiles([])
          setInput('')
        }
      }

      const imagesBase64 = queued.map((q) => q.base64)
      const imageMimes = queued.map((q) => q.mime)
      const imageNames = queued.map((q) => (q.name || '').trim())
      const imagePaths = queued.map((q) => (q.path || '').trim())

      const turnAgentMode: AgentChatMode =
        opts?.forceAgentMode === 'plan' ||
        opts?.forceAgentMode === 'ask' ||
        opts?.forceAgentMode === 'agent' ||
        opts?.forceAgentMode === 'team'
          ? opts.forceAgentMode
          : normalizeAgentChatMode(activeAgentModeRef.current ?? settings.agentMode)

      // Freeze coding root + agent mode + model for the whole turn so a session switch
      // (or a model switch in another chat) cannot retarget live tool calls. The root
      // comes from the chat that owns the run — background runs included.
      // A draft send claims its id just above, but `sessions` is a render behind: the shell
      // row the claim created is not visible yet, so resolving the folder by that fresh id
      // would come back empty and the first turn would run without the chat's folder. The
      // claim copies the folder straight from the draft, so read it from the draft instead.
      const turnCodingProjectPath = codingProjectPathForRuntimeKey(
        claimedId && runtimeKey === DRAFT_RUNTIME_KEY ? DRAFT_RUNTIME_KEY : keyOf(),
      )
      const turnModelId = (opts?.forceModel ?? activeModelIdRef.current ?? '').trim()
      // The coding root is NOT folded into settings any more: settings has no coding
      // folder field, and the turn passes `turnCodingProjectPath` around explicitly.
      const scopedSettings = applyScopedModelToSettings(
        settings,
        turnModelId || currentPinnedModelId(settings),
      )
      const forcedProvider = opts?.forceOpenRouterProvider?.trim()
      // The model's own sampling replaces the global value here, on the turn's copy only, so
      // the runtime context reports the temperature the turn really runs with.
      const turnSampling = resolveModelSampling(scopedSettings)
      const turnSettings: AppSettings = {
        ...scopedSettings,
        ...(forcedProvider && scopedSettings.llmProvider === 'openrouter'
          ? { openrouterProviderOnly: forcedProvider }
          : {}),
        agentMode: turnAgentMode,
        llmThinkLevel: opts?.forceThinkLevel ?? thinkLevelRef.current ?? settings.llmThinkLevel,
        llmTemperature: turnSampling.temperature,
      }
      const turnModelOptions = { ...turnSampling, num_ctx: turnSettings.llmNumCtx }

      // Persist the mode on the chat that owns this run — background runs included —
      // so a plan escalation in chat A can never retarget the chat on screen. There is
      // deliberately no window-level fallback: writing global settings here is the bug
      // this guards against, so an unresolvable session id is a no-op.
      const applySessionAgentMode = (mode: AgentChatMode) => {
        const sid = sessionIdFromRuntimeKey(keyOf())
        if (sid) setAgentModeForSession?.(sid, mode)
      }

      // Per-turn isolation so background runs do not share mutables with the active view.
      const turnFileCacheRef = { current: emptyCodingFileCache() }
      const turnAudioPaths = new Set<string>()
      const turnMemoRef = { current: codingContextMemoRef.current }
      // Snapshot vision cache at turn start for tools; live view updates apply only if viewing.
      const turnVisionCacheRef = {
        current: imageVisionCache as ImageVisionCache,
      }

      const applyCodingMemo: Dispatch<SetStateAction<CodingContextMemo>> = (action) => {
        turnMemoRef.current = resolveAction(turnMemoRef.current, action)
        if (isViewingThisRun()) {
          setCodingContextMemo(action)
          return
        }
        const sid = sessionIdFromRuntimeKey(keyOf())
        if (sid && patchSessionCodingMemo) {
          patchSessionCodingMemo(sid, action)
        }
      }

      // Full multi-chat: a run in another folder is fully independent — every coding tool
      // call carries its own projectPath, so it must not be refused here. Only a peer on
      // the SAME folder is a real hazard (shared files), and that stays a non-blocking hint.
      const codingConcurrencyAdvisory =
        turnSettings.toolsEnabled.coding && turnCodingProjectPath
          ? (sessionAgentStore.codingSameProjectBusyAdvisory(keyOf(), turnCodingProjectPath) ?? '')
          : ''

      // Reserve the run slot BEFORE the first await so the concurrency cap
      // check (canStartRun above) and slot occupation are atomic. Without this,
      // two concurrent onSend calls from different chats could both pass the
      // cap check, then both beginRun, exceeding MAX_CONCURRENT_AGENT_RUNS.
      // Restart on same session: cancel that session's MCP, not other chats'.
      void cancelActiveMcpCalls(keyOf())
      const { runId, controller: ac } = sessionAgentStore.beginRun(keyOf(), {
        codingProjectPath: turnCodingProjectPath,
      })
      // New turn: clear ephemeral live panel (anchored cards stay on prior messages).
      sessionAgentStore.update(keyOf(), (prev) => ({
        ...prev,
        subAgentPanel: emptySubAgentPanelState(),
      }))

      // Earlier turns go back as they were sent while the request stays within half the
      // window; past that the oldest fall back to their tool record. Their transcripts are
      // dropped for good, so the history changes once and is append-only again after it.
      const turnSummary = opts?.contextWindow?.summary ?? hiddenContextSummary
      const turnThroughIndex = opts?.contextWindow?.throughIndex ?? contextCompressedThroughIndex
      const replayKey = loopTranscriptKey(turnSettings)
      // The Claude Agent bridge reads only the newest message and keeps the conversation in its
      // SDK session, which it continues only while each request carries more messages than the
      // last one. The replay gives it exactly that, so it stays on there, but never shrinks:
      // a turn falling back to its record would shorten the history and force a full
      // checkpoint, and what is sent to the local bridge costs nothing anyway.
      const toBridge = isClaudeAgentBridgeUrl(
        resolveCloudLlmChatConfig(turnSettings)?.custom?.upstream,
      )
      const replayIds = planLoopReplay({
        history: sliceUiHistoryForContext(
          isEdit ? historyBeforeCurrentUserTurn(activeHistory) : activeHistory,
          turnSummary,
          turnThroughIndex,
        ),
        key: replayKey,
        maxTokens: resolveContextLimit(turnSettings).maxTokens,
        newUserText: text,
        ...(toBridge ? { ratio: Number.POSITIVE_INFINITY } : {}),
      })
      const collapseIds = new Set(transcriptsToCollapse(activeHistory, replayIds))
      const withoutCollapsed = (list: UiMessage[]): UiMessage[] =>
        list.map((m) => {
          if (!collapseIds.has(m.id)) return m
          const { loopTranscript: _dropped, ...rest } = m
          return rest
        })
      const turnHistory = collapseIds.size ? withoutCollapsed(activeHistory) : activeHistory
      if (collapseIds.size) setMsgs(withoutCollapsed)

      const turnContext = await buildAgentTurnContext({
        settings: turnSettings,
        codingProjectPath: turnCodingProjectPath,
        // On an edit or handoff the history already ends with this turn's user message.
        activeHistory: isEdit ? historyBeforeCurrentUserTurn(turnHistory) : turnHistory,
        text,
        queued,
        queuedFiles,
        hiddenContextSummary: turnSummary,
        contextCompressedThroughIndex: turnThroughIndex,
        imageVisionCache: turnVisionCacheRef.current,
        codingContextMemo: turnMemoRef.current,
        activeCodingProcesses: filterProcessesForAgent(activeCodingProcesses, {
          ownerId: keyOf(),
          projectPath: turnCodingProjectPath,
        }),
        activeSessionUseLongMemory,
        buildFromPlan: Boolean(opts?.buildFromPlanMessageId),
        buildWithResearch: (() => {
          const planMsgId = opts?.buildFromPlanMessageId
          if (!planMsgId) return false
          const plan =
            slotNow().messages.find((m) => m.id === planMsgId)?.plan ??
            activeHistory.find((m) => m.id === planMsgId)?.plan
          return planHasResearch(plan)
        })(),
        planHandoffContext: opts?.planHandoffContext,
        codingConcurrencyAdvisory,
      })

      const {
        toolImageCatalog,
        history,
        retrievedLongMemory,
        activeRunwareProfile,
        activeRunwareEditProfile,
        activeRunwareMusicProfile,
        skillsActive,
        mcpActive,
        mcpTools,
      } = turnContext

      const openRouterImageProfile = getOpenRouterImageProfile(turnSettings)
      const imageGptQuality =
        turnSettings.imageProvider === 'openrouter'
          ? openRouterImageProfile.gptQuality
          : activeRunwareProfile.gptQuality
      const editGptQuality =
        turnSettings.imageProvider === 'openrouter'
          ? openRouterImageProfile.gptQuality
          : activeRunwareEditProfile.gptQuality
      const imageWidth =
        turnSettings.imageProvider === 'openrouter'
          ? openRouterImageProfile.width
          : activeRunwareProfile.width
      const imageHeight =
        turnSettings.imageProvider === 'openrouter'
          ? openRouterImageProfile.height
          : activeRunwareProfile.height
      const editWidth =
        turnSettings.imageProvider === 'openrouter'
          ? openRouterImageProfile.width
          : activeRunwareEditProfile.width
      const editHeight =
        turnSettings.imageProvider === 'openrouter'
          ? openRouterImageProfile.height
          : activeRunwareEditProfile.height
      const imageTransparentBackground =
        turnSettings.imageProvider === 'openrouter'
          ? (openRouterImageProfile.transparentBackground ?? false)
          : (activeRunwareProfile.transparentBackground ?? false)
      const editTransparentBackground =
        turnSettings.imageProvider === 'openrouter'
          ? (openRouterImageProfile.transparentBackground ?? false)
          : (activeRunwareEditProfile.transparentBackground ?? false)

      let userMsg: UiMessage | undefined
      if (!isEdit) {
        userMsg = {
          id: uid(),
          role: 'user',
          // Bubble shows the plain user text; steer header stays model-only.
          content: opts?.displayText ?? (isSteer ? plainText : text),
          ...(isSteer ? { steered: true as const } : {}),
          ...(imagesBase64.length > 0
            ? { images: imagesBase64, imageMimes, imageNames, imagePaths }
            : {}),
          ...(queuedFiles.length > 0
            ? {
                fileAttachments: queuedFiles.map((f) => ({
                  id: f.id,
                  name: f.name,
                  path: f.path,
                  mime: f.mime,
                  size: f.size,
                  ext: f.ext,
                  content: f.content,
                  truncated: f.truncated,
                })),
              }
            : {}),
        }
      }

      const asstId = uid()
      const asstMsg: UiMessage = {
        id: asstId,
        role: 'assistant',
        content: '',
        turnStartedAt: Date.now(),
      }
      if (isEdit) {
        const handoffDraft =
          isPlanHandoff && opts?.planHandoffUiDraft?.content?.trim()
            ? [
                {
                  ...opts.planHandoffUiDraft,
                  content: opts.planHandoffUiDraft.content.trim(),
                  planHandoffDraft: true as const,
                },
              ]
            : []
        setMsgs(() => [...activeHistory, ...handoffDraft, asstMsg])
      } else {
        setMsgs((m) => [...m, userMsg!, asstMsg])
      }
      onSessionDirty()

      const useTools =
        anyToolEnabled(turnSettings.toolsEnabled, skillsActive, mcpActive) ||
        turnSettings.subAgent.enabled

      const isRunActive = () => sessionAgentStore.isRunActive(keyOf(), runId)
      let replyText = ''
      let usage: OllamaChatUsage | undefined
      let escalatedToPlan = false
      let liveBuildPlan: PlanArtifact | undefined = opts?.buildFromPlanMessageId
        ? (slotNow().messages.find((m) => m.id === opts.buildFromPlanMessageId)?.plan ??
          activeHistory.find((m) => m.id === opts.buildFromPlanMessageId)?.plan)
        : undefined
      const planResearchHarvest: PlanResearchHarvest = emptyPlanResearchHarvest()
      const harvestingPlanResearch = turnAgentMode === 'plan'
      // Plan delivered through the submit_plan tool; the json-plan fence in the reply is the fallback.
      let submittedPlan: PlanArtifact | null = null
      let turnLogMutable = emptyCodingTurnLog()
      let turnTools: TurnToolUse[] = []
      // This turn as sent, for replay in later turns; copied because the loop keeps mutating.
      let sentTranscript: unknown[] | null = null
      let sentTranscriptStart = 0
      const transcriptFormat = resolveCloudLlmChatConfig(turnSettings) ? 'openrouter' : 'ollama'
      let turnRecordsSaved = false
      const saveTurnRecords = () => {
        // Once only: a later save could bring back a transcript the next turn already dropped.
        if (turnRecordsSaved) return
        turnRecordsSaved = true
        const sent =
          sentTranscript ??
          (transcriptFormat === 'openrouter'
            ? ollamaMessagesToOpenRouter(history.slice(-1))
            : history.slice(-1))
        const transcript = sanitizeTranscriptForStorage(replayKey, transcriptFormat, sent)
        if (transcript && usage?.prompt_eval_count) {
          transcript.requestTokens = usage.prompt_eval_count
        }
        const tools = useTools ? turnTools : undefined
        setMsgs((prev) =>
          prev.map((m) =>
            m.id === asstId
              ? {
                  ...m,
                  ...(tools ? { turnTools: tools } : {}),
                  ...(transcript ? { loopTranscript: transcript } : {}),
                }
              : m,
          ),
        )
      }
      // Steer sends the next turn right after Stop, before this run unwinds to `finally`;
      // saving on abort lets that turn find this one's rounds instead of dropping every replay.
      ac.signal.addEventListener('abort', saveTurnRecords, { once: true })

      // Keep shared file-cache ref in sync when this run is the visible chat (tools that read it outside params).
      if (isViewingThisRun()) {
        codingFileCacheRef.current = turnFileCacheRef.current
      }

      try {
        if (useTools) {
          const commonToolParams = {
            initialMessages: history,
            onTranscript: (messages: readonly unknown[], initialLength: number) => {
              sentTranscriptStart = Math.max(0, initialLength - 1)
              sentTranscript = JSON.parse(
                JSON.stringify(messages.slice(sentTranscriptStart)),
              ) as unknown[]
            },
            onTurnCost: (turnCostUsd: number) => {
              setMsgs((prev) => prev.map((m) => (m.id === asstId ? { ...m, turnCostUsd } : m)))
            },
            onRecalledImageDigest: (index: number, message: unknown) => {
              const at = index - sentTranscriptStart
              if (sentTranscript && at >= 0 && at < sentTranscript.length) {
                sentTranscript[at] = message
              }
            },
            rawUserText: text,
            modelOptions: turnModelOptions,
            toolsEnabled: turnSettings.toolsEnabled,
            maxToolRounds: turnSettings.agentMaxToolRounds,
            contextMaxTokens: resolveContextLimit(turnSettings).maxTokens,
            skillsEnabled: skillsActive,
            mcpEnabled: mcpActive,
            mcpTools,
            mcpServerEnabled: turnSettings.mcpServerEnabled,
            mcpTrustedProjectPaths: turnSettings.mcpTrustedProjectPaths,
            mcpOwnerId: keyOf(),
            opencodeSessionId: keyOf(),
            agentMode: turnAgentMode,
            getActiveBuildPlan: () => liveBuildPlan,
            ttsBaseUrl: turnSettings.ttsBaseUrl,
            pdfOutputDir: effectivePdfOutputDir,
            tts: {
              ttsBaseUrl: turnSettings.ttsBaseUrl,
              ttsProvider: turnSettings.ttsProvider,
              openrouterApiKey: turnSettings.openrouterApiKey,
              openrouterTtsModel: turnSettings.openrouterTtsModel,
              openrouterTtsVoice: turnSettings.openrouterTtsVoice,
              runwareApiBaseUrl: turnSettings.runwareApiBaseUrl,
              runwareApiKey: turnSettings.runwareApiKey,
              runwareTtsModel: turnSettings.runwareTtsModel,
              runwareXaiVoice: turnSettings.runwareXaiVoice,
              runwareXaiLanguage: turnSettings.runwareXaiLanguage,
              runwarePositivePrompt: turnSettings.runwareXaiPositivePrompt || undefined,
              runwareTtsSpeed: turnSettings.runwareTtsSpeed,
              voiceMode: turnSettings.voiceMode,
              voiceInstruct: turnSettings.voiceInstruct || undefined,
              ttsSpeed: turnSettings.ttsSpeed,
              ttsNumStep: turnSettings.ttsNumStep,
              ttsDurationSec: turnSettings.ttsDurationSec,
              cloneRef: ttsCloneRef ?? null,
              cloneRefText: turnSettings.cloneRefText || null,
              voiceAnchor: ttsVoiceAnchor ?? null,
            },
            runware: {
              apiBaseUrl: turnSettings.runwareApiBaseUrl || 'https://api.runware.ai/v1',
              apiKey: turnSettings.runwareApiKey,
              proxyBaseUrl: turnSettings.ttsBaseUrl,
              model: turnSettings.runwareImageModel,
              editModel: turnSettings.runwareEditModel,
              width: imageWidth,
              height: imageHeight,
              steps: activeRunwareProfile.steps,
              cfgScale: activeRunwareProfile.cfgScale,
              gptQuality: imageGptQuality,
              transparentBackground: imageTransparentBackground,
              editDefaults: {
                width: editWidth,
                height: editHeight,
                steps: activeRunwareEditProfile.steps,
                cfgScale: activeRunwareEditProfile.cfgScale,
                gptQuality: editGptQuality,
                transparentBackground: editTransparentBackground,
              },
              negativePrompt: turnSettings.runwareNegativePrompt,
              imageProvider: turnSettings.imageProvider,
              outputDir: resolveGeneratedImageOutputDir(turnSettings),
              openrouter: {
                apiKey: turnSettings.openrouterApiKey,
                baseUrl: turnSettings.openrouterBaseUrl,
                model: turnSettings.openrouterImageModel,
                musicModel: turnSettings.openrouterMusicModel,
              },
              musicProvider: turnSettings.musicProvider,
              musicOutputDir:
                turnSettings.runwareAutoSaveMusic && turnSettings.runwareMusicOutputDir.trim()
                  ? turnSettings.runwareMusicOutputDir.trim()
                  : '',
              musicDefaults: {
                model: turnSettings.runwareMusicModel,
                outputFormat: activeRunwareMusicProfile.outputFormat,
                durationSec: activeRunwareMusicProfile.durationSec,
                steps: activeRunwareMusicProfile.steps,
                cfgScale: activeRunwareMusicProfile.cfgScale,
                guidanceType: turnSettings.runwareMusicGuidanceType,
                vocalLanguage: turnSettings.runwareMusicVocalLanguage,
                seed: activeRunwareMusicProfile.seed ?? undefined,
              },
            },
            userImages: toolImageCatalog.map((x) => x.base64),
            userImageMimes: toolImageCatalog.map((x) => x.mime),
            userImagePaths: toolImageCatalog.map((x) => x.path || ''),
            codingProjectPath: turnCodingProjectPath,
            browserProfile: turnSettings.coding.browserProfile,
            codingRecentFiles: turnMemoRef.current.recentFiles,
            codingFileCacheRef: turnFileCacheRef,
            codingContextMemoRef: turnMemoRef,
            turnAudioPaths,
            subAgent: turnSettings.subAgent,
            ollamaBaseUrlForSubAgent: turnSettings.ollamaBaseUrl,
            openrouterBaseUrlForSubAgent: turnSettings.openrouterBaseUrl,
            openrouterApiKeyForSubAgent: turnSettings.openrouterApiKey,
            deepseekBaseUrlForSubAgent: turnSettings.deepseekBaseUrl,
            deepseekApiKeyForSubAgent: turnSettings.deepseekApiKey,
            customBaseUrlForSubAgent: activeCustomEndpointFields(turnSettings).customBaseUrl,
            customApiKeyForSubAgent: activeCustomEndpointFields(turnSettings).customApiKey,
            customApiStyleForSubAgent: activeCustomEndpointFields(turnSettings).customApiStyle,
            customProvidersForSubAgent: turnSettings.customProviders,
            nvidiaBaseUrlForSubAgent: turnSettings.nvidiaBaseUrl,
            nvidiaApiKeyForSubAgent: turnSettings.nvidiaApiKey,
            opencodeGoApiKeyForSubAgent: turnSettings.opencodeGoApiKey,
            ttsBaseUrlForSubAgent: turnSettings.ttsBaseUrl,
            subAgentUi:
              (turnSettings.subAgent.enabled || turnSettings.subAgent.codingEnabled) &&
              turnSettings.subAgent.showAnalysisWindow !== false
                ? runSubAgentUi
                : undefined,
            workerSteerQueue: workerSteer,
            onImageVisionCacheUpdate: (entries: ImageVisionCache) => {
              turnVisionCacheRef.current = mergeImageVisionCache(
                turnVisionCacheRef.current,
                entries,
              )
              if (isViewingThisRun()) {
                setImageVisionCache((prev) => mergeImageVisionCache(prev, entries))
                return
              }
              // Background run: the view-level cache belongs to another chat, so patch
              // the owning session or the analysis is thrown away.
              const visionSid = sessionIdFromRuntimeKey(keyOf())
              if (visionSid) patchSessionImageVision?.(visionSid, entries)
            },
            onEscalateToPlan: () => {
              escalatedToPlan = true
            },
            imageVisionCache: turnVisionCacheRef.current,
            signal: ac.signal,
            onThinkingDelta: isThinkingUiEnabled(turnSettings.llmThinkLevel)
              ? (thinking: string) => {
                  if (!isRunActive()) return
                  setMsgs((prev) => prev.map((m) => (m.id === asstId ? { ...m, thinking } : m)))
                }
              : undefined,
            onDelta: (full: string) => {
              if (!isRunActive()) return
              if (!full) return
              setMsgs((prev) => prev.map((m) => (m.id === asstId ? { ...m, content: full } : m)))
            },
            onToolPhase: (phase: AgentToolUiPhase | null) => {
              if (!isRunActive()) return
              if (phase !== null) setPhase(phase)
            },
            onIntermediateResponse: ({ round, content }: { round: number; content: string }) => {
              if (!isRunActive() || !content.trim()) return
              setMsgs((prev) =>
                prev.map((m) =>
                  m.id === asstId
                    ? {
                        ...m,
                        content: '',
                        agentProgress: [
                          ...(m.agentProgress ?? []),
                          { round, content: content.trim() },
                        ],
                      }
                    : m,
                ),
              )
            },
            onToolStart: ({
              id,
              name,
              phase,
              args,
            }: {
              id: string
              name: string
              phase: AgentToolUiPhase | null
              args?: Record<string, unknown>
            }) => {
              if (!isRunActive()) return
              const activityId = `${runId}:${id}`
              const timeoutSec = readToolTimeoutSec(args)
              sessionAgentStore.update(keyOf(), (prev) => ({
                ...prev,
                toolActivities: [
                  ...prev.toolActivities.filter((activity) => activity.id !== activityId),
                  { id: activityId, name, phase, startedAt: Date.now(), timeoutSec },
                ],
              }))
            },
            onToolFinish: ({ id }: { id: string }) => {
              const activityId = `${runId}:${id}`
              sessionAgentStore.update(keyOf(), (prev) => {
                const toolActivities = prev.toolActivities.filter(
                  (activity) => activity.id !== activityId,
                )
                if (toolActivities.length === prev.toolActivities.length) return prev
                return { ...prev, toolActivities }
              })
            },
            onToolResult: (payload: AgentToolResultPayload) => {
              if (!isRunActive()) return
              if (
                harvestingPlanResearch &&
                payload.name === 'submit_plan' &&
                !/^error:/i.test(payload.result.trim())
              ) {
                submittedPlan = planArtifactFromSubmitArgs(payload.args ?? {}) ?? submittedPlan
              }
              if (harvestingPlanResearch) {
                harvestPlanToolIntoBuffer(
                  planResearchHarvest,
                  payload.name,
                  payload.args,
                  payload.result,
                )
              }
              turnTools = recordTurnToolUse(turnTools, payload.name, payload.result, payload.args)
              turnLogMutable = recordCodingToolInTurnLog(
                turnLogMutable,
                payload.name,
                payload.args,
                payload.result,
              )
              const viewing = isViewingThisRun()
              applyAgentToolResult(
                {
                  asstId,
                  settings: turnSettings,
                  setToolPhase: setPhase,
                  refreshLongMemories,
                  setCodingContextMemo: applyCodingMemo,
                  codingFileCacheRef: turnFileCacheRef,
                  turnAudioPaths,
                  codingProjectPath: turnCodingProjectPath,
                  setCodingTerminalFeed: viewing
                    ? setCodingTerminalFeed
                    : () => {
                        /* background: skip terminal UI */
                      },
                  setCodingFileTreeNonce: viewing
                    ? setCodingFileTreeNonce
                    : () => {
                        /* background */
                      },
                  setCodingGitNonce: viewing
                    ? setCodingGitNonce
                    : () => {
                        /* background */
                      },
                  revealCodingFile: viewing ? revealCodingFile : () => {},
                  setToolResultBanner: setBanner,
                  setMessages: setMsgs,
                  ...mediaRun,
                },
                payload,
              )
              if (viewing) {
                codingFileCacheRef.current = turnFileCacheRef.current
              }
              if (
                opts?.buildFromPlanMessageId &&
                payload.name === 'update_plan_progress' &&
                !/^error:/i.test(payload.result.trim())
              ) {
                const planMsgId = opts.buildFromPlanMessageId
                const args = payload.args ?? {}
                setMsgs((prev) =>
                  prev.map((m) => {
                    if (m.id !== planMsgId || !m.plan) return m
                    const { plan, error: planErr } = applyPlanProgressUpdate(m.plan, args)
                    if (planErr) return m
                    liveBuildPlan = plan
                    schedulePlanFileWrite(plan)
                    return { ...m, plan }
                  }),
                )
              }
            },
          }
          const cloudCfg = resolveCloudLlmChatConfig(turnSettings)
          const onDebugEvent = createAgentDebugSink({
            chatKey: keyOf(),
            model: cloudCfg ? cloudCfg.model : `ollama:${turnSettings.ollamaModel}`,
            agentMode: turnAgentMode,
            projectPath: turnCodingProjectPath || undefined,
          })
          const out = cloudCfg
            ? await runOpenRouterChatWithTools({
                baseUrl: cloudCfg.baseUrl,
                apiKey: cloudCfg.apiKey,
                model: cloudCfg.model,
                thinkLevel: cloudCfg.thinkLevel,
                providerOnly: cloudCfg.providerOnly,
                custom: cloudCfg.custom,
                ...commonToolParams,
                onDebugEvent,
              })
            : await runOllamaChatWithTools({
                baseUrl: turnSettings.ollamaBaseUrl,
                model: turnSettings.ollamaModel,
                thinkLevel: turnSettings.llmThinkLevel,
                ...commonToolParams,
                onDebugEvent,
              })
          replyText = out.content
          usage = out.usage
          if (out.content) {
            setMsgs((prev) =>
              prev.map((m) => (m.id === asstId ? { ...m, content: out.content } : m)),
            )
          }
        } else {
          const cloudCfg = resolveCloudLlmChatConfig(turnSettings)
          const out = cloudCfg
            ? await streamOpenRouterChat({
                baseUrl: cloudCfg.baseUrl,
                apiKey: cloudCfg.apiKey,
                model: cloudCfg.model,
                thinkLevel: cloudCfg.thinkLevel,
                providerOnly: cloudCfg.providerOnly,
                custom: cloudCfg.custom,
                opencodeSessionId: keyOf(),
                bridgeChat: keyOf(),
                messages: ollamaMessagesToOpenRouter(history),
                modelOptions: turnModelOptions,
                signal: ac.signal,
                onThinkingDelta: isThinkingUiEnabled(turnSettings.llmThinkLevel)
                  ? (thinking) => {
                      if (!isRunActive()) return
                      setMsgs((prev) => prev.map((m) => (m.id === asstId ? { ...m, thinking } : m)))
                    }
                  : undefined,
                onDelta: (full) => {
                  if (!isRunActive()) return
                  setMsgs((prev) =>
                    prev.map((m) => (m.id === asstId ? { ...m, content: full } : m)),
                  )
                },
              })
            : await streamOllamaChat({
                baseUrl: turnSettings.ollamaBaseUrl,
                model: turnSettings.ollamaModel,
                messages: history,
                modelOptions: turnModelOptions,
                signal: ac.signal,
                thinkLevel: turnSettings.llmThinkLevel,
                onThinkingDelta: isThinkingUiEnabled(turnSettings.llmThinkLevel)
                  ? (thinking) => {
                      if (!isRunActive()) return
                      setMsgs((prev) => prev.map((m) => (m.id === asstId ? { ...m, thinking } : m)))
                    }
                  : undefined,
                onDelta: (full) => {
                  if (!isRunActive()) return
                  setMsgs((prev) =>
                    prev.map((m) => (m.id === asstId ? { ...m, content: full } : m)),
                  )
                },
              })
          replyText = out.content
          usage = out.usage
          const turnCostUsd = out.usage?.cost_usd
          if (turnCostUsd !== undefined) {
            setMsgs((prev) => prev.map((m) => (m.id === asstId ? { ...m, turnCostUsd } : m)))
          }
        }

        if (!isRunActive()) {
          const planMsgId = opts?.buildFromPlanMessageId
          if (planMsgId) {
            setMsgs((prev) =>
              prev.map((m) =>
                m.id === planMsgId && m.plan?.status === 'approved'
                  ? { ...m, plan: reopenPlanAsDraftAndSync(m.plan) }
                  : m,
              ),
            )
          }
          return
        }

        if (turnAgentMode === 'plan' && (submittedPlan || replyText.trim())) {
          const extracted = submittedPlan ?? extractPlanArtifactFromReply(replyText)
          const researched = extracted ? attachResearchToPlan(extracted, planResearchHarvest) : null
          const stripped = stripPlanJsonFenceFromContent(replyText)
          const plan =
            researched && turnCodingProjectPath
              ? withPlanFile(researched, turnCodingProjectPath, stripped)
              : researched
          schedulePlanFileWrite(plan ?? undefined)
          // The bubble keeps only the short prose; the plan itself is the card (and file).
          const displayContent = stripped.trim() ? stripped : plan ? '' : replyText
          setMsgs((prev) =>
            prev.map((m) =>
              m.id === asstId
                ? {
                    ...m,
                    content: displayContent,
                    ...(plan ? { plan } : {}),
                  }
                : m,
            ),
          )
          replyText = displayContent
        }

        if (opts?.buildFromPlanMessageId) {
          const planMsgId = opts.buildFromPlanMessageId
          setMsgs((prev) =>
            prev.map((m) =>
              m.id === planMsgId && m.plan ? { ...m, plan: finalizePlanAndSync(m.plan) } : m,
            ),
          )
          applySessionAgentMode('agent')
        }

        const usageInfo = estimateContextUsage(usage, resolveContextLimit(turnSettings))
        setUsage(usageInfo)
        if (usageInfo?.shouldWarn && !turnSettings.contextAutoCompress) setWarnDismissed(false)
        if (retrievedLongMemory.length > 0) {
          void touchMemoryUsage(retrievedLongMemory.map((m) => m.id))
        }

        if (turnSettings.toolsEnabled.coding && turnLogMutable.events.length > 0) {
          const { text: summary, ...coverage } = buildCodingTurnSummaryDetails({
            userGoal: text,
            log: turnLogMutable,
            assistantReply: replyText,
          })
          if (summary) {
            applyCodingMemo((prev) =>
              applyTurnSummary(prev, summary, { assistantMessageId: asstId, ...coverage }),
            )
          }
          // A file deleted this turn (git rm, rm) otherwise keeps its digest in every
          // later prompt, inviting reads and edits of a path that is gone.
          const projectPath = (turnCodingProjectPath || '').trim()
          if (projectPath) {
            void findGoneMemoPaths(turnMemoRef.current, async (p) => {
              const res = await invokeReadCodingFile(projectPath, p, { startLine: 1, endLine: 1 })
              return res.ok || !/ENOENT/i.test(res.text)
            }).then((gone) => {
              if (gone.size > 0) applyCodingMemo((prev) => dropMemoPaths(prev, gone))
            })
          }
        }

        if (turnSettings.toolsEnabled.coding && isImplementAgentMode(turnAgentMode)) {
          const evidence = summarizeCodingTurnEvidence(turnLogMutable)
          setMsgs((prev) =>
            prev.map((m) =>
              m.id === asstId
                ? {
                    ...m,
                    codingTurnEvidence: {
                      filesChanged: evidence.filesChanged,
                      filePaths: evidence.filePaths.length ? evidence.filePaths : undefined,
                      commandsRun: evidence.commandsRun,
                      commandSummaries: evidence.commandSummaries.length
                        ? evidence.commandSummaries
                        : undefined,
                      gitMutations: evidence.gitMutations,
                      gitSummaries: evidence.gitSummaries.length
                        ? evidence.gitSummaries
                        : undefined,
                      hadRepoAction: evidence.hadRepoAction,
                      hadAnyToolEvents: evidence.hadAnyToolEvents,
                    },
                  }
                : m,
            ),
          )
        }
      } catch (e) {
        const reopenBuildPlan = () => {
          const planMsgId = opts?.buildFromPlanMessageId
          if (!planMsgId) return
          setMsgs((prev) =>
            prev.map((m) =>
              m.id === planMsgId && m.plan?.status === 'approved'
                ? { ...m, plan: reopenPlanAsDraftAndSync(m.plan) }
                : m,
            ),
          )
        }
        if ((e as Error).name === 'AbortError') {
          reopenBuildPlan()
          return
        }
        if (!isRunActive()) {
          reopenBuildPlan()
          return
        }
        reopenBuildPlan()
        const msg = e instanceof Error ? e.message : String(e)
        // A timeout already froze its chip timer; stacking a full-width red banner on
        // top of that only confuses people. Genuine failures still get the banner.
        if (!isTimeoutMessage(msg)) setErr(msg)
        setMsgs((prev) =>
          prev.map((m) =>
            m.id === asstId && !m.content.trim() ? { ...m, content: `(ERR: ${msg})` } : m,
          ),
        )
        if (turnSettings.notificationSoundsEnabled) {
          void playNotificationSound('error', { volume: turnSettings.notificationSoundVolume })
        }
      } finally {
        // Success, Stop and error alike: "continue" needs what the stopped turn already saw.
        saveTurnRecords()
        // Freeze the per-turn duration chip (covers normal, abort and error exits).
        const turnEndedAt = Date.now()
        setMsgs((prev) =>
          prev.some((m) => m.id === asstId && m.turnEndedAt == null)
            ? prev.map((m) => (m.id === asstId ? { ...m, turnEndedAt } : m))
            : prev,
        )
        sessionAgentStore.endRun(keyOf(), runId)
        // Release exactly once for every exit path (normal, escalate, abort,
        // error, early return). Previously leaked on early returns inside try.
        sessionAgentStore.releaseKeyHandle(bind)
        // Background finish (success OR error) → DONE badge until the user opens
        // the chat. Abort is excluded (user intentionally stopped). Previously
        // only the success path marked unread, so failed background runs had
        // no badge.
        const ownsSlotAfterEnd =
          sessionAgentStore.getSnapshot(keyOf()).runId === runId && !ac.signal.aborted
        if (ownsSlotAfterEnd && !isViewingThisRun() && isRealSessionRuntimeKey(keyOf())) {
          sessionAgentStore.markCompleteUnread(keyOf())
        }
      }

      // Same semantics as pre-store: runId still current and not aborted → finish/escalate.
      const runStillOwnsSlot =
        sessionAgentStore.getSnapshot(keyOf()).runId === runId && !ac.signal.aborted

      if (escalatedToPlan && runStillOwnsSlot) {
        applySessionAgentMode('plan')
        const handoffHistory = isEdit
          ? activeHistory.filter((m) => m.id !== asstId)
          : userMsg
            ? [...activeHistory, userMsg]
            : activeHistory
        let handoffContext = ''
        let summary = ''
        if (turnSettings.toolsEnabled.coding) {
          summary = buildCodingTurnSummary({
            userGoal: text,
            log: turnLogMutable,
            assistantReply: replyText,
          })
          if (summary) {
            applyCodingMemo((prev) => applyTurnSummary(prev, summary))
          }
          handoffContext = buildPlanHandoffContextHint(turnMemoRef.current, {
            turnSummary: summary || turnMemoRef.current.lastTurnSummary,
            toolLog: turnLogMutable,
          })
        }
        const draftBody = buildPlanHandoffUiDraftContent({
          replyText,
          turnSummary: summary || turnMemoRef.current.lastTurnSummary,
          memo: turnMemoRef.current,
          toolLog: turnLogMutable,
        })
        const planHandoffUiDraft = draftBody
          ? {
              id: asstId,
              role: 'assistant' as const,
              content: draftBody,
              planHandoffDraft: true,
            }
          : undefined
        onSessionDirty()
        void onSend({
          text,
          forceAgentMode: 'plan',
          skipAddUserMsg: true,
          history: handoffHistory,
          planHandoff: true,
          // Stay on the chat that escalated, even if another chat is being
          // viewed right now. `keyOf()` still resolves after releaseKeyHandle
          // (it only drops the handle from the registry). Without this the
          // nested onSend re-claimed the viewed chat's id and the whole Plan
          // turn (draft, plan card, messages) landed in the wrong session.
          sessionKey: keyOf(),
          forceModel: turnModelId,
          planHandoffContext: handoffContext || undefined,
          planHandoffUiDraft,
          // This nested call closes over the same stale render as the turn that escalated.
          contextWindow: opts?.contextWindow,
        })
        return
      }

      // Background finish badge is now handled in `finally` so error/abort paths
      // are covered uniformly. `runStillOwnsSlot` is still used below to gate
      // post-turn side effects (sound, auto-speak) to the owning run.
      if (replyText.trim() && runStillOwnsSlot) {
        const autoSpeakSettings = loadSettings()
        const willAutoSpeak =
          autoSpeakSettings.autoVoice && autoSpeakSettings.ttsProvider !== 'none' && ttsOk !== false
        if (turnSettings.notificationSoundsEnabled && !willAutoSpeak) {
          void playNotificationSound('reply', { volume: turnSettings.notificationSoundVolume })
        }
        // Main process decides whether to show the Windows toast: it fires only
        // while the window is minimized or hidden in the tray.
        notifyAgentDone(replyText)
        if (willAutoSpeak && isViewingThisRun()) {
          // BRIEF without a coding model would only fall back later; decide it here.
          const brief =
            autoSpeakSettings.autoVoiceMode === 'brief' && spokenBriefAvailable(autoSpeakSettings)
          void onRead({ id: asstId, role: 'assistant', content: replyText }, { brief })
        }
      }
    },
    [
      activeCodingProcesses,
      activeSessionUseLongMemory,
      codingContextMemo,
      codingContextMemoRef,
      codingFileCacheRef,
      claimSessionIdForDraft,
      contextCompressedThroughIndex,
      effectivePdfOutputDir,
      hiddenContextSummary,
      imageVisionCache,
      input,
      onRead,
      onSessionDirty,
      patchSessionCodingMemo,
      pendingFiles,
      pendingImages,
      refreshLongMemories,
      revealCodingFile,
      runtimeKey,
      runtimeKeyRef,
      setCodingContextMemo,
      setCodingFileTreeNonce,
      setCodingGitNonce,
      setCodingTerminalFeed,
      setImageVisionCache,
      setInput,
      setPendingFiles,
      setPendingImages,
      settings,
      thinkLevelRef,
      ttsCloneRef,
      ttsOk,
      ttsVoiceAnchor,
    ],
  )

  const onStop = useCallback(() => {
    stopSessionRun(runtimeKey)
  }, [runtimeKey])

  /**
   * Abort the live turn (if any) and immediately send a course-correction message.
   * Use when thinking/tools go the wrong way — steers without waiting for the turn to finish.
   */
  const onSteer = useCallback(() => {
    const text = input.trim()
    const hasPayload = !!text || pendingImages.length > 0 || pendingFiles.length > 0
    if (!hasPayload) return
    if (busy) {
      // Soft steer: while a worker batch is live, a text-only draft goes to the
      // running workers instead of aborting the turn. Workers pick it up before
      // their next round and log it on the analysis card. Anything else (images,
      // attachments, no worker batch) keeps the hard abort-and-resend behaviour.
      const slot = sessionAgentStore.getSnapshot(runtimeKey)
      const queue = slot.workerSteer
      if (
        queue &&
        text &&
        pendingImages.length === 0 &&
        pendingFiles.length === 0 &&
        slot.subAgentPanel.busy &&
        slot.subAgentPanel.kind === 'workers'
      ) {
        const verdict = pushWorkerSteer(queue, text)
        if (verdict === 'full') {
          // Never fall through to the hard abort: it would kill the live workers.
          sessionAgentStore.update(runtimeKey, {
            error: 'Too many steers for this run — wait for the workers to finish or press Stop.',
          })
          return
        }
        // 'queued' and 'duplicate' both mean the workers already have (or now get) it.
        setInput('')
        return
      }
      onStop()
      // Stop clears busy synchronously; start the steered turn after any
      // abort handlers scheduled in this tick have a chance to unwind.
      queueMicrotask(() => {
        void onSend({ steer: true })
      })
      return
    }
    void onSend()
  }, [busy, input, onSend, onStop, runtimeKey, setInput, pendingFiles.length, pendingImages.length])

  const startEdit = useCallback(
    (msg: UiMessage) => {
      if (busy) return
      setEditingMessageId(msg.id)
      setEditInputValue(msg.content)
    },
    [busy],
  )

  const cancelEdit = useCallback(() => {
    setEditingMessageId(null)
    setEditInputValue('')
  }, [])

  const commitEdit = useCallback(
    async (msgId: string) => {
      if (busy || contextCompressBusy) return
      const idx = messages.findIndex((m) => m.id === msgId)
      if (idx < 0) return
      const trimmed = editInputValue.trim()
      if (!trimmed) return
      const edited: UiMessage = { ...messages[idx], content: trimmed }
      const truncated = messages.slice(0, idx + 1).map((m, i) => (i === idx ? edited : m))
      setMessages(truncated)
      setEditingMessageId(null)
      setEditInputValue('')
      // Both describe the turns just removed. The memo is only a cache of tool activity,
      // so losing what it knew about the kept turns costs a few re-reads at most.
      setCodingContextMemo(emptyCodingContextMemo(codingProjectPathForRuntimeKey(runtimeKey)))
      resetContextUsage()

      let contextWindow = contextWindowAfterEdit(
        hiddenContextSummary,
        contextCompressedThroughIndex,
        messages.length,
        idx,
      )
      if (contextWindow) {
        const limit = resolveContextLimit(chatModelSettings())
        const restoredTurns = toConversationTurns(truncated.slice(0, idx))
        const needsCompression =
          settings.contextAutoCompress &&
          restoredHistoryNeedsCompression(
            contextUsageInfo,
            toConversationTurns(
              sliceUiHistoryForContext(
                messages,
                hiddenContextSummary,
                contextCompressedThroughIndex,
              ),
            ),
            hiddenContextSummary,
            restoredTurns,
            limit,
          )
        if (needsCompression) {
          // Same tail rule as a normal compress: the exchanges right before the edited
          // message stay word for word.
          const keepFrom = pickCompressionKeepFrom(
            truncated.slice(0, idx),
            0,
            limit.maxTokens * COMPRESSION_KEEP_MAX_RATIO,
          )
          setContextCompressBusy(true)
          try {
            const summary = (
              await compressTurns(toConversationTurns(truncated.slice(0, keepFrom)), '', '')
            ).trim()
            if (summary) contextWindow = { summary, throughIndex: keepFrom }
          } catch {
            // Resend with the raw history; if it does not fit, the provider says so.
          } finally {
            setContextCompressBusy(false)
          }
        }
        onContextCompressed?.({
          summary: contextWindow.summary,
          throughIndex: contextWindow.throughIndex,
          activeSessionId: sessionIdFromRuntimeKey(runtimeKey),
        })
        // A turn started now would read the coding memo of the chat on screen.
        if (runtimeKey !== runtimeKeyRef.current) {
          sessionAgentStore.update(runtimeKey, {
            error: 'Chat changed during compression. Edit and resend the message to continue.',
          })
          return
        }
        setHiddenContextSummary(contextWindow.summary)
        setContextCompressedThroughIndex(contextWindow.throughIndex)
      }
      void onSend({
        text: trimmed,
        history: truncated,
        skipAddUserMsg: true,
        ...(contextWindow ? { contextWindow } : {}),
      })
    },
    [
      busy,
      chatModelSettings,
      codingProjectPathForRuntimeKey,
      compressTurns,
      contextCompressBusy,
      contextCompressedThroughIndex,
      contextUsageInfo,
      editInputValue,
      hiddenContextSummary,
      messages,
      onContextCompressed,
      onSend,
      resetContextUsage,
      runtimeKey,
      runtimeKeyRef,
      setCodingContextMemo,
      setContextCompressBusy,
      setContextCompressedThroughIndex,
      setHiddenContextSummary,
      setMessages,
      settings,
    ],
  )

  const updateMessagePlan = useCallback(
    (messageId: string, plan: PlanArtifact | undefined) => {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== messageId) return m
          // Discarding a card whose prose moved into the plan file must not leave an empty bubble.
          const restored = !plan && !m.content.trim() && m.plan?.notes ? m.plan.notes : m.content
          return { ...m, plan, content: restored }
        }),
      )
      schedulePlanFileWrite(plan)
      onSessionDirty()
    },
    [onSessionDirty, setMessages],
  )

  const approveAndBuildPlan = useCallback(
    (messageId: string, plan: PlanArtifact) => {
      if (busy) return
      const approved: PlanArtifact = { ...plan, status: 'approved' }
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, plan: approved } : m)))
      schedulePlanFileWrite(approved)
      onSessionDirty()
      // Respect composer mode: Team stays Team (workers available). Plan alone → Agent for writes.
      const composerMode = normalizeAgentChatMode(activeAgentModeRef.current ?? settings.agentMode)
      const buildMode: AgentChatMode = composerMode === 'team' ? 'team' : 'agent'
      const teamWorkers =
        buildMode === 'team' &&
        Boolean(settings.toolsEnabled.coding) &&
        Boolean(settings.subAgent?.codingEnabled)
      setAgentModeForActiveChat?.(buildMode)
      const buildText = formatPlanForBuildPrompt(approved, { teamWorkers })
      void onSend({
        text: buildText,
        displayText: `Build approved plan: ${approved.title || 'plan'}`,
        forceAgentMode: buildMode,
        buildFromPlanMessageId: messageId,
      })
    },
    [
      busy,
      onSend,
      onSessionDirty,
      setMessages,
      setAgentModeForActiveChat,
      settings.agentMode,
      settings.subAgent?.codingEnabled,
      settings.toolsEnabled.coding,
    ],
  )

  const revisePlanWithCustomNote = useCallback(
    (_messageId: string, plan: PlanArtifact, customNote: string) => {
      if (busy) return
      const note = customNote.trim()
      if (!note) return
      onSessionDirty()
      setAgentModeForActiveChat?.('plan')
      const reviseText = formatPlanForRevisePrompt(plan, note)
      void onSend({
        text: reviseText,
        forceAgentMode: 'plan',
      })
    },
    [busy, onSend, onSessionDirty, setAgentModeForActiveChat],
  )

  return {
    messages,
    setMessages,
    busy,
    error,
    setError,
    toolPhase,
    toolActivities,
    contextUsageInfo,
    setContextUsageInfo,
    contextWarnDismissed,
    setContextWarnDismissed,
    contextCompressBusy,
    subAgentPanel,
    /** True while a Team-mode worker batch is live (composer soft-steers instead of aborting). */
    workersRunning: Boolean(busy && subAgentPanel.busy && subAgentPanel.kind === 'workers'),
    setSubAgentPanelOpen,
    setSubAgentPanelCollapsed,
    setMessageSubAgentActivity,
    assistantGeneratedImages: media.assistantGeneratedImages,
    setAssistantGeneratedImages: mediaView.setAssistantGeneratedImages,
    assistantSavedImagePaths: media.assistantSavedImagePaths,
    setAssistantSavedImagePaths: mediaView.setAssistantSavedImagePaths,
    assistantImageToolMeta: media.assistantImageToolMeta,
    setAssistantImageToolMeta: mediaView.setAssistantImageToolMeta,
    assistantImageMessageMeta: media.assistantImageMessageMeta,
    setAssistantImageMessageMeta: mediaView.setAssistantImageMessageMeta,
    assistantGeneratedAudios: media.assistantGeneratedAudios,
    setAssistantGeneratedAudios: mediaView.setAssistantGeneratedAudios,
    assistantSavedAudioPaths: media.assistantSavedAudioPaths,
    setAssistantSavedAudioPaths: mediaView.setAssistantSavedAudioPaths,
    assistantAudioToolMeta: media.assistantAudioToolMeta,
    setAssistantAudioToolMeta: mediaView.setAssistantAudioToolMeta,
    assistantAudioMessageMeta: media.assistantAudioMessageMeta,
    setAssistantAudioMessageMeta: mediaView.setAssistantAudioMessageMeta,
    toolResultBanner,
    setToolResultBanner,
    editingMessageId,
    setEditingMessageId,
    editInputValue,
    setEditInputValue,
    editingHistoryRef,
    abortRef,
    activeChatRunIdRef,
    contextOverflowLatchRef,
    resetAssistantMediaState,
    resetContextUsage,
    onSend,
    onStop,
    onSteer,
    startEdit,
    cancelEdit,
    commitEdit,
    updateMessagePlan,
    approveAndBuildPlan,
    revisePlanWithCustomNote,
    summarizeContextNow,
    subAgentUi,
    setBusy,
    runtimeKey,
  }
}

/** @deprecated use DRAFT_RUNTIME_KEY from sessionAgentStore */
export { DRAFT_RUNTIME_KEY }
