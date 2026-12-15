import type { AgentToolActivity, AgentToolUiPhase } from '@/lib/agentToolPhase'
import { useElapsedMs } from '@/hooks/useElapsedMs'
import { formatCountdown, formatDurationMs } from '@/lib/turnTimer'

export function CrtOverlay() {
  return <div className="crt-overlay" aria-hidden="true" />
}

export function AmbientParticles() {
  return (
    <div className="ambient-particles" aria-hidden="true">
      {Array.from({ length: 20 }).map((_, i) => (
        <div
          key={i}
          className="particle"
          style={{
            left: `${Math.random() * 100}%`,
            animationDelay: `${Math.random() * 10}s`,
            animationDuration: `${10 + Math.random() * 10}s`,
          }}
        />
      ))}
    </div>
  )
}

export function GlitchText({
  children,
  className = '',
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <span className={`glitch-text ${className}`} data-text={children}>
      {children}
    </span>
  )
}

const TOOL_PHASE_UI: Record<AgentToolUiPhase, { icon: string; label: string; className: string }> =
  {
    search: { icon: '⌕', label: 'SEARCHING_NET', className: 'search' },
    youtube: { icon: '▶', label: 'YOUTUBE_PROC', className: 'youtube' },
    scrape: { icon: '⬡', label: 'SCRAPING', className: 'scrap' },
    browser: { icon: '⬡', label: 'BROWSER', className: 'scrap' },
    pdf: { icon: '⬡', label: 'PDF_EXPORT', className: 'pdf' },
    image: { icon: '◌', label: 'IMAGE_GEN', className: 'image' },
    vision: { icon: '◎', label: 'IMAGE_RECALL', className: 'vision' },
    music: { icon: '♫', label: 'MUSIC_GEN', className: 'music' },
    audio: { icon: '♫', label: 'AUDIO_SHOW', className: 'music' },
    tts: { icon: '◈', label: 'TTS_GEN', className: 'tts' },
    coding_list: { icon: '⊢', label: 'CODING_FILES', className: 'coding' },
    coding_read: { icon: '◊', label: 'CODING_READ', className: 'coding' },
    coding_write: { icon: '▹', label: 'CODING_WRITE', className: 'coding' },
    coding_edit: { icon: '✎', label: 'CODING_EDIT', className: 'coding' },
    coding_search: { icon: '◇', label: 'CODING_FIND', className: 'coding' },
    coding_glob: { icon: '◎', label: 'CODING_GLOB', className: 'coding' },
    coding_outline: { icon: '⎘', label: 'CODING_OUTLINE', className: 'coding' },
    coding_git: { icon: '⎇', label: 'CODING_GIT', className: 'coding' },
    coding_typecheck: { icon: 'τ', label: 'TYPECHECK', className: 'coding' },
    coding_shell: { icon: '$', label: 'CODING_SHELL', className: 'coding' },
    coding_explore: { icon: '◎', label: 'CODING_EXPLORE', className: 'coding' },
    memory: { icon: '◉', label: 'MEMORY', className: 'memory' },
    skill: { icon: '✦', label: 'READ_SKILL', className: 'skill' },
    plan: { icon: '✎', label: 'PLAN_MODE', className: 'plan' },
    plan_progress: { icon: '✓', label: 'PLAN_PROGRESS', className: 'plan' },
    mcp: { icon: '⬡', label: 'MCP', className: 'other' },
    other: { icon: '◈', label: 'TOOL', className: 'other' },
  }

/** One running tool with a live elapsed timer (countdown when the timeout is known). */
function ToolActivityRow({ activity }: { activity: AgentToolActivity }) {
  const tool = TOOL_PHASE_UI[activity.phase || 'other']
  const elapsed = useElapsedMs(activity.startedAt, undefined, activity.startedAt != null)
  const timeLabel =
    activity.startedAt == null
      ? null
      : activity.timeoutSec
        ? formatCountdown(elapsed ?? 0, activity.timeoutSec)
        : formatDurationMs(elapsed ?? 0)
  const overtime = activity.timeoutSec != null && (elapsed ?? 0) > activity.timeoutSec * 1000
  return (
    <div
      className={`tool-indicator ${tool.className}${overtime ? ' tool-indicator--overtime' : ''}`}
    >
      <span className="opacity-70">{tool.icon}</span>
      <span>{tool.label}</span>
      <span className="ml-2 text-[10px] opacity-60">{activity.name}</span>
      {timeLabel ? (
        <span className="ml-2 text-[10px] opacity-80 tabular-nums">{timeLabel}</span>
      ) : null}
      <span className="ml-2 animate-pulse">_</span>
    </div>
  )
}

export function ToolIndicator({
  phase,
  activities,
}: {
  phase: AgentToolUiPhase | null
  activities?: AgentToolActivity[]
}) {
  if (activities?.length) {
    return (
      <div className="space-y-1" aria-live="polite" aria-label="Active tool calls">
        {activities.length > 1 ? (
          <div className="text-[10px] font-mono text-void-dim">
            PARALLEL_TOOLS · {activities.length} ACTIVE
          </div>
        ) : null}
        {activities.map((activity) => (
          <ToolActivityRow key={activity.id} activity={activity} />
        ))}
      </div>
    )
  }

  if (!phase) return null

  const tool = TOOL_PHASE_UI[phase]

  return (
    <div className={`tool-indicator ${tool.className}`}>
      <span className="opacity-70">{tool.icon}</span>
      <span>{tool.label}</span>
      <span className="ml-2 animate-pulse">_</span>
    </div>
  )
}
