import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileTree } from '@/components/coding/FileTree'
import { ProjectTrustBar } from '@/components/coding/ProjectTrustBar'
import { FolderIcon } from '@/components/icons/FolderIcon'
import { FilePreview } from '@/components/coding/FilePreview'
import { TerminalView, type TerminalTab } from '@/components/coding/TerminalView'
import { BrowserPane } from '@/components/BrowserPane'
import { GitHistory } from '@/components/coding/GitHistory'
import { filterCodingTreeEntries } from '@/lib/codingTreeFilter'
import {
  buildGitStatusByPath,
  formatGitBranchBadge,
  normalizeGitPath,
  parseGitStatusText,
  type GitStatusEntry,
} from '@/lib/gitStatusParse'
import { appendTerminalChunk, expandTextToTerminalLines } from '@/lib/terminalChunks'
import {
  appendShellRows,
  clearTerminalTab,
  closeProcessTab,
  emptyTerminalBuffers,
  linesForTab,
  processTabId,
  processTabLabel,
  routeFeedLines,
  type TerminalBuffers,
} from '@/lib/terminalTabs'
import { consumeLastExecuteCommandStreamed } from '@/lib/codingCommandStream'
import {
  clampCodingFileTreeHeight,
  clampCodingTerminalHeight,
  CODING_FILE_TREE_HEIGHT_MAX,
  CODING_FILE_TREE_HEIGHT_MIN,
  CODING_TERMINAL_HEIGHT_MAX,
  CODING_TERMINAL_HEIGHT_MIN,
  type AppSettings,
  type CodingSettings,
} from '@/lib/settings'
import {
  invokeCodingGit,
  invokeCodingWatchProject,
  invokeExecuteCodingCommand,
  invokeKillCodingCommand,
  invokeListCodingDirectory,
  invokeWriteCodingStdin,
  invokePickCodingDirectory,
  invokeReadCodingFile,
  invokeWriteCodingFile,
  invokeDeleteCodingPath,
  subscribeCodingFsChange,
} from '@/lib/codingTools'
import { isCodingPreviewImage, loadCodingPreviewImage } from '@/lib/codingImagePreview'
import { codingRevealParentDirs, type CodingRevealRequest } from '@/lib/codingReveal'
import { isWindowForeground } from '@/lib/windowFocus'
import { getMcpStatus, type McpServerStatus } from '@/lib/mcpTools'
import type { CodingFileNode, TerminalLine } from '@/types/coding'

type CodingUiVisibilityPatch = Partial<
  Pick<
    CodingSettings,
    | 'showFileTree'
    | 'showFilePreview'
    | 'showTerminal'
    | 'showWeb'
    | 'showGit'
    | 'panelWidthPx'
    | 'fileTreeHeightPx'
    | 'terminalHeightPx'
  >
>

type Props = {
  settings: AppSettings
  /** Folder of the chat on screen ('' = General). Owned per chat, not by settings. */
  projectPath?: string
  onUpdateProjectPath: (path: string) => void
  onCodingUiChange: (patch: CodingUiVisibilityPatch) => void
  /** Controlled panel width from chat ↔ panel splitter. */
  widthPx?: number
  /** Increments when agent mutates the project on disk; refreshes file tree while panel is open. */
  fileTreeRevision?: number
  /** Increments when agent mutates disk or runs git tools; refreshes git colors. */
  gitRevision?: number
  /** Agent `execute_command` lines only (mirrors shell); manual RUN output is appended locally. */
  agentShellFeed?: TerminalLine[]
  /** Bumps when chat/session changes; clears local terminal + seen agent line ids. */
  agentShellEpoch?: number
  /** Agent write/edit: expand parents + open preview. */
  revealRequest?: CodingRevealRequest | null
  /** Foreground coding command currently streaming. */
  commandRunning?: boolean
  onStopCommand?: () => void
  /**
   * Chat runtime key for multi-session isolation (shell ownership).
   * Manual RUN attaches output to this owner.
   */
  codingOwnerId?: string
  /**
   * Add a project-relative path to the chat composer as a reference chip. Only
   * the path reaches the model (no snapshot text) and it reads the file itself
   * with `read_file` when it needs the contents.
   */
  onReferencePath?: (relPath: string) => void
  /** Trust the bound folder (unlocks its AGENTS.md, project skills and .mcp.json). */
  onTrustProject?: (projectPath: string) => void
  /** Jump to Options → Tools (MCP servers) from the header status chip. */
  onOpenMcpOptions?: () => void
}

type PreviewMode = 'file' | 'diff' | 'image'

const SECTION_KEYS = ['showFileTree', 'showFilePreview', 'showTerminal'] as const

/** The three body panes. WEB is not a pane — it is a mode (see PANEL_MODE_META + the header switch). */
const SECTION_META: Record<(typeof SECTION_KEYS)[number], { label: string; title: string }> = {
  showFileTree: { label: 'FILES', title: 'Toggle file tree' },
  showFilePreview: { label: 'PREVIEW', title: 'Toggle file preview' },
  showTerminal: { label: 'TERM', title: 'Toggle terminal output' },
}

/** Header mode switch: the pane stack, the browser, or commit history taking over the whole body. */
const PANEL_MODES = ['coding', 'web', 'git'] as const

const PANEL_MODE_META: Record<(typeof PANEL_MODES)[number], { label: string; title: string }> = {
  coding: { label: '◆ CODING', title: 'Coding panel: file tree, preview and terminal' },
  web: {
    label: '● WEB',
    title: 'Voidcast browser — the same view the agent drives with browser_* tools',
  },
  git: {
    label: '⑂ GIT',
    title: 'Commit history — browse previous commits, changed files and diffs',
  },
}

/**
 * Restore keyboard focus after a native dialog.
 *
 * Never call `window.focus()` on a background/minimized window: Electron lifts the
 * OS window to the front, which yanks the app out of the taskbar while the agent
 * is working. Gate on the main-process window state — `document.hasFocus()` stays
 * true for a minimized window, so it lets the raise through.
 */
async function refocusAppWindow(): Promise<void> {
  if (!(await isWindowForeground())) return
  window.focus()
  requestAnimationFrame(() => {
    void isWindowForeground().then((ok) => {
      if (ok) window.focus()
    })
  })
}

/** Compare two project-relative paths regardless of separator style. */
function sameCodingPath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false
  return normalizeGitPath(a) === normalizeGitPath(b)
}

/**
 * MCP connection summary for the header row.
 *
 * Never passes `ensure`: the header must not spawn MCP servers (npx / uvx) just
 * because the coding panel is on screen. Main answers a passive read from this
 * folder's config files, so the server list is right before anything connects,
 * and it sends `mcp-status-changed` whenever a server connects, fails or closes,
 * so the chip follows a slow startup connect without polling.
 */
function McpStatusChip({
  settings,
  projectPath,
  onOpen,
}: {
  settings: AppSettings
  projectPath?: string
  onOpen?: () => void
}) {
  const [servers, setServers] = useState<McpServerStatus[]>([])
  const [changeTick, setChangeTick] = useState(0)
  const enabledServers = settings.mcpServerEnabled
  const trustedProjectPaths = settings.mcpTrustedProjectPaths

  useEffect(() => {
    const subscribe = window.voidcast?.onMcpStatusChanged
    if (!subscribe) return
    // Servers report one by one while connecting; one read per burst is enough.
    let timer: ReturnType<typeof setTimeout> | null = null
    const unsubscribe = subscribe(() => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setChangeTick((n) => n + 1), 150)
    })
    return () => {
      if (timer) clearTimeout(timer)
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!settings.mcpEnabled) {
      setServers([])
      return
    }
    let cancelled = false
    void getMcpStatus(projectPath || undefined, false, enabledServers, trustedProjectPaths)
      .then((res) => {
        if (!cancelled) setServers(res.status)
      })
      .catch(() => {
        if (!cancelled) setServers([])
      })
    return () => {
      cancelled = true
    }
  }, [settings.mcpEnabled, projectPath, enabledServers, trustedProjectPaths, changeTick])

  const active = servers.filter((s) => s.state !== 'disabled')
  if (!settings.mcpEnabled || active.length === 0) return null

  const running = active.filter((s) => s.state === 'running').length
  const failed = active.filter((s) => s.state === 'error').length
  // 'stopped' is not a fault: nothing has connected yet this session.
  const tone = failed > 0 ? 'bg-neon-red' : running > 0 ? 'bg-neon-green' : 'bg-neon-yellow'
  const detail = active
    .map((s) => {
      // A stopped OAuth server is waiting on a sign-in, not on the next turn.
      const state = s.authState === 'needs_sign_in' ? `${s.state}, needs sign-in` : s.state
      const tools = s.toolCount > 0 ? ` (${s.toolCount} tools)` : ''
      return `${s.id}: ${state}${tools}${s.error ? ` — ${s.error}` : ''}`
    })
    .join('\n')
  // Name a server only when one is the whole story: the single failure is what the
  // user needs to see, else the single live connection. With several, names would
  // crowd the tab row on a narrow panel, so the count stays and the tooltip lists them.
  const failedOnly = failed === 1 ? active.find((s) => s.state === 'error') : undefined
  const runningOnly =
    failed === 0 && running === 1 ? active.find((s) => s.state === 'running') : undefined
  const named = failedOnly ?? runningOnly

  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!onOpen}
      title={`MCP servers\n${detail}${onOpen ? '\n\nClick for Options → Tools' : ''}`}
      aria-label={`MCP servers: ${running} of ${active.length} running${
        named ? `, ${named.id} ${named.state}` : ''
      }`}
      className="flex shrink-0 items-center gap-1.5 rounded border border-void-muted/50 px-2 py-1 font-mono text-[11px] uppercase tracking-wide text-void-dim/70 transition-colors hover:border-void-dim hover:text-void-text disabled:cursor-default disabled:hover:border-void-muted/50 disabled:hover:text-void-dim/70"
    >
      <span>MCP</span>
      {named ? (
        // Server ids are case-sensitive config keys, so they keep their own case.
        <span className="max-w-[10rem] truncate normal-case tracking-normal">{named.id}</span>
      ) : (
        <span className="tabular-nums">
          {running}/{active.length}
        </span>
      )}
      <span className={`h-2 w-2 rounded-full ${tone}`} aria-hidden />
    </button>
  )
}

export function CodingPanel({
  settings,
  projectPath: chatProjectPath = '',
  onUpdateProjectPath,
  onCodingUiChange,
  widthPx,
  fileTreeRevision = 0,
  gitRevision = 0,
  agentShellFeed = [],
  agentShellEpoch = 0,
  revealRequest = null,
  commandRunning = false,
  onStopCommand,
  codingOwnerId,
  onReferencePath,
  onTrustProject,
  onOpenMcpOptions,
}: Props) {
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [previewContent, setPreviewContent] = useState('')
  const [previewImageSrc, setPreviewImageSrc] = useState<string | null>(null)
  const [previewMode, setPreviewMode] = useState<PreviewMode>('file')
  const [previewDiffStaged, setPreviewDiffStaged] = useState(false)
  /** Local bump so panel RUN also reloads git colors. */
  const [localGitBump, setLocalGitBump] = useState(0)
  const [localGitHistoryBump, setLocalGitHistoryBump] = useState(0)
  const [gitStatusByPath, setGitStatusByPath] = useState<Map<string, GitStatusEntry>>(
    () => new Map(),
  )
  const [gitBranchLabel, setGitBranchLabel] = useState<string | null>(null)
  const [dirtyOnly, setDirtyOnly] = useState(false)
  const [commitMessage, setCommitMessage] = useState('')
  const [commitBusy, setCommitBusy] = useState(false)
  const [commitOpen, setCommitOpen] = useState(false)
  const [fileTreeHeight, setFileTreeHeight] = useState(() =>
    clampCodingFileTreeHeight(settings.coding.fileTreeHeightPx),
  )
  const [terminalHeight, setTerminalHeight] = useState(() =>
    clampCodingTerminalHeight(settings.coding.terminalHeightPx),
  )
  const [isTreeResizing, setIsTreeResizing] = useState(false)
  const [isBottomResizing, setIsBottomResizing] = useState(false)
  // Agent commands, the user's own RUN commands and each background process get separate
  // buffers, so a dev server's log never scrolls away a build's error or what the user typed.
  const [term, setTerm] = useState<TerminalBuffers>(emptyTerminalBuffers)
  const [terminalTab, setTerminalTab] = useState('agent')
  const terminalTabRef = useRef('agent')
  const [unreadTabs, setUnreadTabs] = useState<Record<string, boolean>>({})
  const seenTabLinesRef = useRef<Record<string, TerminalLine[]>>({})
  /** Run started from the RUN row; while set, the input writes to its stdin. */
  const [shellRunId, setShellRunId] = useState<string | null>(null)
  const shellRunPendingRef = useRef(false)
  const [command, setCommand] = useState('')
  /** Oldest → newest; used for ↑ / ↓ in command input (bash-style). */
  const [commandHistory, setCommandHistory] = useState<string[]>([])
  /** `null` = new line; `0` = most recent history entry; larger = older. */
  const [historyFromEnd, setHistoryFromEnd] = useState<number | null>(null)
  const commandHistoryDraftRef = useRef('')
  const [files, setFiles] = useState<CodingFileNode[]>([])
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set())
  const [childrenByDir, setChildrenByDir] = useState<Record<string, CodingFileNode[]>>({})
  const [editing, setEditing] = useState(false)
  const [editDraft, setEditDraft] = useState('')
  const [editBaseline, setEditBaseline] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  const [editSessionKey, setEditSessionKey] = useState(0)

  const expandedDirsRef = useRef(expandedDirs)
  expandedDirsRef.current = expandedDirs

  const revealRequestRef = useRef(revealRequest)
  revealRequestRef.current = revealRequest

  const bodySplitRef = useRef<HTMLDivElement>(null)
  const seenAgentShellIdsRef = useRef<Set<string>>(new Set())
  const gitStatusByPathRef = useRef(gitStatusByPath)
  gitStatusByPathRef.current = gitStatusByPath

  /**
   * True once the user picks a file by hand in the tree. Agent reveals then only
   * expand the tree + refresh git and never yank the preview to the agent's file.
   */
  const userPinnedPreviewRef = useRef(false)

  const selectedPathRef = useRef(selectedPath)
  selectedPathRef.current = selectedPath

  const resetEditState = useCallback(() => {
    setEditing(false)
    setEditDraft('')
    setEditBaseline('')
    setEditBusy(false)
  }, [])

  const confirmDiscardEdit = useCallback(
    async (opts?: { background?: boolean }): Promise<boolean> => {
      if (!editing || editDraft === editBaseline) return true
      // A background reveal (agent write/edit) must not pop a native modal: the
      // dialog lifts the minimized window to the front. Skip the reveal instead —
      // the unsaved draft is kept. Check the real window state, not
      // document.hasFocus() (which stays true while minimized).
      if (opts?.background && !(await isWindowForeground())) return false
      const ok = window.confirm('Discard unsaved edits?')
      if (ok) void refocusAppWindow()
      return ok
    },
    [editing, editDraft, editBaseline],
  )

  // The folder belongs to the chat on screen; settings only seed it at boot.
  const projectPath = chatProjectPath.trim()
  const { showFileTree, showFilePreview, showTerminal, showWeb, showGit } = settings.coding
  const showExclusiveMode = showWeb || showGit
  const savedFileTreeHeight = settings.coding.fileTreeHeightPx
  const savedTerminalHeight = settings.coding.terminalHeightPx

  useEffect(() => {
    if (!isTreeResizing) {
      setFileTreeHeight(clampCodingFileTreeHeight(savedFileTreeHeight))
    }
  }, [savedFileTreeHeight, isTreeResizing])

  useEffect(() => {
    setTerminalHeight(clampCodingTerminalHeight(savedTerminalHeight))
  }, [savedTerminalHeight])

  const persistFileTreeHeight = useCallback(
    (px: number) => {
      const next = clampCodingFileTreeHeight(px, bodySplitRef.current?.clientHeight)
      setFileTreeHeight(next)
      onCodingUiChange({ fileTreeHeightPx: next })
    },
    [onCodingUiChange],
  )

  const onTreeResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      const handle = e.currentTarget
      handle.setPointerCapture(e.pointerId)
      setIsTreeResizing(true)
      const prevCursor = document.body.style.cursor
      const prevUserSelect = document.body.style.userSelect
      document.body.style.cursor = 'row-resize'
      document.body.style.userSelect = 'none'
      const startY = e.clientY
      const startHeight = fileTreeHeight

      const onMove = (ev: PointerEvent) => {
        const next = clampCodingFileTreeHeight(
          startHeight + (ev.clientY - startY),
          bodySplitRef.current?.clientHeight,
        )
        setFileTreeHeight(next)
      }

      const onUp = (ev: PointerEvent) => {
        handle.releasePointerCapture(ev.pointerId)
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onUp)
        handle.removeEventListener('pointercancel', onUp)
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevUserSelect
        setIsTreeResizing(false)
        persistFileTreeHeight(startHeight + (ev.clientY - startY))
      }

      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onUp)
      handle.addEventListener('pointercancel', onUp)
    },
    [fileTreeHeight, persistFileTreeHeight],
  )

  const persistBottomHeight = useCallback(
    (px: number) => {
      const next = clampCodingTerminalHeight(px, bodySplitRef.current?.clientHeight)
      setTerminalHeight(next)
      onCodingUiChange({ terminalHeightPx: next })
    },
    [onCodingUiChange],
  )

  const onBottomResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      const handle = e.currentTarget
      handle.setPointerCapture(e.pointerId)
      setIsBottomResizing(true)
      const prevCursor = document.body.style.cursor
      const prevUserSelect = document.body.style.userSelect
      document.body.style.cursor = 'row-resize'
      document.body.style.userSelect = 'none'
      const startY = e.clientY
      const startHeight = terminalHeight

      const onMove = (ev: PointerEvent) => {
        const next = clampCodingTerminalHeight(
          startHeight - (ev.clientY - startY),
          bodySplitRef.current?.clientHeight,
        )
        setTerminalHeight(next)
      }

      const onUp = (ev: PointerEvent) => {
        handle.releasePointerCapture(ev.pointerId)
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onUp)
        handle.removeEventListener('pointercancel', onUp)
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevUserSelect
        setIsBottomResizing(false)
        const next = clampCodingTerminalHeight(
          startHeight - (ev.clientY - startY),
          bodySplitRef.current?.clientHeight,
        )
        setTerminalHeight(next)
        onCodingUiChange({ terminalHeightPx: next })
      }

      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onUp)
      handle.addEventListener('pointercancel', onUp)
    },
    [terminalHeight, onCodingUiChange],
  )

  /** Remembers the pane combination an exclusive mode (WEB/GIT) replaced, so leaving restores it. */
  const preExclusiveSectionsRef = useRef<{
    showFileTree: boolean
    showFilePreview: boolean
    showTerminal: boolean
  } | null>(null)

  /**
   * CODING ⇄ WEB ⇄ GIT. Exclusive modes store the visible panes here and blank
   * them; leaving one restores exactly that combination (never an empty body).
   * Switching WEB → GIT (or back) keeps the stored combination and only flips
   * the exclusive flags.
   */
  const setPanelMode = useCallback(
    (mode: (typeof PANEL_MODES)[number]) => {
      const { showWeb: curWeb, showGit: curGit } = settings.coding
      const inExclusive = curWeb || curGit
      if (mode === 'coding') {
        if (!inExclusive) return
        const prev = preExclusiveSectionsRef.current
        preExclusiveSectionsRef.current = null
        const restored =
          prev && (prev.showFileTree || prev.showFilePreview || prev.showTerminal)
            ? prev
            : { showFileTree: true, showFilePreview: true, showTerminal: true }
        onCodingUiChange({ showWeb: false, showGit: false, ...restored })
        return
      }
      const wantWeb = mode === 'web'
      if (wantWeb ? curWeb : curGit) return
      if (!inExclusive) {
        preExclusiveSectionsRef.current = {
          showFileTree: settings.coding.showFileTree,
          showFilePreview: settings.coding.showFilePreview,
          showTerminal: settings.coding.showTerminal,
        }
      }
      if (wantWeb) {
        onCodingUiChange({
          showWeb: true,
          showGit: false,
          showFileTree: false,
          showFilePreview: false,
          showTerminal: false,
        })
      } else {
        onCodingUiChange({
          showGit: true,
          showWeb: false,
          showFileTree: false,
          showFilePreview: false,
          showTerminal: false,
        })
      }
    },
    [onCodingUiChange, settings.coding],
  )

  const toggleSection = useCallback(
    (key: (typeof SECTION_KEYS)[number]) => {
      const cur = settings.coding[key]
      // Never leave the body empty: the last visible pane stays on.
      if (cur) {
        const othersOn = SECTION_KEYS.filter((k) => k !== key).some((k) => settings.coding[k])
        if (!othersOn) return
      }
      onCodingUiChange({ [key]: !cur })
    },
    [onCodingUiChange, settings.coding],
  )

  useEffect(() => {
    seenAgentShellIdsRef.current.clear()
  }, [projectPath])

  useEffect(() => {
    setCommandHistory([])
    setHistoryFromEnd(null)
    commandHistoryDraftRef.current = ''
    userPinnedPreviewRef.current = false
    setSelectedPath(null)
    setPreviewContent('')
    setPreviewImageSrc(null)
    setPreviewMode('file')
    setPreviewDiffStaged(false)
    setGitStatusByPath(new Map())
    setGitBranchLabel(null)
    setDirtyOnly(false)
    setCommitMessage('')
    setCommitOpen(false)
    setFiles([])
    setChildrenByDir({})
    setExpandedDirs(new Set())
    resetEditState()
  }, [projectPath, resetEditState])

  const pushTerminal = useCallback((stream: TerminalLine['stream'], text: string) => {
    const idBase = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
    const rows = expandTextToTerminalLines(stream, text, idBase)
    if (rows.length === 0) return
    setTerm((prev) => appendShellRows(prev, rows))
  }, [])

  const selectTerminalTab = useCallback((tab: string) => {
    terminalTabRef.current = tab
    setTerminalTab(tab)
    setUnreadTabs((prev) => (prev[tab] ? { ...prev, [tab]: false } : prev))
  }, [])

  // Dot on every tab whose buffer changed while another tab was shown.
  useEffect(() => {
    const current: Record<string, TerminalLine[]> = {
      agent: term.agent,
      shell: term.shell,
      ...Object.fromEntries(term.procs.map((p) => [processTabId(p.runId), p.lines])),
    }
    const changed = Object.keys(current).filter(
      (id) =>
        id !== terminalTabRef.current &&
        current[id].length > 0 &&
        current[id] !== seenTabLinesRef.current[id],
    )
    seenTabLinesRef.current = current
    if (changed.length === 0) return
    setUnreadTabs((prev) => {
      const next = { ...prev }
      for (const id of changed) next[id] = true
      return next
    })
  }, [term])

  const closeProcTab = useCallback((runId: string) => {
    setTerm((prev) => closeProcessTab(prev, runId))
    if (terminalTabRef.current === processTabId(runId)) {
      terminalTabRef.current = 'agent'
      setTerminalTab('agent')
    }
  }, [])

  const refreshGitStatus = useCallback(async () => {
    if (!projectPath) {
      setGitStatusByPath(new Map())
      setGitBranchLabel(null)
      return
    }
    const out = await invokeCodingGit(projectPath, { mode: 'status' })
    if (!out.ok) {
      setGitStatusByPath(new Map())
      setGitBranchLabel(null)
      return
    }
    const parsed = parseGitStatusText(out.text)
    setGitStatusByPath(buildGitStatusByPath(parsed))
    setGitBranchLabel(parsed.branch ? formatGitBranchBadge(parsed.branch) : null)
  }, [projectPath])

  useEffect(() => {
    void refreshGitStatus()
  }, [refreshGitStatus, gitRevision, localGitBump])

  const refreshFiles = useCallback(async () => {
    if (!projectPath) {
      setFiles([])
      setChildrenByDir({})
      setExpandedDirs(new Set())
      return
    }
    const listed = await invokeListCodingDirectory(projectPath, '', { includeIgnored: true })
    if (listed.ok) {
      setFiles(filterCodingTreeEntries(listed.entries))
      setChildrenByDir({})
      setExpandedDirs(new Set())
    } else pushTerminal('stderr', listed.error)
  }, [projectPath, pushTerminal])

  /** Re-list root and any expanded folders; keeps expand state, drops cache for collapsed dirs. */
  const refreshFileTreeInPlace = useCallback(async () => {
    if (!projectPath) return
    const root = await invokeListCodingDirectory(projectPath, '', { includeIgnored: true })
    if (!root.ok) {
      pushTerminal('stderr', root.error)
      return
    }
    setFiles(filterCodingTreeEntries(root.entries))

    const expanded = [...expandedDirsRef.current]
    if (expanded.length === 0) {
      setChildrenByDir({})
      return
    }
    const pairs = await Promise.all(
      expanded.map(async (dirPath) => {
        const r = await invokeListCodingDirectory(projectPath, dirPath, { includeIgnored: true })
        return [dirPath, r.ok ? filterCodingTreeEntries(r.entries) : null] as const
      }),
    )
    setChildrenByDir(() => {
      const next: Record<string, CodingFileNode[]> = {}
      for (const [dirPath, list] of pairs) {
        if (list) next[dirPath] = list
      }
      return next
    })
  }, [projectPath, pushTerminal])

  const toggleDirectory = useCallback(
    async (dirPath: string) => {
      if (!projectPath) return
      if (loadingDirs.has(dirPath)) return

      if (expandedDirsRef.current.has(dirPath)) {
        setExpandedDirs((prev) => {
          const next = new Set(prev)
          next.delete(dirPath)
          return next
        })
        return
      }

      if (!childrenByDir[dirPath]) {
        setLoadingDirs((p) => new Set(p).add(dirPath))
        try {
          const r = await invokeListCodingDirectory(projectPath, dirPath, { includeIgnored: true })
          if (!r.ok) {
            pushTerminal('stderr', r.error)
            return
          }
          setChildrenByDir((c) => ({ ...c, [dirPath]: filterCodingTreeEntries(r.entries) }))
        } finally {
          setLoadingDirs((p) => {
            const n = new Set(p)
            n.delete(dirPath)
            return n
          })
        }
      }

      setExpandedDirs((p) => new Set(p).add(dirPath))
    },
    [projectPath, childrenByDir, loadingDirs, pushTerminal],
  )

  useEffect(() => {
    void refreshFiles()
  }, [refreshFiles])

  useEffect(() => {
    if (fileTreeRevision === 0) return
    void refreshFileTreeInPlace()
  }, [fileTreeRevision, refreshFileTreeInPlace])

  /** Disk mutations outside Voidcast (Explorer delete/rename, other apps) → refresh tree + git. */
  useEffect(() => {
    if (!projectPath) {
      void invokeCodingWatchProject(null)
      return
    }
    void invokeCodingWatchProject(projectPath)
    const unsub = subscribeCodingFsChange((gitHistoryChanged) => {
      void refreshFileTreeInPlace()
      setLocalGitBump((n) => n + 1)
      if (gitHistoryChanged) setLocalGitHistoryBump((n) => n + 1)
    })
    return () => {
      unsub()
      void invokeCodingWatchProject(null)
    }
  }, [projectPath, refreshFileTreeInPlace])

  useEffect(() => {
    seenAgentShellIdsRef.current.clear()
    setTerm(emptyTerminalBuffers())
    setShellRunId(null)
  }, [agentShellEpoch])

  useEffect(() => {
    const feed = agentShellFeed
    const stillInFeed = new Set(feed.map((l) => l.id))
    for (const id of [...seenAgentShellIdsRef.current]) {
      if (!stillInFeed.has(id)) seenAgentShellIdsRef.current.delete(id)
    }
    if (feed.length === 0) return
    const batch: TerminalLine[] = []
    for (const line of feed) {
      if (seenAgentShellIdsRef.current.has(line.id)) continue
      seenAgentShellIdsRef.current.add(line.id)
      batch.push(line)
    }
    if (batch.length === 0) return
    setTerm((prev) => routeFeedLines(prev, batch))
    // Only while RUN is still awaiting: a late render must not re-arm a finished run.
    const manualRunId = batch.find((l) => l.source === 'manual' && l.runId)?.runId
    if (shellRunPendingRef.current && manualRunId) setShellRunId(manualRunId)
  }, [agentShellFeed])

  const onPickFolder = useCallback(async () => {
    const r = await invokePickCodingDirectory()
    if (r.ok) {
      onUpdateProjectPath(r.path)
      pushTerminal('system', `Project set: ${r.path}`)
    }
  }, [onUpdateProjectPath, pushTerminal])

  const loadFilePreview = useCallback(
    async (path: string) => {
      if (!projectPath) return

      if (isCodingPreviewImage(path)) {
        setPreviewMode('image')
        setPreviewDiffStaged(false)
        setPreviewContent('')
        setPreviewImageSrc(null)
        const loaded = await loadCodingPreviewImage(projectPath, path)
        if (loaded.ok) {
          setPreviewImageSrc(loaded.dataUrl)
        } else {
          setPreviewMode('file')
          setPreviewContent(loaded.error)
        }
        return
      }

      const status = gitStatusByPathRef.current.get(normalizeGitPath(path))
      if (status && !status.untracked) {
        const preferStaged = status.staged && !status.unstaged
        setPreviewMode('diff')
        setPreviewDiffStaged(preferStaged)
        setPreviewImageSrc(null)
        const out = await invokeCodingGit(projectPath, {
          mode: 'diff',
          path,
          staged: preferStaged,
        })
        setPreviewContent(out.ok ? out.text : out.text || 'Diff failed.')
        return
      }

      setPreviewMode('file')
      setPreviewDiffStaged(false)
      setPreviewImageSrc(null)
      const out = await invokeReadCodingFile(projectPath, path)
      setPreviewContent(out.text)
    },
    [projectPath],
  )

  const onOpenFile = useCallback(
    async (path: string) => {
      if (!projectPath) return
      if (!(await confirmDiscardEdit())) return
      resetEditState()
      // Manual pick → pin the preview: agent reveals must not take it over.
      userPinnedPreviewRef.current = true
      setSelectedPath(path)
      await loadFilePreview(path)
    },
    [projectPath, loadFilePreview, confirmDiscardEdit, resetEditState],
  )

  /** Expand ancestor folders (load children as needed) then open the file preview. */
  useEffect(() => {
    if (!revealRequest || !projectPath) return
    const path = revealRequest.path
    const nonce = revealRequest.nonce
    let cancelled = false

    // Do not force-enable the preview/tree toggles: respect the user's collapsed
    // sections and avoid a layout reflow (which would scroll the app back to top).
    void (async () => {
      const parents = codingRevealParentDirs(path)
      for (const dirPath of parents) {
        if (cancelled) return
        if (expandedDirsRef.current.has(dirPath)) continue
        const r = await invokeListCodingDirectory(projectPath, dirPath, { includeIgnored: true })
        if (cancelled) return
        if (r.ok) {
          setChildrenByDir((c) => ({ ...c, [dirPath]: filterCodingTreeEntries(r.entries) }))
        }
        setExpandedDirs((p) => new Set(p).add(dirPath))
      }
      if (cancelled) return
      if (revealRequestRef.current?.nonce !== nonce) return
      // The user hand-picked a file to watch: only the tree/git above follow the
      // agent — never switch the preview away from the file being watched. If the
      // agent touched that very file, refresh it in place instead.
      if (userPinnedPreviewRef.current) {
        if (sameCodingPath(selectedPathRef.current, path)) await loadFilePreview(path)
        return
      }
      if (!(await confirmDiscardEdit({ background: true }))) return
      // The confirm dialog awaited above is async: the effect may have been torn
      // down or a newer reveal may have superseded this one while it was open —
      // re-check before mutating preview state.
      if (cancelled) return
      if (revealRequestRef.current?.nonce !== nonce) return
      resetEditState()
      setSelectedPath(path)
      await loadFilePreview(path)
    })()

    return () => {
      cancelled = true
    }
    // nonce is the intentional trigger; callbacks/settings read from latest render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revealRequest.nonce
  }, [revealRequest?.nonce, projectPath])

  const onStartEdit = useCallback(async () => {
    if (!projectPath || !selectedPath || editing || editBusy) return
    if (isCodingPreviewImage(selectedPath)) return

    const out = await invokeReadCodingFile(projectPath, selectedPath, { allowLargeRead: true })
    if (!out.ok) {
      pushTerminal('stderr', out.text || `Cannot edit: ${selectedPath}`)
      return
    }

    setPreviewMode('file')
    setPreviewDiffStaged(false)
    setPreviewImageSrc(null)
    setPreviewContent(out.text)
    setEditDraft(out.text)
    setEditBaseline(out.text)
    setEditSessionKey((k) => k + 1)
    void refocusAppWindow()
    setEditing(true)
  }, [projectPath, selectedPath, editing, editBusy, pushTerminal])

  const onCancelEdit = useCallback(async () => {
    if (!(await confirmDiscardEdit())) return
    const path = selectedPath
    resetEditState()
    if (path) await loadFilePreview(path)
  }, [confirmDiscardEdit, resetEditState, selectedPath, loadFilePreview])

  const onSaveEdit = useCallback(async () => {
    if (!projectPath || !selectedPath || !editing || editBusy) return
    setEditBusy(true)
    try {
      const out = await invokeWriteCodingFile(projectPath, selectedPath, editDraft)
      if (!out.ok) {
        pushTerminal('stderr', out.text || `Save failed: ${selectedPath}`)
        return
      }
      pushTerminal('system', out.text || `Saved ${selectedPath}`)
      setPreviewContent(editDraft)
      setEditBaseline(editDraft)
      setPreviewMode('file')
      resetEditState()
      setLocalGitBump((n) => n + 1)
      void refreshFileTreeInPlace()
    } finally {
      setEditBusy(false)
    }
  }, [
    projectPath,
    selectedPath,
    editing,
    editBusy,
    editDraft,
    pushTerminal,
    resetEditState,
    refreshFileTreeInPlace,
  ])

  const onStageFile = useCallback(
    async (path: string) => {
      if (!projectPath) return
      const out = await invokeCodingGit(projectPath, { mode: 'stage', path })
      if (!out.ok) {
        pushTerminal('stderr', out.text || `Stage failed: ${path}`)
        return
      }
      pushTerminal('system', `staged ${path}`)
      setLocalGitBump((n) => n + 1)
    },
    [projectPath, pushTerminal],
  )

  const onUnstageFile = useCallback(
    async (path: string) => {
      if (!projectPath) return
      const out = await invokeCodingGit(projectPath, { mode: 'unstage', path })
      if (!out.ok) {
        pushTerminal('stderr', out.text || `Unstage failed: ${path}`)
        return
      }
      pushTerminal('system', `unstaged ${path}`)
      setLocalGitBump((n) => n + 1)
    },
    [projectPath, pushTerminal],
  )

  const onDiscardFile = useCallback(
    async (path: string) => {
      if (!projectPath) return
      const ok = window.confirm(
        `Discard unstaged changes in:\n${path}\n\nThis cannot be undone (git restore).`,
      )
      if (!ok) return
      void refocusAppWindow()
      const out = await invokeCodingGit(projectPath, { mode: 'discard', path })
      if (!out.ok) {
        pushTerminal('stderr', out.text || `Discard failed: ${path}`)
        return
      }
      pushTerminal('system', `discarded ${path}`)
      setLocalGitBump((n) => n + 1)
      if (selectedPath === path) {
        resetEditState()
        await loadFilePreview(path)
      }
    },
    [projectPath, pushTerminal, selectedPath, loadFilePreview, resetEditState],
  )

  const stagedCount = useMemo(() => {
    let n = 0
    for (const e of gitStatusByPath.values()) {
      if (e.staged) n += 1
    }
    return n
  }, [gitStatusByPath])

  const dirtyCount = gitStatusByPath.size

  const selectedGit = selectedPath ? gitStatusByPath.get(normalizeGitPath(selectedPath)) : undefined

  // The open preview is a diff of the file as of the last status. When a commit,
  // stage or restore elsewhere changes that file's git state, reload it so it does
  // not keep showing a diff that no longer exists.
  const selectedGitSignature = selectedGit
    ? `${selectedGit.staged}|${selectedGit.unstaged}|${selectedGit.untracked}`
    : 'clean'
  const lastPreviewSignatureRef = useRef<{ path: string | null; signature: string }>({
    path: null,
    signature: 'clean',
  })
  useEffect(() => {
    const last = lastPreviewSignatureRef.current
    lastPreviewSignatureRef.current = { path: selectedPath, signature: selectedGitSignature }
    if (!selectedPath || editing || editBusy) return
    if (last.path !== selectedPath || last.signature === selectedGitSignature) return
    void loadFilePreview(selectedPath)
  }, [selectedPath, selectedGitSignature, editing, editBusy, loadFilePreview])

  const onCommit = useCallback(
    async (all: boolean) => {
      if (!projectPath || commitBusy) return
      const msg = commitMessage.trim()
      if (!msg) {
        pushTerminal('stderr', 'Commit message is empty.')
        return
      }
      if (all) {
        if (dirtyCount === 0) {
          pushTerminal('stderr', 'Nothing to commit.')
          return
        }
      } else if (stagedCount === 0) {
        pushTerminal('stderr', 'Nothing staged — use Commit All, or stage files first.')
        return
      }
      setCommitBusy(true)
      try {
        const out = await invokeCodingGit(projectPath, {
          mode: 'commit',
          message: msg,
          all,
        })
        if (!out.ok) {
          pushTerminal('stderr', out.text || 'Commit failed.')
          return
        }
        pushTerminal('stdout', out.text)
        setCommitMessage('')
        setCommitOpen(false)
        setLocalGitBump((n) => n + 1)
        setLocalGitHistoryBump((n) => n + 1)
      } finally {
        setCommitBusy(false)
      }
    },
    [projectPath, commitBusy, commitMessage, stagedCount, dirtyCount, pushTerminal],
  )

  /**
   * Point the agent at a file or folder: add a path-reference chip to the chat
   * composer. Only the path reaches the model — never file content — and it
   * reads the file itself with `read_file` when it needs the contents.
   */
  const onPointAtPath = useCallback(
    (path: string) => {
      if (!projectPath) return
      if (!onReferencePath) {
        pushTerminal('stderr', 'Adding a path reference needs the desktop app.')
        return
      }
      onReferencePath(path)
      pushTerminal('stdout', `→ ${path} referenced in the composer (path only, no content)`)
    },
    [onReferencePath, projectPath, pushTerminal],
  )

  /**
   * Applies to files and folders: Recycle Bin by default (a folder moves with
   * everything inside), Shift-click in the tree asks for a permanent delete.
   */
  const onDeletePath = useCallback(
    async (path: string, options?: { permanent?: boolean }) => {
      if (!projectPath) return
      const permanent = options?.permanent === true
      const ok = window.confirm(
        permanent
          ? `Permanently delete (no Recycle Bin copy; a folder loses everything inside):\n${path}`
          : `Move to the Recycle Bin (a folder moves with its contents):\n${path}`,
      )
      if (!ok) return
      const res = await invokeDeleteCodingPath(projectPath, path, { permanent })
      if (!res.ok) {
        pushTerminal('stderr', res.error)
        return
      }
      pushTerminal('stdout', permanent ? `Deleted ${path}` : `Moved ${path} to the Recycle Bin`)
    },
    [projectPath, pushTerminal],
  )

  const onDiscardAll = useCallback(async () => {
    if (!projectPath || dirtyCount === 0) return
    const ok = window.confirm(
      `Discard ALL local changes in this project?\n\n` +
        `• Restores tracked files to HEAD\n` +
        `• Deletes untracked files\n\n` +
        `This cannot be undone.`,
    )
    if (!ok) return
    void refocusAppWindow()
    const out = await invokeCodingGit(projectPath, { mode: 'discardAll' })
    if (!out.ok) {
      pushTerminal('stderr', out.text || 'Discard all failed.')
      return
    }
    pushTerminal('system', out.text || 'Discarded all changes.')
    setLocalGitBump((n) => n + 1)
    userPinnedPreviewRef.current = false
    setSelectedPath(null)
    setPreviewContent('')
    setPreviewImageSrc(null)
    setPreviewMode('file')
    setPreviewDiffStaged(false)
    setCommitOpen(false)
    void refreshFileTreeInPlace()
  }, [projectPath, dirtyCount, pushTerminal, refreshFileTreeInPlace])

  const onDirtyOnlyChange = useCallback(
    (next: boolean) => {
      setDirtyOnly(next)
      if (!next || !projectPath) return
      // Expand dirs that contain changes so nested dirty files are reachable.
      const byPath = gitStatusByPathRef.current
      if (byPath.size === 0) return
      const dirs = new Set<string>()
      for (const filePath of byPath.keys()) {
        const parts = filePath.split('/')
        let acc = ''
        for (let i = 0; i < parts.length - 1; i++) {
          acc = acc ? `${acc}/${parts[i]}` : parts[i]!
          dirs.add(acc)
        }
      }
      if (dirs.size === 0) return
      void (async () => {
        const pairs = await Promise.all(
          [...dirs].map(async (dirPath) => {
            const r = await invokeListCodingDirectory(projectPath, dirPath)
            return [dirPath, r.ok ? filterCodingTreeEntries(r.entries) : null] as const
          }),
        )
        setChildrenByDir((c) => {
          const nextMap = { ...c }
          for (const [dirPath, list] of pairs) {
            if (list) nextMap[dirPath] = list
          }
          return nextMap
        })
        setExpandedDirs((p) => {
          const nextSet = new Set(p)
          for (const dirPath of dirs) nextSet.add(dirPath)
          return nextSet
        })
      })()
    },
    [projectPath],
  )

  const onRunCommand = useCallback(async () => {
    const trimmed = command.trim()
    if (!projectPath || !trimmed || commandRunning) return
    // Clear the input now: it becomes the stdin line while the command runs.
    setCommandHistory((prev) => {
      if (prev.length > 0 && prev[prev.length - 1] === trimmed) return prev
      return [...prev, trimmed].slice(-100)
    })
    setHistoryFromEnd(null)
    commandHistoryDraftRef.current = ''
    setCommand('')
    selectTerminalTab('shell')
    shellRunPendingRef.current = true
    const out = await invokeExecuteCodingCommand(projectPath, trimmed, {
      ownerId: (codingOwnerId || '').trim() || undefined,
      interactive: true,
    })
    shellRunPendingRef.current = false
    setShellRunId(null)
    // Clear agent anti-dup flag; manual RUN does not go through applyAgentToolResult.
    consumeLastExecuteCommandStreamed()
    // Live IPC stream already mirrored `$ cmd` + chunks into agentShellFeed → shellLines.
    if (!out.streamed) {
      pushTerminal('system', `$ ${trimmed}`)
      pushTerminal(out.ok ? 'stdout' : 'stderr', out.text)
    }
    void refreshFileTreeInPlace()
    setLocalGitBump((n) => n + 1)
  }, [
    projectPath,
    command,
    commandRunning,
    pushTerminal,
    refreshFileTreeInPlace,
    codingOwnerId,
    selectTerminalTab,
  ])

  const onSendStdin = useCallback(async () => {
    const runId = shellRunId
    if (!runId) return
    const text = command
    setCommand('')
    // Echo like a terminal does; it lands on the prompt's row when the prompt has no newline.
    setTerm((prev) => ({
      ...prev,
      shell: appendTerminalChunk(prev.shell, {
        stream: 'stdout',
        text: `${text}\n`,
        idPrefix: `stdin-${Date.now()}`,
        runId,
        source: 'manual',
      }),
    }))
    const res = await invokeWriteCodingStdin(runId, `${text}\n`)
    if (!res.ok) pushTerminal('stderr', res.error)
  }, [shellRunId, command, pushTerminal])

  const onStopShellRun = useCallback(() => {
    if (shellRunId) void invokeKillCodingCommand(shellRunId)
  }, [shellRunId])

  // A closed or pruned process tab falls back to AGENT.
  const activeProc = term.procs.find((p) => processTabId(p.runId) === terminalTab)
  const activeTerminalTab = terminalTab.startsWith('proc:') && !activeProc ? 'agent' : terminalTab

  const terminalTabs = useMemo<TerminalTab[]>(
    () => [
      {
        id: 'agent',
        label: 'AGENT',
        title: "The agent's foreground commands",
        unread: unreadTabs.agent,
      },
      ...term.procs.map((p) => {
        const id = processTabId(p.runId)
        return {
          id,
          label: processTabLabel(p.command),
          title: p.running
            ? `${p.command}\nBackground process, still running`
            : `${p.command}\n${p.exitText ?? 'finished'}`,
          unread: unreadTabs[id],
          status: p.running ? ('running' as const) : ('done' as const),
          onClose: p.running ? undefined : () => closeProcTab(p.runId),
        }
      }),
      {
        id: 'shell',
        label: 'SHELL',
        title: 'Commands you run from the input below, and panel messages',
        unread: unreadTabs.shell,
      },
    ],
    [term.procs, unreadTabs, closeProcTab],
  )

  const visibleFileCount = useMemo(() => {
    let n = 0
    for (const e of files) {
      if (e.type === 'file') n += 1
    }
    for (const list of Object.values(childrenByDir)) {
      for (const e of list) {
        if (e.type === 'file') n += 1
      }
    }
    return n
  }, [files, childrenByDir])

  return (
    <aside
      className="coding-panel flex h-full min-h-0 shrink-0 flex-col gap-3 overflow-hidden bg-void-dark p-3"
      style={{ width: widthPx ?? settings.coding.panelWidthPx }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="flex items-center gap-1.5" role="group" aria-label="Panel mode">
          {PANEL_MODES.map((mode) => {
            const on = mode === 'web' ? showWeb : mode === 'git' ? showGit : !showExclusiveMode
            const { label, title } = PANEL_MODE_META[mode]
            return (
              <button
                key={mode}
                type="button"
                title={title}
                aria-pressed={on}
                onClick={() => setPanelMode(mode)}
                className={`rounded border px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide transition-colors ${
                  on
                    ? 'coding-accent-border coding-accent-bg coding-accent-text'
                    : 'border-void-muted/50 text-void-dim/70 hover:border-void-dim hover:text-void-text'
                }`}
              >
                {label}
              </button>
            )
          })}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <McpStatusChip settings={settings} projectPath={projectPath} onOpen={onOpenMcpOptions} />
          {!projectPath ? (
            <button
              type="button"
              className="cyber-btn text-xs"
              onClick={() => void onPickFolder()}
              title="Select project folder for this chat"
              aria-label="Select project folder"
            >
              <FolderIcon className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>
      <div className="shrink-0 text-[11px] font-mono text-void-dim break-all">
        {projectPath ? (
          <>
            {projectPath} ({visibleFileCount} files listed)
          </>
        ) : (
          <button
            type="button"
            onClick={() => void onPickFolder()}
            className="text-left text-void-dim transition-colors hover:text-void-light"
            title="Select project folder for this chat"
          >
            No project folder — click to select (binds this chat).
          </button>
        )}
      </div>
      {projectPath && onTrustProject ? (
        <ProjectTrustBar
          projectPath={projectPath}
          trustedProjectPaths={settings.mcpTrustedProjectPaths}
          mcpEnabled={settings.mcpEnabled}
          onTrust={onTrustProject}
        />
      ) : null}
      {/* Panes only exist in CODING mode — WEB/GIT take the whole body, so the toolbar is hidden. */}
      {!showExclusiveMode ? (
        <div
          className="flex shrink-0 flex-wrap gap-1.5"
          role="toolbar"
          aria-label="Coding panel panes"
        >
          {SECTION_KEYS.map((key) => {
            const on = settings.coding[key]
            const { label, title } = SECTION_META[key]
            return (
              <button
                key={key}
                type="button"
                title={title}
                aria-pressed={on}
                aria-label={`${label}: ${on ? 'on' : 'off'}`}
                onClick={() => toggleSection(key)}
                className={`rounded border px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide transition-colors ${
                  on
                    ? 'coding-accent-border coding-accent-bg coding-accent-text'
                    : 'border-void-muted/50 text-void-dim/70 hover:border-void-dim hover:text-void-text'
                }`}
              >
                {label}
              </button>
            )
          })}
        </div>
      ) : null}
      <div
        ref={bodySplitRef}
        className={`flex min-h-0 flex-1 flex-col overflow-hidden${
          isTreeResizing || isBottomResizing ? ' select-none' : ''
        }`}
      >
        {(() => {
          // WEB and GIT are exclusive view modes: they take the whole body
          // (no splitters, no commit bar, no RUN row).
          if (showWeb) {
            return (
              <BrowserPane
                projectPath={projectPath || undefined}
                browserProfile={settings.coding.browserProfile}
              />
            )
          }
          if (showGit) {
            return (
              <GitHistory
                key={projectPath}
                projectPath={projectPath}
                refreshKey={`${gitRevision}|${localGitHistoryBump}`}
              />
            )
          }
          const showLower = showFilePreview || showTerminal
          const showCommitBar = dirtyCount > 0
          const treeSplitActive = showFileTree && showLower
          // Resize handle + fixed bottom height only when preview sits above terminal.
          const bottomSplitActive = showFilePreview && showTerminal
          // No preview: terminal (and optional commit) fill remaining space.
          const bottomFills = showTerminal && !showFilePreview

          const commitPanel = showCommitBar ? (
            <div className="shrink-0">
              {!commitOpen ? (
                <button
                  type="button"
                  onClick={() => setCommitOpen(true)}
                  className="coding-commit-bar flex w-full items-center justify-between gap-2 rounded border px-2 py-1 text-left transition-colors"
                  title="Expand commit panel"
                >
                  <span className="coding-commit-accent-text font-mono text-[10px] uppercase tracking-wide">
                    Commit
                  </span>
                  <span className="truncate font-mono text-[10px] text-void-dim">
                    {stagedCount > 0
                      ? `${stagedCount} staged · ${dirtyCount} dirty`
                      : `${dirtyCount} dirty`}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-void-dim" aria-hidden>
                    ▸
                  </span>
                </button>
              ) : (
                <div className="flex flex-col gap-1 rounded border border-void-muted/40 bg-void-black/25 p-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="coding-commit-accent-text font-mono text-[10px] uppercase tracking-wide">
                      Commit
                    </span>
                    <button
                      type="button"
                      onClick={() => setCommitOpen(false)}
                      className="rounded px-1 py-0.5 font-mono text-[10px] text-void-dim hover:bg-void-mid/40 hover:text-void-light"
                      title="Collapse commit panel"
                      aria-label="Collapse commit panel"
                    >
                      ▾
                    </button>
                  </div>
                  <input
                    type="text"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        void onCommit(stagedCount > 0 ? false : true)
                      }
                    }}
                    placeholder={
                      stagedCount > 0
                        ? `Message (${stagedCount} staged)`
                        : `Message · commit all (${dirtyCount})`
                    }
                    title="Commit message"
                    disabled={commitBusy}
                    className="cyber-input w-full px-2 py-1 text-[11px]"
                  />
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      className="cyber-btn px-2 py-0.5 text-[10px] disabled:opacity-40"
                      disabled={commitBusy || !commitMessage.trim() || stagedCount === 0}
                      title="Commit only staged files"
                      onClick={() => void onCommit(false)}
                    >
                      Commit
                    </button>
                    <button
                      type="button"
                      className="cyber-btn px-2 py-0.5 text-[10px] disabled:opacity-40"
                      disabled={commitBusy || !commitMessage.trim() || dirtyCount === 0}
                      title="Stage all changes and commit (like VS Code Commit All)"
                      onClick={() => void onCommit(true)}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      className="coding-btn coding-btn--discard coding-btn--wide"
                      disabled={commitBusy || dirtyCount === 0}
                      title="Discard all local changes (restore + clean)"
                      onClick={() => void onDiscardAll()}
                    >
                      Discard
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : null

          return (
            <>
              {showFileTree && (
                <>
                  <div
                    className={`min-h-0 overflow-hidden ${treeSplitActive ? 'shrink-0' : 'flex-1'}`}
                    style={treeSplitActive ? { height: fileTreeHeight } : undefined}
                  >
                    <FileTree
                      rootEntries={files}
                      noProject={!projectPath}
                      expandedDirs={expandedDirs}
                      loadingDirs={loadingDirs}
                      childrenByDir={childrenByDir}
                      selectedPath={selectedPath}
                      gitStatusByPath={gitStatusByPath}
                      gitBranchLabel={gitBranchLabel}
                      dirtyOnly={dirtyOnly}
                      onDirtyOnlyChange={onDirtyOnlyChange}
                      onToggleDirectory={toggleDirectory}
                      onSelectFile={(path) => void onOpenFile(path)}
                      onPointAtPath={onPointAtPath}
                      onDeletePath={(path, options) => void onDeletePath(path, options)}
                      onOpenExternal={(path) => {
                        if (!projectPath) return
                        const abs = `${projectPath.replace(/\\/g, '/')}/${path}`
                        void window.voidcast?.openPath(abs).then((r) => {
                          if (r && !r.ok) pushTerminal('stderr', r.text)
                        })
                      }}
                    />
                  </div>
                  {treeSplitActive && (
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      aria-label="Resize file tree"
                      aria-valuenow={fileTreeHeight}
                      aria-valuemin={CODING_FILE_TREE_HEIGHT_MIN}
                      aria-valuemax={CODING_FILE_TREE_HEIGHT_MAX}
                      tabIndex={0}
                      onPointerDown={onTreeResizePointerDown}
                      onKeyDown={(e) => {
                        const step = e.shiftKey ? 32 : 16
                        if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          persistFileTreeHeight(fileTreeHeight - step)
                        } else if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          persistFileTreeHeight(fileTreeHeight + step)
                        } else if (e.key === 'Home') {
                          e.preventDefault()
                          persistFileTreeHeight(CODING_FILE_TREE_HEIGHT_MIN)
                        } else if (e.key === 'End') {
                          e.preventDefault()
                          persistFileTreeHeight(CODING_FILE_TREE_HEIGHT_MAX)
                        }
                      }}
                      className="panel-splitter panel-splitter--horizontal"
                    ></div>
                  )}
                </>
              )}
              {(showLower || showCommitBar) && (
                <div
                  className={`flex min-h-0 flex-col gap-3 overflow-hidden ${
                    showLower || !showFileTree ? 'flex-1' : 'shrink-0'
                  }`}
                >
                  {showFilePreview && (
                    // Bound height so FilePreview scrolls inside (same flex trap as terminal).
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                      <FilePreview
                        filePath={selectedPath}
                        content={previewContent}
                        mode={previewMode}
                        imageSrc={previewImageSrc}
                        diffStaged={previewDiffStaged}
                        editing={editing}
                        editDraft={editDraft}
                        editBusy={editBusy}
                        editSessionKey={editSessionKey}
                        canEdit={Boolean(
                          projectPath &&
                          selectedPath &&
                          !isCodingPreviewImage(selectedPath) &&
                          !editing,
                        )}
                        onStartEdit={() => void onStartEdit()}
                        onEditDraftChange={setEditDraft}
                        onSaveEdit={() => void onSaveEdit()}
                        onCancelEdit={() => void onCancelEdit()}
                        canStage={Boolean(
                          selectedGit && (selectedGit.unstaged || selectedGit.untracked),
                        )}
                        canUnstage={Boolean(selectedGit?.staged)}
                        canDiscard={Boolean(
                          selectedGit && selectedGit.unstaged && !selectedGit.untracked,
                        )}
                        onStage={selectedPath ? () => void onStageFile(selectedPath) : undefined}
                        onUnstage={
                          selectedPath ? () => void onUnstageFile(selectedPath) : undefined
                        }
                        onDiscard={
                          selectedPath ? () => void onDiscardFile(selectedPath) : undefined
                        }
                      />
                    </div>
                  )}
                  {bottomSplitActive && (
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      aria-label="Resize preview / terminal"
                      aria-valuenow={terminalHeight}
                      aria-valuemin={CODING_TERMINAL_HEIGHT_MIN}
                      aria-valuemax={CODING_TERMINAL_HEIGHT_MAX}
                      tabIndex={0}
                      onPointerDown={onBottomResizePointerDown}
                      onKeyDown={(e) => {
                        const step = e.shiftKey ? 32 : 16
                        if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          persistBottomHeight(terminalHeight + step)
                        } else if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          persistBottomHeight(terminalHeight - step)
                        } else if (e.key === 'Home') {
                          e.preventDefault()
                          persistBottomHeight(CODING_TERMINAL_HEIGHT_MIN)
                        } else if (e.key === 'End') {
                          e.preventDefault()
                          persistBottomHeight(CODING_TERMINAL_HEIGHT_MAX)
                        }
                      }}
                      className="panel-splitter panel-splitter--horizontal"
                    ></div>
                  )}
                  {/* Commit alone (terminal off): natural height — no dead 200px zone. */}
                  {showCommitBar && !showTerminal ? commitPanel : null}
                  {showTerminal && (
                    <div
                      className={`flex min-h-0 flex-col gap-3 overflow-hidden ${
                        bottomFills ? 'flex-1' : 'shrink-0'
                      }`}
                      style={bottomFills ? undefined : { height: terminalHeight }}
                    >
                      {showCommitBar ? commitPanel : null}
                      {/* Bound height so TerminalView can scroll inside (not grow past pane). */}
                      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                        <TerminalView
                          lines={linesForTab(term, activeTerminalTab)}
                          tabs={terminalTabs}
                          activeTab={activeTerminalTab}
                          onTabChange={selectTerminalTab}
                          onClear={() =>
                            setTerm((prev) => clearTerminalTab(prev, activeTerminalTab))
                          }
                          running={
                            activeProc
                              ? activeProc.running
                              : activeTerminalTab === 'shell'
                                ? shellRunId != null
                                : commandRunning && shellRunId == null
                          }
                          onStop={
                            activeProc
                              ? () => void invokeKillCodingCommand(activeProc.runId)
                              : activeTerminalTab === 'shell'
                                ? onStopShellRun
                                : onStopCommand
                          }
                          emptyText={
                            activeTerminalTab === 'shell'
                              ? 'Run a command from the input below.'
                              : activeProc
                                ? 'No output yet.'
                                : 'No agent commands yet.'
                          }
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )
        })()}
      </div>
      {!showExclusiveMode && (
        <div className="flex shrink-0 gap-2">
          <input
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                void (shellRunId ? onSendStdin() : onRunCommand())
                return
              }
              if (e.key === 'c' && e.ctrlKey && shellRunId) {
                const el = e.currentTarget
                // With a selection Ctrl+C still copies.
                if (el.selectionStart !== el.selectionEnd) return
                e.preventDefault()
                onStopShellRun()
                return
              }
              if (e.key === 'ArrowUp') {
                if (commandHistory.length === 0) return
                e.preventDefault()
                if (historyFromEnd === null) {
                  commandHistoryDraftRef.current = command
                  setHistoryFromEnd(0)
                  setCommand(commandHistory[commandHistory.length - 1])
                  return
                }
                const next = historyFromEnd + 1
                if (next >= commandHistory.length) return
                setHistoryFromEnd(next)
                setCommand(commandHistory[commandHistory.length - 1 - next])
                return
              }
              if (e.key === 'ArrowDown') {
                if (historyFromEnd === null) return
                e.preventDefault()
                if (historyFromEnd === 0) {
                  setCommand(commandHistoryDraftRef.current)
                  setHistoryFromEnd(null)
                  return
                }
                const next = historyFromEnd - 1
                setHistoryFromEnd(next)
                setCommand(commandHistory[commandHistory.length - 1 - next])
              }
            }}
            placeholder={shellRunId ? 'input for the running command' : 'npm test'}
            title={
              shellRunId
                ? 'Enter: send to the running command · Ctrl+C: stop'
                : 'Enter: run · ↑ / ↓: command history'
            }
            className="cyber-input flex-1 text-xs"
          />
          <button
            type="button"
            className="cyber-btn text-xs disabled:opacity-60"
            disabled={shellRunId ? false : commandRunning || !command.trim()}
            onClick={() => void (shellRunId ? onSendStdin() : onRunCommand())}
            title={shellRunId ? 'Send this line to the running command' : 'Run the command'}
          >
            {shellRunId ? 'SEND' : 'RUN'}
          </button>
        </div>
      )}
    </aside>
  )
}
