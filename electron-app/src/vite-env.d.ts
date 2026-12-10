/// <reference types="vite/client" />

import type { ProgressInfo } from 'electron-updater'
import type { CodingSearchProcessedResult } from '@/lib/codingSearch'

// ---------------------------------------------------------------------------
// Voidcast preload bridge — mirrors electron/preload/index.ts exactly
// ---------------------------------------------------------------------------

interface VoidcastBridge {
  webSearch: (query: string) => Promise<{ ok: boolean; text: string }>

  scrapeUrl: (payload: {
    url: string
    max_chars?: number
  }) => Promise<{ ok: boolean; text: string }>

  saveImageFromUrl: (payload: {
    imageUrl: string
    outputDir: string
    filename?: string
  }) => Promise<{ ok: true; path: string } | { ok: false; error?: string }>

  saveAudioFromUrl: (payload: {
    audioUrl: string
    outputDir: string
    filename?: string
  }) => Promise<{ ok: true; text: string } | { ok: false; text?: string; error?: string }>

  saveAudioBytes: (payload: {
    bytes: ArrayBuffer
    mime?: string
    filename?: string
    outputDir?: string
    projectPath?: string
    relativePath?: string
  }) => Promise<
    | { ok: true; text: string; path: string; relativePath?: string }
    | { ok: false; text?: string; error?: string }
  >

  readAudioFile: (payload: { path: string; maxBytes?: number }) => Promise<
    | {
        ok: true
        file: { base64: string; mime: string; name: string; path: string }
      }
    | { ok: false; error?: string }
  >

  runwareProxy: (payload: {
    api_base_url: string
    api_key: string
    tasks: unknown[]
  }) => Promise<{ ok: true; data: unknown } | { ok: false; detail: string }>

  llmChatProxy: (payload: {
    api_base_url: string
    api_key: string
    body: unknown
  }) => Promise<
    { ok: true; data: unknown; status: number } | { ok: false; detail: string; status?: number }
  >

  getAppVersion: () => Promise<string>

  listAgentSkills: (payload?: { projectPath?: string }) => Promise<
    | {
        ok: true
        skills: {
          id: string
          name: string
          description: string
          dirPath: string
          source: 'project' | 'agents' | 'claude' | 'cursor'
        }[]
      }
    | {
        ok: false
        error?: string
        skills: {
          id: string
          name: string
          description: string
          dirPath: string
          source: 'project' | 'agents' | 'claude' | 'cursor'
        }[]
      }
  >

  readAgentSkill: (payload: {
    name: string
    projectPath?: string
  }) => Promise<
    { ok: true; name: string; content: string; dirPath: string } | { ok: false; error?: string }
  >

  readProjectAgentInstructions: (payload: {
    projectPath: string
  }) => Promise<
    | { ok: true; files: { fileName: string; content: string }[] }
    | { ok: false; error?: string; files: { fileName: string; content: string }[] }
  >

  openPath: (filePath: string) => Promise<{ ok: boolean; text: string }>

  mcpListTools: (payload?: {
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) => Promise<
    | {
        ok: true
        tools: {
          serverId: string
          name: string
          qualifiedName: string
          description: string
          parameters: Record<string, unknown>
        }[]
      }
    | {
        ok: false
        tools: {
          serverId: string
          name: string
          qualifiedName: string
          description: string
          parameters: Record<string, unknown>
        }[]
        error?: string
      }
  >

  mcpExecuteTool: (payload: {
    serverId?: string
    toolName?: string
    qualifiedName?: string
    args?: Record<string, unknown>
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
    /** Chat runtime key — cancel only cancels this owner's MCP calls. */
    ownerId?: string
    /** Where images in the result are saved; empty uses the app's generated-images folder. */
    imageOutputDir?: string
  }) => Promise<
    { ok: true; result: string; qualifiedName?: string } | { ok: false; result: string }
  >

  mcpReadResult: (payload: {
    path: string
    startLine?: number
    endLine?: number
    offset?: number
    maxChars?: number
    itemOffset?: number
    itemLimit?: number
    query?: string
  }) => Promise<{ ok: boolean; result: string }>

  mcpReload: (payload?: {
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) => Promise<
    | {
        ok: true
        status: {
          id: string
          state: 'running' | 'error' | 'stopped' | 'disabled'
          toolCount: number
          error?: string
          oauthEnabled?: boolean
          authState?: 'none' | 'authenticated' | 'needs_sign_in'
        }[]
      }
    | {
        ok: false
        status: {
          id: string
          state: 'running' | 'error' | 'stopped' | 'disabled'
          toolCount: number
          error?: string
          oauthEnabled?: boolean
          authState?: 'none' | 'authenticated' | 'needs_sign_in'
        }[]
        error?: string
      }
  >

  mcpStatus: (payload?: {
    projectPath?: string
    ensure?: boolean
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) => Promise<
    | {
        ok: true
        status: {
          id: string
          state: 'running' | 'error' | 'stopped' | 'disabled'
          toolCount: number
          error?: string
          oauthEnabled?: boolean
          authState?: 'none' | 'authenticated' | 'needs_sign_in'
        }[]
        configPath: string
        pendingProjectTrust?: boolean
      }
    | {
        ok: false
        status: {
          id: string
          state: 'running' | 'error' | 'stopped' | 'disabled'
          toolCount: number
          error?: string
          oauthEnabled?: boolean
          authState?: 'none' | 'authenticated' | 'needs_sign_in'
        }[]
        configPath: string
        pendingProjectTrust?: boolean
        error?: string
      }
  >

  mcpOpenConfig: () => Promise<
    { ok: true; path: string } | { ok: false; path?: string; error?: string }
  >

  mcpStopAll: () => Promise<{ ok: true }>

  mcpCancelActiveCalls: (payload?: { ownerId?: string }) => Promise<{ ok: true }>

  mcpProjectConfigPreview: (payload?: { projectPath?: string }) => Promise<
    | {
        ok: true
        servers: { id: string; transport: 'stdio' | 'url'; summary: string }[]
        normalizedProjectPath?: string
      }
    | {
        ok: false
        error?: string
        servers: { id: string; transport: 'stdio' | 'url'; summary: string }[]
      }
  >

  mcpOAuthSignIn: (payload: {
    serverId: string
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) => Promise<
    | {
        ok: true
        status: {
          id: string
          state: 'running' | 'error' | 'stopped' | 'disabled'
          toolCount: number
          error?: string
          oauthEnabled?: boolean
          authState?: 'none' | 'authenticated' | 'needs_sign_in'
        }[]
      }
    | {
        ok: false
        status: {
          id: string
          state: 'running' | 'error' | 'stopped' | 'disabled'
          toolCount: number
          error?: string
          oauthEnabled?: boolean
          authState?: 'none' | 'authenticated' | 'needs_sign_in'
        }[]
        error?: string
      }
  >

  mcpOAuthSignOut: (payload: {
    serverId: string
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) => Promise<
    | {
        ok: true
        status: {
          id: string
          state: 'running' | 'error' | 'stopped' | 'disabled'
          toolCount: number
          error?: string
          oauthEnabled?: boolean
          authState?: 'none' | 'authenticated' | 'needs_sign_in'
        }[]
      }
    | {
        ok: false
        status: {
          id: string
          state: 'running' | 'error' | 'stopped' | 'disabled'
          toolCount: number
          error?: string
          oauthEnabled?: boolean
          authState?: 'none' | 'authenticated' | 'needs_sign_in'
        }[]
        error?: string
      }
  >

  pickDirectory: () => Promise<{ ok: true; path: string } | { ok: false }>

  pickCodingDirectory: () => Promise<{ ok: true; path: string } | { ok: false }>

  codingListDirectory: (payload: {
    projectPath: string
    path?: string
    includeIgnored?: boolean
  }) => Promise<
    | {
        ok: true
        entries: {
          name: string
          path: string
          type: 'file' | 'directory'
          size?: number
        }[]
      }
    | { ok: false; error?: string }
  >

  /** Start/stop recursive fs.watch on the coding project (null/empty stops). */
  codingWatchProject: (payload: {
    projectPath: string | null
  }) => Promise<{ ok: true } | { ok: false; error?: string }>

  /** Fired when an MCP server connects, fails or is closed. */
  onMcpStatusChanged?: (callback: () => void) => () => void
  /** Fired (debounced) when files change under the watched coding project. */
  onCodingFsChange: (callback: (gitHistoryChanged: boolean) => void) => () => void

  /** Live stdout/stderr chunks while a foreground coding command runs. */
  onCodingCommandOutput: (
    callback: (event: {
      runId: string
      source?: 'agent' | 'manual'
      background?: boolean
      stream?: 'stdout' | 'stderr' | 'system'
      text?: string
      done?: boolean
      code?: number
      timedOut?: boolean
      killed?: boolean
    }) => void,
  ) => () => void

  onCodingProcessUpdate: (
    callback: (
      event:
        | {
            action: 'upsert'
            process: {
              runId: string
              pid: number
              command: string
              kind: 'foreground' | 'background'
              startedAt: number
              lastLines: string[]
            }
          }
        | { action: 'remove'; runId: string },
    ) => void,
  ) => () => void

  codingReadFile: (payload: {
    projectPath: string
    path: string
    startLine?: number
    endLine?: number
    maxChars?: number
    allowLargeRead?: boolean
  }) => Promise<
    { ok: true; content: string; lineEndings: 'crlf' | 'lf' } | { ok: false; error?: string }
  >

  /** Delete a project file: OS trash by default, permanent when `permanent` is true. */
  codingDeletePath: (payload: {
    projectPath: string
    path: string
    permanent?: boolean
  }) => Promise<{ ok: true } | { ok: false; error?: string }>

  /** True when the app was started with VOIDCAST_AGENT_DEBUG=1. */
  agentDebugEnabled?: () => boolean
  /** Append JSONL lines to ~/.voidcast/agent-debug/<file> (only with VOIDCAST_AGENT_DEBUG=1). */
  agentDebugAppend?: (payload: {
    file: string
    lines: string[]
  }) => Promise<{ ok: true; path: string } | { ok: false; error?: string }>

  codingWriteFile: (payload: {
    projectPath: string
    path: string
    content: string
  }) => Promise<{ ok: true; path: string } | { ok: false; error?: string }>

  codingSearchFiles: (payload: {
    projectPath: string
    query: string
    pathPrefix?: string
    recentFiles?: string[]
    regex?: boolean
    glob?: string
    filesOnly?: boolean
  }) => Promise<
    | {
        ok: true
        result: CodingSearchProcessedResult
      }
    | { ok: false; error?: string }
  >

  codingGlobFiles: (payload: {
    projectPath: string
    pathPrefix?: string
    extensions?: string[]
    maxResults?: number
  }) => Promise<{ ok: true; paths: string[] } | { ok: false; error?: string }>

  codingFindSymbols: (payload: {
    projectPath: string
    path: string
    query?: string
    maxSymbols?: number
  }) => Promise<
    | {
        ok: true
        relPath: string
        symbols: {
          line: number
          kind: string
          name: string
          signature?: string
        }[]
        fileLineCount: number
      }
    | { ok: false; error?: string }
  >

  codingGit: (payload: {
    projectPath: string
    mode:
      | 'status'
      | 'diff'
      | 'log'
      | 'history'
      | 'commitFiles'
      | 'commitDiff'
      | 'show'
      | 'stage'
      | 'unstage'
      | 'commit'
      | 'discard'
      | 'discardAll'
      | 'stashList'
      | 'stashPush'
      | 'stashPop'
    path?: string
    staged?: boolean
    toHead?: boolean
    commitAll?: boolean
    commitMessage?: string
    logMaxCount?: number
    logSkip?: number
    logPath?: string
    showRef?: string
    showPath?: string
    previousPath?: string
    stashMessage?: string
    stashRef?: string
    stashIncludeUntracked?: boolean
  }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

  codingCheckTypes: (payload: {
    projectPath: string
    pathPrefix?: string
    paths?: string[]
  }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

  codingExecuteCommand: (payload: {
    projectPath: string
    command: string
    timeoutSec?: number
    runInBackground?: boolean
    ownerId?: string
    interactive?: boolean
  }) => Promise<
    | {
        ok: true
        stdout: string
        stderr: string
        code: number
        timedOut?: boolean
        killed?: boolean
        running?: boolean
        pid?: number
        runId: string
        streamed: boolean
      }
    | { ok: false; error?: string; runId?: string; streamed?: boolean }
  >

  codingKillCommand: (payload: {
    runId: string
  }) => Promise<{ ok: true } | { ok: false; error?: string }>

  /** Writes to the stdin of a command started from the RUN row. */
  codingWriteStdin: (payload: {
    runId: string
    text: string
  }) => Promise<{ ok: true } | { ok: false; error?: string }>

  codingListActiveProcesses: () => Promise<{
    processes: {
      runId: string
      pid: number
      command: string
      kind: 'foreground' | 'background'
      startedAt: number
      lastLines: string[]
      ownerId?: string
      projectPath?: string
    }[]
  }>

  codingReadProcessOutput: (payload: { runId: string; offset?: number }) => Promise<
    | {
        ok: true
        text: string
        nextOffset: number
        truncatedFromStart: boolean
        startOffset: number
        command: string
        kind: 'foreground' | 'background'
      }
    | { ok: false; error?: string }
  >

  codingKillAllActiveProcesses: () => Promise<{ ok: true; count: number }>

  pickChatAttachments: () => Promise<
    | {
        ok: true
        images: { base64: string; mime: string; name: string; path: string }[]
        files: {
          name: string
          path: string
          mime: string
          size: number
          ext: string
          content?: string
          truncated?: boolean
        }[]
      }
    | { ok: false; error?: string }
  >

  /** Original on-disk path of a File; '' when it is not backed by a file on disk. */
  getPathForFile: (file: File) => string

  materializeChatImage: (payload: {
    base64: string
    mime?: string
    name?: string
  }) => Promise<{ ok: true; path: string } | { ok: false; error?: string }>

  materializeChatAttachment: (payload: {
    bytes: ArrayBuffer
    name?: string
    mime?: string
  }) => Promise<{ ok: true; path: string } | { ok: false; error?: string }>

  parseChatAttachmentBuffer: (payload: {
    name: string
    ext: string
    bytes: ArrayBuffer
  }) => Promise<{ ok: true; content?: string; truncated?: boolean } | { ok: false; error?: string }>

  readImageFile: (payload: {
    path: string
  }) => Promise<
    | { ok: true; file: { base64: string; mime: string; name: string; path: string } }
    | { ok: false; error?: string }
  >

  codingShellKind?: () => 'bash' | 'cmd' | 'sh'
  getToolsAuth: () => { token: string; port: number } | null

  showWindow: () => Promise<void>
  /** OS-encrypted API keys. `getAll` is null when the OS has no real key store. */
  secrets?: {
    getAll: () => Record<string, string> | null
    setAll: (secrets: Record<string, string>) => boolean
  }

  /** OS toast for a finished reply; resolves true when the toast was shown. */
  notifyAgentDone: (payload: { title?: string; body?: string }) => Promise<boolean>

  hideWindow: () => Promise<void>

  windowMinimize: () => Promise<void>

  windowToggleMaximize: () => Promise<boolean>

  windowClose: () => Promise<void>

  windowIsMaximized: () => Promise<boolean>

  /** Authoritative focused/minimized/visible state from the main process. */
  windowFocusState: () => Promise<{ focused: boolean; minimized: boolean; visible: boolean }>

  onWindowMaximizedChange: (callback: (maximized: boolean) => void) => () => void

  quitApp: () => Promise<void>

  checkForUpdates: () => Promise<unknown>

  setAutoUpdateEnabled: (enabled: boolean) => Promise<{ ok: true; autoUpdateEnabled: boolean }>

  setControlApiEnabled: (enabled: boolean) => Promise<{ enabled: boolean; port: number | null }>

  onControlRequest: (
    handler: (method: string, params: Record<string, unknown>) => Promise<unknown> | unknown,
  ) => () => void

  startUpdateDownload: () => Promise<void>

  quitAndInstallUpdate: () => Promise<void>

  onUpdateCanAvailable: (
    callback: (payload: { update?: boolean; version?: string; newVersion?: string }) => void,
  ) => () => void

  onUpdateError: (callback: (payload: { message?: string; error?: unknown }) => void) => () => void

  onUpdateDownloadProgress: (callback: (payload: ProgressInfo) => void) => () => void

  onUpdateDownloaded: (callback: () => void) => () => void

  onClipboardTts: (callback: (text: string) => void) => () => void
  /** Ctrl+Alt+Shift+B: clipboard text for a BRIEF read (full read when no sub-agent model). */
  onClipboardBrief: (callback: (text: string) => void) => () => void

  onNewChat: (callback: () => void) => () => void

  browser: {
    setBounds: (payload: {
      x: number
      y: number
      width: number
      height: number
    }) => Promise<{ ok: boolean; error?: string }>

    setVisible: (payload: { visible: boolean }) => Promise<{ ok: boolean; error?: string }>

    /** JPEG data URL of the painted page (null when nothing is painted). */
    captureFrame: () => Promise<
      { ok: true; dataUrl: string | null } | { ok: false; error?: string }
    >

    navigate: (payload: {
      url: string
      projectPath?: string
      profile?: string
      /** false replies as soon as the navigation starts instead of waiting for the load. */
      wait?: boolean
    }) => Promise<{ ok: true; url: string; waited?: boolean } | { ok: false; error?: string }>

    back: (payload?: {
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; url: string } | { ok: false; error?: string }>

    forward: (payload?: {
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; url: string } | { ok: false; error?: string }>

    reload: (payload?: {
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; url: string } | { ok: false; error?: string }>

    /** Every agent call carries the project path so the profile follows the project. */
    snapshot: (payload?: {
      maxNodes?: number
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    click: (payload: {
      uid: string
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    fill: (payload: {
      uid: string
      text: string
      submit?: boolean
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    pressKey: (payload: {
      key: string
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    screenshot: (payload?: {
      projectPath?: string
      profile?: string
      uid?: string
      fullPage?: boolean
      path?: string
    }) => Promise<
      | {
          ok: true
          path: string
          relativePath?: string
          bytes: number
          width: number
          height: number
          label: string
        }
      | { ok: false; error?: string }
    >

    emulate: (payload: {
      width?: number
      height?: number
      deviceScaleFactor?: number
      mobile?: boolean
      darkMode?: boolean
      reset?: boolean
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    /** Tell main which profile this panel wants before any page is created. */
    configure: (payload: {
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; profile: string; changed: boolean } | { ok: false; error?: string }>

    /** Wipe cookies/storage/cache for the active browser profile. */
    clearData: (payload?: {
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    /** Answer a held HTTP auth request (the WEB panel's sign-in bar — never the agent). */
    authAnswer: (payload: {
      id: string
      username?: string
      password?: string
      remember?: boolean
      cancel?: boolean
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    consoleLogs: (payload?: {
      limit?: number
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    networkRequests: (payload?: {
      limit?: number
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>
    waitFor: (payload: {
      selector?: string
      text?: string
      urlPattern?: string
      networkIdle?: boolean
      timeoutMs?: number
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>
    handleDialog: (payload: {
      accept?: boolean
      promptText?: string
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; text: string } | { ok: false; error?: string }>

    status: (payload?: { projectPath?: string }) => Promise<
      | {
          ok: true
          state: 'idle' | 'ready' | 'error'
          url: string
          title: string
          attached: boolean
          /** Effective view rect (parked off-screen when the panel is closed). */
          bounds: { x: number; y: number; width: number; height: number }
          /** True only while the WEB panel is on screen and wants the view painted. */
          visible: boolean
          /** True once the panel pushed a usable rect. */
          panelRect: boolean
          /** Frames seen by the forced-frame screencast (screenshot liveness). */
          forcedFrames: number
          windowMinimized: boolean
          /** Chromium partition key currently in use (browser profile). */
          profile: string
          /** HTTP auth the page is waiting for — render the sign-in bar when this is set. */
          auth: {
            id: string
            host: string
            realm: string
            url: string
            pageId: string
          } | null
          /** Last denied permission or held sign-in, for the panel's status line. */
          notice: string | null
          /** Where downloads land (the project's .voidcast folder, or userData). */
          downloadsDir: string
          /** Last download routed through the Voidcast browser. */
          download: {
            name: string
            path: string
            state: string
            bytes: number
            at: number
          } | null
          /** Every open page; only the active one is painted in the panel. */
          pages: { id: string; url: string; title: string; active: boolean }[]
          activeId: string | null
          error?: string
        }
      | { ok: false; error?: string }
    >

    listPages: (payload?: { projectPath?: string; profile?: string }) => Promise<
      | {
          ok: true
          pages: { id: string; url: string; title: string; active: boolean }[]
          activeId: string | null
          text: string
        }
      | { ok: false; error?: string }
    >

    newPage: (payload: {
      url: string
      background?: boolean
      projectPath?: string
      profile?: string
    }) => Promise<
      { ok: true; pageId: string; url: string; text: string } | { ok: false; error?: string }
    >

    selectPage: (payload: {
      pageId: string
      projectPath?: string
      profile?: string
    }) => Promise<{ ok: true; url: string; text: string } | { ok: false; error?: string }>

    closePage: (payload: {
      pageId: string
      projectPath?: string
      profile?: string
    }) => Promise<
      { ok: true; text: string; activeId: string | null } | { ok: false; error?: string }
    >

    openExternal: (payload: { url: string }) => Promise<{ ok: boolean; error?: string }>
  }
}

// ---------------------------------------------------------------------------
// Extend the global Window interface
// ---------------------------------------------------------------------------

declare global {
  interface ImportMetaEnv {}

  interface ImportMeta {
    readonly env: ImportMetaEnv
  }

  interface Window {
    /** Present in Electron; absent in the standalone web build. */
    voidcast?: VoidcastBridge
  }
}

export {}
