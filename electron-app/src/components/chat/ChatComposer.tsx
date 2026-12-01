import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { CHAT_IMAGE_ACCEPT, imageDataUrl } from '@/lib/imageAttachment'
import { chatFileAcceptList } from '@/lib/fileAttachment'
import { resolveHintMode } from '@/lib/promptHint'
import { getChatComposerPlaceholder } from '@/components/chat/chatEmptyState'
import { BrainIcon } from '@/components/icons/BrainIcon'
import type { VoidcastApp } from '@/hooks/useVoidcastApp'
import type { LlmThinkLevel } from '@/lib/settings'
import { supportsMaxThinkLevel } from '@/lib/llmProviders'
import type { AgentChatMode } from '@/types/chat'
import { normalizeAgentChatMode } from '@/types/chat'

type Props = {
  app: Pick<
    VoidcastApp,
    | 'settings'
    | 'setSettings'
    | 'input'
    | 'setInput'
    | 'busy'
    | 'workersRunning'
    | 'contextCompressBusy'
    | 'onSend'
    | 'onStop'
    | 'onSteer'
    | 'pendingImages'
    | 'pendingFiles'
    | 'chatAttachmentInputRef'
    | 'onPickChatAttachments'
    | 'openChatAttachmentPicker'
    | 'processChatAttachmentFiles'
    | 'removePendingImage'
    | 'removePendingFile'
    | 'isRecording'
    | 'sttPending'
    | 'recordingDuration'
    | 'toggleSttRecording'
    | 'activeThinkLevel'
    | 'setThinkLevelForActiveChat'
    | 'activeAgentMode'
    | 'setAgentModeForActiveChat'
    | 'longMemoryBusy'
    | 'messages'
    | 'extractLongMemoryNow'
    | 'requestHint'
  >
}

export function ChatComposer({ app }: Props) {
  const {
    settings,
    setSettings,
    input,
    setInput,
    busy,
    workersRunning,
    contextCompressBusy,
    onSend,
    onStop,
    onSteer,
    pendingImages,
    pendingFiles,
    chatAttachmentInputRef,
    onPickChatAttachments,
    openChatAttachmentPicker,
    processChatAttachmentFiles,
    removePendingImage,
    removePendingFile,
    isRecording,
    sttPending,
    recordingDuration,
    toggleSttRecording,
    activeThinkLevel,
    setThinkLevelForActiveChat,
    activeAgentMode,
    setAgentModeForActiveChat,
    longMemoryBusy,
    messages,
    extractLongMemoryNow,
    requestHint,
  } = app

  // Context compression is a hard lock: typing/sending while the summary is being
  // written would race the history write (see summarizeContextNow). Everything in
  // the composer is frozen until it finishes.
  const compressing = contextCompressBusy

  const canSend = useMemo(
    () =>
      (!!input.trim() || pendingImages.length > 0 || pendingFiles.length > 0) &&
      !busy &&
      !compressing,
    [input, pendingImages.length, pendingFiles.length, busy, compressing],
  )

  // True while the agent is busy and the user has typed (or attached) a next
  // message — can steer now, or remains a draft if they wait for the turn to end.
  const hasPendingDraft = useMemo(
    () => busy && (!!input.trim() || pendingImages.length > 0 || pendingFiles.length > 0),
    [busy, input, pendingImages.length, pendingFiles.length],
  )

  const canSteer = hasPendingDraft

  // While Team-mode workers run, a text-only steer is queued for them (no abort
  // and resend) — mirror useChatAgent.onSteer so the button says what it will do.
  const softSteer =
    workersRunning && !!input.trim() && pendingImages.length === 0 && pendingFiles.length === 0

  // The active chat owns its mode — switching chats, or a background escalation,
  // can no longer retarget this composer.
  const agentMode = normalizeAgentChatMode(activeAgentMode)

  const chatPlaceholder = useMemo(
    () => getChatComposerPlaceholder(settings.uiTheme, agentMode),
    [settings.uiTheme, agentMode],
  )

  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const modeMenuRef = useRef<HTMLDivElement>(null)
  const composerTextareaRef = useRef<HTMLTextAreaElement>(null)

  // Auto-grow: the field expands with the draft up to the CSS cap (`--grow`), then scrolls.
  // Resetting to 'auto' first is what makes it shrink again — without it scrollHeight never
  // decreases and a deleted paragraph leaves a permanently tall box.
  useEffect(() => {
    const el = composerTextareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [input])

  // Hint button state. `hintApplied` remembers the pre-hint draft so it can be restored, and
  // the undo chip is only shown while the field still holds exactly that result — the moment
  // the user types, the chip disappears, so clicking it can never clobber newer text.
  const [hintBusy, setHintBusy] = useState(false)
  const [hintApplied, setHintApplied] = useState<{ result: string; previous: string } | null>(null)

  const hintEnabled = settings.subAgent.hintEnabled === true
  const showHintUndo = hintApplied !== null && input === hintApplied.result
  // One source of truth with the engine: a draft is rewritten, an empty field with a
  // conversation behind it gets a proposed next prompt, and neither means no button at all.
  const hintMode = resolveHintMode(input, messages)
  const canHint = hintEnabled && hintMode !== null && !busy && !compressing

  const runHint = async () => {
    if (hintBusy || !canHint) return
    setHintBusy(true)
    try {
      const next = await requestHint()
      if (next && next !== input) {
        setHintApplied({ result: next, previous: input })
        setInput(next)
      }
    } finally {
      setHintBusy(false)
    }
  }

  useEffect(() => {
    if (!modeMenuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (modeMenuRef.current?.contains(e.target as Node)) return
      setModeMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModeMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [modeMenuOpen])

  // Ctrl+Alt+Shift+M toggles the mic like the composer button. `code` instead of `key`, so it
  // still fires on non-Latin keyboard layouts.
  const sttAvailable = settings.sttProvider === 'openrouter' || settings.sttProvider === 'whistle'
  useEffect(() => {
    if (!sttAvailable) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || !e.altKey || e.code !== 'KeyM') return
      if (e.repeat) return
      e.preventDefault()
      if (compressing) return
      void toggleSttRecording()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [sttAvailable, compressing, toggleSttRecording])

  const [thinkMenuOpen, setThinkMenuOpen] = useState(false)
  const thinkMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!thinkMenuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (thinkMenuRef.current?.contains(e.target as Node)) return
      setThinkMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThinkMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [thinkMenuOpen])

  // undefined = follow Options → LLM → THINK_LEVEL, so changing the global default
  // still reaches every chat that never picked its own level.
  const THINK_OPTIONS: { value: LlmThinkLevel | undefined; label: string }[] = [
    { value: undefined, label: `Default (${settings.llmThinkLevel})` },
    { value: 'off', label: 'Off' },
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    // Kept visible while selected, so a chat set to Max on another provider can be changed back.
    ...(supportsMaxThinkLevel(settings) || activeThinkLevel === 'max'
      ? [{ value: 'max' as const, label: 'Max' }]
      : []),
    { value: 'on', label: 'On' },
  ]
  const effectiveThinkLevel = activeThinkLevel ?? settings.llmThinkLevel

  const selectThinkLevel = (level: LlmThinkLevel | undefined) => {
    setThinkLevelForActiveChat(level)
    setThinkMenuOpen(false)
  }

  const setAgentMode = (mode: AgentChatMode) => {
    setAgentModeForActiveChat(mode)
    setModeMenuOpen(false)
  }

  const MODE_CYCLE: AgentChatMode[] = ['agent', 'ask', 'plan', 'team']
  const toggleAgentMode = () => {
    if (busy) return
    const i = MODE_CYCLE.indexOf(agentMode)
    setAgentMode(MODE_CYCLE[(i + 1) % MODE_CYCLE.length]!)
  }

  const modeLabel =
    agentMode === 'plan'
      ? 'Plan'
      : agentMode === 'ask'
        ? 'Ask'
        : agentMode === 'team'
          ? 'Team'
          : 'Agent'
  const modeTitle =
    agentMode === 'plan'
      ? 'Plan mode (read-only) — Shift+Tab to cycle'
      : agentMode === 'ask'
        ? 'Ask mode (read-only, no plan) — Shift+Tab to cycle'
        : agentMode === 'team'
          ? 'Team mode — up to 2 coding workers — Shift+Tab to cycle'
          : 'Agent mode — Shift+Tab to cycle'
  const modeTriggerClass =
    agentMode === 'plan'
      ? 'composer-mode-trigger--plan'
      : agentMode === 'ask'
        ? 'composer-mode-trigger--ask'
        : agentMode === 'team'
          ? 'composer-mode-trigger--team'
          : 'composer-mode-trigger--agent'

  return (
    <footer className="voidcast-input-area">
      <div className="mx-auto max-w-4xl 2xl:max-w-6xl">
        <input
          id="voidcast-chat-attach-input"
          ref={chatAttachmentInputRef as RefObject<HTMLInputElement>}
          type="file"
          accept={`${CHAT_IMAGE_ACCEPT},${chatFileAcceptList()}`}
          multiple
          className="hidden"
          aria-hidden
          onChange={(e) => void onPickChatAttachments(e)}
        />
        {pendingImages.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-2" aria-live="polite">
            {pendingImages.map((p, i) => (
              <div key={`pending-${i}-${p.base64.slice(0, 8)}`} className="relative shrink-0">
                <img
                  src={imageDataUrl(p.base64, p.mime)}
                  alt=""
                  className="h-12 w-12 rounded border border-void-muted/60 object-cover"
                />
                <button
                  type="button"
                  onClick={() => removePendingImage(i)}
                  className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded border border-void-muted bg-void-black text-[9px] text-void-dim hover:border-neon-red/50 hover:text-neon-red"
                  aria-label="Remove image"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {pendingFiles.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-2" aria-live="polite">
            {pendingFiles.map((f, i) => (
              <div
                key={f.id}
                title={
                  f.referenceOnly
                    ? `${f.path} — path reference only; the agent reads the file itself when it needs it`
                    : f.path
                }
                className={`relative rounded border px-2 py-1 text-xs font-mono ${
                  f.referenceOnly
                    ? 'border-neon-cyan/40 bg-neon-cyan/5 text-neon-cyan'
                    : 'border-void-muted/60 bg-void-black/30 text-void-dim'
                }`}
              >
                <div className="max-w-[16rem] truncate">
                  {f.referenceOnly ? <span className="opacity-70">@ </span> : null}
                  {f.referenceOnly ? f.path : f.name}
                  {f.truncated ? ' [truncated]' : ''}
                </div>
                <button
                  type="button"
                  onClick={() => removePendingFile(i)}
                  className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded border border-void-muted bg-void-black text-[9px] text-void-dim hover:border-neon-red/50 hover:text-neon-red"
                  aria-label={f.referenceOnly ? 'Remove path reference' : 'Remove file'}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <div className={`input-wrapper${compressing ? ' input-wrapper--compressing' : ''}`}>
          {compressing && (
            <div className="composer-compress-banner" role="status" aria-live="polite">
              <span className="composer-compress-banner__spinner" aria-hidden />
              <span className="composer-compress-banner__title">Compressing context</span>
              <p className="composer-compress-banner__text">
                Summarizing older turns. The prompt is locked until this finishes.
              </p>
              <span className="composer-compress-banner__bar" aria-hidden />
            </div>
          )}
          {agentMode === 'plan' && (
            <div className="composer-plan-banner" role="status">
              <span className="composer-plan-banner__title">Plan mode</span>
              <p className="composer-plan-banner__text">
                Read-only exploration — no file writes until you press{' '}
                <span className="text-void-light">Approve &amp; build</span> on the plan card.
              </p>
            </div>
          )}
          {agentMode === 'ask' && (
            <div className="composer-ask-banner" role="status">
              <span className="composer-ask-banner__title">Ask mode</span>
              <p className="composer-ask-banner__text">
                Read-only Q&amp;A — answers your question without changing anything. For actual
                edits, switch to Agent, Team, or Plan mode.
              </p>
            </div>
          )}
          {agentMode === 'team' && (
            <div className="composer-team-banner" role="status">
              <span className="composer-team-banner__title">Team mode</span>
              <p className="composer-team-banner__text">
                Prefer parallel coding workers (up to 2) via run_coding_workers. Agent mode can also
                call workers as an option; Team pushes them as the default for multi-area work.
                Requires Options → SUB → coding sub-agent.
              </p>
            </div>
          )}
          <textarea
            ref={composerTextareaRef}
            className="voidcast-textarea voidcast-textarea--grow"
            rows={2}
            placeholder={compressing ? 'Compressing context…' : chatPlaceholder}
            value={input}
            disabled={compressing}
            aria-busy={compressing}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // Hard lock — no send, no steer, while compression owns the history.
              if (compressing) {
                e.preventDefault()
                return
              }
              if (e.key === 'Tab' && e.shiftKey) {
                e.preventDefault()
                toggleAgentMode()
                return
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (busy) {
                  if (canSteer) void onSteer()
                  return
                }
                void onSend()
              }
            }}
            onPaste={(e) => {
              // Ctrl+V: paste a screenshot/copied image from the clipboard as a
              // pending attachment — same path as drag & drop and the picker.
              const items = e.clipboardData?.items
              if (!items || items.length === 0) return
              const pastedImages: File[] = []
              for (let i = 0; i < items.length; i++) {
                const item = items[i]
                if (item.kind === 'file' && item.type?.startsWith('image/')) {
                  const f = item.getAsFile()
                  if (f) pastedImages.push(f)
                }
              }
              if (pastedImages.length === 0) return
              e.preventDefault()
              void processChatAttachmentFiles(pastedImages)
            }}
          />

          <div className="composer-toolbar">
            <div ref={modeMenuRef} className="composer-mode-menu">
              <button
                type="button"
                disabled={busy || compressing}
                aria-haspopup="menu"
                aria-expanded={modeMenuOpen}
                aria-label={`Mode: ${modeLabel}`}
                title={modeTitle}
                onClick={() => setModeMenuOpen((open) => !open)}
                className={`composer-mode-trigger ${modeTriggerClass}`}
              >
                <span aria-hidden>{modeLabel}</span>
                <svg
                  className={`h-2 w-2 opacity-60 transition-transform ${
                    modeMenuOpen ? 'rotate-180' : ''
                  }`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  aria-hidden
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
              {modeMenuOpen ? (
                <div className="composer-mode-dropdown" role="menu" aria-label="Agent mode">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={agentMode === 'agent'}
                    className={`composer-mode-option composer-mode-option--agent${
                      agentMode === 'agent' ? ' composer-mode-option--active' : ''
                    }`}
                    onClick={() => setAgentMode('agent')}
                  >
                    <span className="w-3 text-center" aria-hidden>
                      {agentMode === 'agent' ? '●' : '○'}
                    </span>
                    <span>Agent</span>
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={agentMode === 'ask'}
                    className={`composer-mode-option composer-mode-option--ask${
                      agentMode === 'ask' ? ' composer-mode-option--active' : ''
                    }`}
                    onClick={() => setAgentMode('ask')}
                  >
                    <span className="w-3 text-center" aria-hidden>
                      {agentMode === 'ask' ? '●' : '○'}
                    </span>
                    <span>Ask</span>
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={agentMode === 'team'}
                    className={`composer-mode-option composer-mode-option--team${
                      agentMode === 'team' ? ' composer-mode-option--active' : ''
                    }`}
                    onClick={() => setAgentMode('team')}
                  >
                    <span className="w-3 text-center" aria-hidden>
                      {agentMode === 'team' ? '●' : '○'}
                    </span>
                    <span>Team</span>
                  </button>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={agentMode === 'plan'}
                    className={`composer-mode-option composer-mode-option--plan${
                      agentMode === 'plan' ? ' composer-mode-option--active' : ''
                    }`}
                    onClick={() => setAgentMode('plan')}
                  >
                    <span className="w-3 text-center" aria-hidden>
                      {agentMode === 'plan' ? '●' : '○'}
                    </span>
                    <span>Plan</span>
                  </button>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              disabled={busy || compressing}
              onClick={() => void openChatAttachmentPicker()}
              className="composer-toolbar-btn text-neon-cyan hover:border-neon-cyan/50 hover:bg-neon-cyan/5"
              title="Attach image or file"
              aria-label="Attach files and images"
            >
              +
            </button>

            {sttAvailable && (
              <button
                type="button"
                disabled={busy || compressing || sttPending}
                onClick={() => void toggleSttRecording()}
                className={`composer-toolbar-btn ${
                  isRecording
                    ? 'border-neon-red bg-neon-red/10 text-neon-red animate-pulse'
                    : 'text-neon-green hover:border-neon-green/50 hover:bg-neon-green/5'
                }`}
                title={
                  isRecording
                    ? `Recording ${recordingDuration}s (click or Ctrl+Alt+Shift+M to stop)`
                    : sttPending
                      ? 'Transcribing...'
                      : 'Voice input (Ctrl+Alt+Shift+M)'
                }
                aria-label={
                  isRecording ? 'Stop recording' : sttPending ? 'Transcribing' : 'Start voice input'
                }
              >
                {sttPending ? (
                  <svg
                    className="h-3.5 w-3.5 animate-spin"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
                  </svg>
                ) : isRecording ? (
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <rect x="6" y="6" width="12" height="12" rx="2" />
                  </svg>
                ) : (
                  <svg
                    className="h-3.5 w-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                    <line x1="12" y1="19" x2="12" y2="23" />
                    <line x1="8" y1="23" x2="16" y2="23" />
                  </svg>
                )}
              </button>
            )}

            {/* Per-chat think level — chip like pinned LLM models, opens upward */}
            <div
              ref={thinkMenuRef}
              className="relative ml-1.5 shrink-0"
              title={
                activeThinkLevel
                  ? 'Think level for this chat — applies from the next message'
                  : 'Think level — follows the Options → Agent default; pick one for this chat'
              }
            >
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={thinkMenuOpen}
                aria-label={`Think level: ${effectiveThinkLevel}`}
                onClick={() => setThinkMenuOpen((open) => !open)}
                className="composer-think-trigger"
              >
                <span>
                  think {effectiveThinkLevel}
                  {activeThinkLevel ? '' : '*'}
                </span>
                <svg
                  className={`h-2 w-2 opacity-70 transition-transform ${
                    thinkMenuOpen ? 'rotate-180' : ''
                  }`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  aria-hidden
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
              {thinkMenuOpen ? (
                <div className="composer-think-dropdown" role="menu" aria-label="Think level">
                  {THINK_OPTIONS.map((opt) => {
                    const isActive = opt.value === activeThinkLevel
                    return (
                      <button
                        key={opt.value ?? 'default'}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isActive}
                        className={`composer-think-option${
                          isActive ? ' composer-think-option--active' : ''
                        }`}
                        onClick={() => selectThinkLevel(opt.value)}
                      >
                        <span className="w-2 text-center" aria-hidden>
                          {isActive ? '●' : '○'}
                        </span>
                        <span>{opt.label}</span>
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>

            <button
              type="button"
              disabled={busy || compressing || longMemoryBusy || messages.length === 0}
              onClick={() => void extractLongMemoryNow()}
              className="ml-1.5 inline-flex cursor-pointer items-center text-neon-cyan/80 transition-colors hover:text-neon-cyan disabled:cursor-not-allowed disabled:opacity-40"
              title="Pick long-term memories from this chat"
              aria-label={longMemoryBusy ? 'Extracting long-term memories…' : 'Long memory picker'}
            >
              {longMemoryBusy ? (
                <span
                  className="inline-block h-2 w-2 animate-spin rounded-full border-2 border-void-dim border-t-neon-cyan"
                  aria-hidden
                />
              ) : (
                <BrainIcon className="h-3 w-3" />
              )}
            </button>

            {/* Right cluster: `.composer-send-btn` carries `ml-auto`, so several of them as
                direct toolbar children each eat a share of the free space and float in the
                middle. One wrapper keeps a single auto-margin and a tight gap. */}
            <div className="composer-action-group">
              {hintEnabled ? (
                <button
                  type="button"
                  disabled={hintBusy || !canHint}
                  onClick={() => void runHint()}
                  className="composer-send-btn composer-send-btn--hint"
                  title={
                    busy
                      ? 'Hint — wait for the running turn to finish'
                      : compressing
                        ? 'Hint — context compression is running'
                        : hintMode === 'suggest'
                          ? 'Hint — ask the sub-agent for the best next prompt from this conversation'
                          : hintMode === 'rewrite'
                            ? 'Hint — rewrite this draft with the sub-agent model, using the whole chat'
                            : 'Hint — type a draft, or come back once there is a conversation'
                  }
                  aria-label="Improve prompt with the sub-agent"
                >
                  {hintBusy ? (
                    <span className="composer-send-spinner" aria-hidden />
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M12 3l1.7 4.3L18 9l-4.3 1.7L12 15l-1.7-4.3L6 9l4.3-1.7L12 3z" />
                      <path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" />
                    </svg>
                  )}
                </button>
              ) : null}

              {showHintUndo && hintApplied ? (
                <button
                  type="button"
                  onClick={() => {
                    setInput(hintApplied.previous)
                    setHintApplied(null)
                  }}
                  className="composer-send-btn composer-send-btn--hint-undo"
                  title="Restore the draft you had before the hint"
                  aria-label="Restore previous draft"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M3 8h11a5 5 0 0 1 0 10H8" />
                    <path d="M7 4L3 8l4 4" />
                  </svg>
                </button>
              ) : null}

              {compressing ? (
                <button
                  type="button"
                  disabled
                  className="composer-send-btn composer-send-btn--compress"
                  title="Compressing context — sending locked"
                  aria-label="Compressing context, sending locked"
                >
                  <span className="composer-send-spinner" aria-hidden />
                </button>
              ) : busy ? (
                <div className="composer-send-group">
                  {canSteer ? (
                    <button
                      type="button"
                      onClick={() => void onSteer()}
                      className={`composer-send-btn composer-send-btn--steer${
                        softSteer ? ' composer-send-btn--steer-soft' : ''
                      }`}
                      title={
                        softSteer
                          ? 'Steer — hand this to the running workers (applied to their next step)'
                          : 'Steer — stop and redirect the agent with this message'
                      }
                      aria-label={softSteer ? 'Steer workers' : 'Steer agent'}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M12 2v4" />
                        <path d="M12 18v4" />
                        <path d="M4.93 4.93l2.83 2.83" />
                        <path d="M16.24 16.24l2.83 2.83" />
                        <path d="M2 12h4" />
                        <path d="M18 12h4" />
                        <path d="M4.93 19.07l2.83-2.83" />
                        <path d="M16.24 7.76l2.83-2.83" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={onStop}
                    className="composer-send-btn composer-send-btn--stop"
                    title="Stop generation"
                    aria-label="Stop generation"
                  >
                    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                      <rect x="6" y="6" width="12" height="12" rx="1" />
                    </svg>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={() => void onSend()}
                  className="composer-send-btn"
                  aria-label="Send message"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M22 2L11 13" />
                    <path d="M22 2L15 22L11 13L2 9L22 2Z" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {hasPendingDraft && (
            <div
              className="composer-draft-status composer-draft-status--steer"
              role="status"
              aria-live="polite"
            >
              <svg
                className="composer-draft-status__icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden
              >
                <path d="M12 2v4" />
                <path d="M12 18v4" />
                <path d="M4.93 4.93l2.83 2.83" />
                <path d="M16.24 16.24l2.83 2.83" />
                <path d="M2 12h4" />
                <path d="M18 12h4" />
                <path d="M4.93 19.07l2.83-2.83" />
                <path d="M16.24 7.76l2.83-2.83" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              <span className="composer-draft-status__text">
                Steer ready — press <kbd>Enter</kbd> to redirect the agent now
              </span>
            </div>
          )}
        </div>

        {(pendingImages.length > 0 || pendingFiles.length > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-void-dim">
            {pendingImages.length > 0 && (
              <span className="text-neon-cyan/70">
                {pendingImages.length} image{pendingImages.length === 1 ? '' : 's'} attached
              </span>
            )}
            {pendingFiles.length > 0 && (
              <span className="text-neon-green/70">
                {pendingFiles.length} file{pendingFiles.length === 1 ? '' : 's'} attached
              </span>
            )}
          </div>
        )}
      </div>
    </footer>
  )
}
