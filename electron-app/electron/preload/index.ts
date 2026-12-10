import { ipcRenderer, contextBridge, webUtils } from 'electron'

// --------- Expose some API to the Renderer process ---------
contextBridge.exposeInMainWorld('voidcast', {
  webSearch: (query: string) => ipcRenderer.invoke('voidcast:web-search', query),
  scrapeUrl: (payload: { url: string; max_chars?: number }) =>
    ipcRenderer.invoke('voidcast:scrape-url', payload),
  /**
   * Built-in Voidcast browser (coding panel WEB view). The same browser instance
   * the user sees is the one agent browser_* tools drive — bytes never leave the app.
   */
  browser: {
    setBounds: (payload: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('voidcast:browser-set-bounds', payload),
    setVisible: (payload: { visible: boolean }) =>
      ipcRenderer.invoke('voidcast:browser-set-visible', payload),
    captureFrame: () => ipcRenderer.invoke('voidcast:browser-capture-frame'),
    navigate: (payload: { url: string; projectPath?: string; profile?: string; wait?: boolean }) =>
      ipcRenderer.invoke('voidcast:browser-navigate', payload),
    back: (payload?: { projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-back', payload),
    forward: (payload?: { projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-forward', payload),
    reload: (payload?: { projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-reload', payload),
    // Every agent-facing call carries the project path: the browser profile follows the
    // project even while the WEB panel (which normally pushes the switch) is unmounted.
    snapshot: (payload?: { maxNodes?: number; projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-snapshot', payload),
    click: (payload: { uid: string; projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-click', payload),
    fill: (payload: {
      uid: string
      text: string
      submit?: boolean
      projectPath?: string
      profile?: string
    }) => ipcRenderer.invoke('voidcast:browser-fill', payload),
    pressKey: (payload: { key: string; projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-press-key', payload),
    screenshot: (payload?: {
      projectPath?: string
      profile?: string
      uid?: string
      fullPage?: boolean
      path?: string
    }) => ipcRenderer.invoke('voidcast:browser-screenshot', payload),
    emulate: (payload: {
      width?: number
      height?: number
      deviceScaleFactor?: number
      mobile?: boolean
      darkMode?: boolean
      reset?: boolean
      projectPath?: string
      profile?: string
    }) => ipcRenderer.invoke('voidcast:browser-emulate', payload),
    configure: (payload: { projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-configure', payload),
    clearData: (payload?: { projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-clear-data', payload),
    authAnswer: (payload: {
      id: string
      username?: string
      password?: string
      remember?: boolean
      cancel?: boolean
    }) => ipcRenderer.invoke('voidcast:browser-auth-answer', payload),
    consoleLogs: (payload?: { limit?: number; projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-console-logs', payload),
    networkRequests: (payload?: { limit?: number; projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-network-requests', payload),
    waitFor: (payload: {
      selector?: string
      text?: string
      urlPattern?: string
      networkIdle?: boolean
      timeoutMs?: number
      projectPath?: string
      profile?: string
    }) => ipcRenderer.invoke('voidcast:browser-wait-for', payload),
    handleDialog: (payload: {
      accept?: boolean
      promptText?: string
      projectPath?: string
      profile?: string
    }) => ipcRenderer.invoke('voidcast:browser-handle-dialog', payload),
    status: (payload?: { projectPath?: string }) =>
      ipcRenderer.invoke('voidcast:browser-status', payload),
    listPages: (payload?: { projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-list-pages', payload),
    newPage: (payload: {
      url: string
      background?: boolean
      projectPath?: string
      profile?: string
    }) => ipcRenderer.invoke('voidcast:browser-new-page', payload),
    selectPage: (payload: { pageId: string; projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-select-page', payload),
    closePage: (payload: { pageId: string; projectPath?: string; profile?: string }) =>
      ipcRenderer.invoke('voidcast:browser-close-page', payload),
    openExternal: (payload: { url: string }) =>
      ipcRenderer.invoke('voidcast:browser-open-external', payload),
  },
  saveImageFromUrl: (payload: { imageUrl: string; outputDir: string; filename?: string }) =>
    ipcRenderer.invoke('voidcast:save-image-from-url', payload),
  saveAudioFromUrl: (payload: { audioUrl: string; outputDir: string; filename?: string }) =>
    ipcRenderer.invoke('voidcast:save-audio-from-url', payload),
  saveAudioBytes: (payload: {
    bytes: ArrayBuffer
    mime?: string
    filename?: string
    outputDir?: string
    projectPath?: string
    relativePath?: string
  }) => ipcRenderer.invoke('voidcast:save-audio-bytes', payload),
  readAudioFile: (payload: { path: string; maxBytes?: number }) =>
    ipcRenderer.invoke('voidcast:read-audio-file', payload),
  runwareProxy: (payload: { api_base_url: string; api_key: string; tasks: unknown[] }) =>
    ipcRenderer.invoke('voidcast:runware-proxy', payload) as Promise<
      { ok: true; data: unknown } | { ok: false; detail: string }
    >,
  llmChatProxy: (payload: { api_base_url: string; api_key: string; body: unknown }) =>
    ipcRenderer.invoke('voidcast:llm-chat-proxy', payload) as Promise<
      { ok: true; data: unknown; status: number } | { ok: false; detail: string; status?: number }
    >,
  getAppVersion: () => ipcRenderer.invoke('voidcast:get-app-version') as Promise<string>,
  listAgentSkills: (payload?: { projectPath?: string }) =>
    ipcRenderer.invoke('voidcast:list-agent-skills', payload) as Promise<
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
    >,
  readAgentSkill: (payload: { name: string; projectPath?: string }) =>
    ipcRenderer.invoke('voidcast:read-agent-skill', payload) as Promise<
      { ok: true; name: string; content: string; dirPath: string } | { ok: false; error?: string }
    >,
  readProjectAgentInstructions: (payload: { projectPath: string }) =>
    ipcRenderer.invoke('voidcast:read-project-agent-instructions', payload) as Promise<
      | { ok: true; files: { fileName: string; content: string }[] }
      | { ok: false; error?: string; files: { fileName: string; content: string }[] }
    >,
  openPath: (filePath: string) => ipcRenderer.invoke('voidcast:open-path', filePath),
  mcpListTools: (payload?: {
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) =>
    ipcRenderer.invoke('voidcast:mcp-list-tools', payload) as Promise<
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
    >,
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
  }) =>
    ipcRenderer.invoke('voidcast:mcp-execute-tool', payload) as Promise<
      { ok: true; result: string; qualifiedName?: string } | { ok: false; result: string }
    >,
  mcpReadResult: (payload: {
    path: string
    startLine?: number
    endLine?: number
    offset?: number
    maxChars?: number
    itemOffset?: number
    itemLimit?: number
    query?: string
  }) =>
    ipcRenderer.invoke('voidcast:mcp-read-result', payload) as Promise<{
      ok: boolean
      result: string
    }>,
  mcpReload: (payload?: {
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) =>
    ipcRenderer.invoke('voidcast:mcp-reload', payload) as Promise<
      | {
          ok: true
          status: {
            id: string
            state: 'running' | 'error' | 'stopped' | 'disabled'
            toolCount: number
            error?: string
          }[]
        }
      | {
          ok: false
          status: {
            id: string
            state: 'running' | 'error' | 'stopped' | 'disabled'
            toolCount: number
            error?: string
          }[]
          error?: string
        }
    >,
  mcpStatus: (payload?: {
    projectPath?: string
    ensure?: boolean
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) =>
    ipcRenderer.invoke('voidcast:mcp-status', payload) as Promise<
      | {
          ok: true
          status: {
            id: string
            state: 'running' | 'error' | 'stopped' | 'disabled'
            toolCount: number
            error?: string
          }[]
          configPath: string
        }
      | {
          ok: false
          status: {
            id: string
            state: 'running' | 'error' | 'stopped' | 'disabled'
            toolCount: number
            error?: string
          }[]
          configPath: string
          error?: string
        }
    >,
  mcpOpenConfig: () =>
    ipcRenderer.invoke('voidcast:mcp-open-config') as Promise<
      { ok: true; path: string } | { ok: false; path?: string; error?: string }
    >,
  mcpStopAll: () => ipcRenderer.invoke('voidcast:mcp-stop-all') as Promise<{ ok: true }>,
  mcpCancelActiveCalls: (payload?: { ownerId?: string }) =>
    ipcRenderer.invoke('voidcast:mcp-cancel-active-calls', payload) as Promise<{ ok: true }>,
  mcpProjectConfigPreview: (payload?: { projectPath?: string }) =>
    ipcRenderer.invoke('voidcast:mcp-project-config-preview', payload) as Promise<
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
    >,
  mcpOAuthSignIn: (payload: {
    serverId: string
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) =>
    ipcRenderer.invoke('voidcast:mcp-oauth-sign-in', payload) as Promise<
      | { ok: true; status: { id: string; state: string; toolCount: number; error?: string }[] }
      | {
          ok: false
          status: { id: string; state: string; toolCount: number; error?: string }[]
          error?: string
        }
    >,
  mcpOAuthSignOut: (payload: {
    serverId: string
    projectPath?: string
    enabledServers?: Record<string, boolean>
    trustedProjectPaths?: string[]
  }) =>
    ipcRenderer.invoke('voidcast:mcp-oauth-sign-out', payload) as Promise<
      | { ok: true; status: { id: string; state: string; toolCount: number; error?: string }[] }
      | {
          ok: false
          status: { id: string; state: string; toolCount: number; error?: string }[]
          error?: string
        }
    >,
  pickDirectory: () =>
    ipcRenderer.invoke('voidcast:pick-directory') as Promise<
      { ok: true; path: string } | { ok: false }
    >,
  pickCodingDirectory: () =>
    ipcRenderer.invoke('voidcast:coding-pick-directory') as Promise<
      { ok: true; path: string } | { ok: false }
    >,
  codingListDirectory: (payload: {
    projectPath: string
    path?: string
    includeIgnored?: boolean
  }) =>
    ipcRenderer.invoke('voidcast:coding-list-directory', payload) as Promise<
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
    >,
  codingWatchProject: (payload: { projectPath: string | null }) =>
    ipcRenderer.invoke('voidcast:coding-watch-project', payload) as Promise<
      { ok: true } | { ok: false; error?: string }
    >,
  onMcpStatusChanged: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on('voidcast:mcp-status-changed', listener)
    return () => ipcRenderer.removeListener('voidcast:mcp-status-changed', listener)
  },
  onCodingFsChange: (callback: (gitHistoryChanged: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, gitHistoryChanged: boolean) =>
      callback(gitHistoryChanged)
    ipcRenderer.on('voidcast:coding-fs-change', listener)
    return () => ipcRenderer.removeListener('voidcast:coding-fs-change', listener)
  },
  onCodingCommandOutput: (
    callback: (event: {
      runId: string
      ownerId?: string
      projectPath?: string
      stream?: 'stdout' | 'stderr' | 'system'
      text?: string
      done?: boolean
      code?: number
      timedOut?: boolean
      killed?: boolean
    }) => void,
  ) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        runId: string
        ownerId?: string
        projectPath?: string
        source?: 'agent' | 'manual'
        background?: boolean
        stream?: 'stdout' | 'stderr' | 'system'
        text?: string
        done?: boolean
        code?: number
        timedOut?: boolean
        killed?: boolean
      },
    ) => callback(payload)
    ipcRenderer.on('voidcast:coding-command-output', listener)
    return () => ipcRenderer.removeListener('voidcast:coding-command-output', listener)
  },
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
              ownerId?: string
              projectPath?: string
            }
          }
        | { action: 'remove'; runId: string },
    ) => void,
  ) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload:
        | {
            action: 'upsert'
            process: {
              runId: string
              pid: number
              command: string
              kind: 'foreground' | 'background'
              startedAt: number
              lastLines: string[]
              ownerId?: string
              projectPath?: string
            }
          }
        | { action: 'remove'; runId: string },
    ) => callback(payload)
    ipcRenderer.on('voidcast:coding-process-update', listener)
    return () => ipcRenderer.removeListener('voidcast:coding-process-update', listener)
  },
  codingReadFile: (payload: {
    projectPath: string
    path: string
    startLine?: number
    endLine?: number
    maxChars?: number
    allowLargeRead?: boolean
  }) =>
    ipcRenderer.invoke('voidcast:coding-read-file', payload) as Promise<
      { ok: true; content: string; lineEndings: 'crlf' | 'lf' } | { ok: false; error?: string }
    >,
  /** True when the app was started with VOIDCAST_AGENT_DEBUG=1. */
  agentDebugEnabled: () => ipcRenderer.sendSync('voidcast:agent-debug-enabled-sync') as boolean,
  agentDebugAppend: (payload: { file: string; lines: string[] }) =>
    ipcRenderer.invoke('voidcast:agent-debug-append', payload) as Promise<
      { ok: true; path: string } | { ok: false; error?: string }
    >,
  codingWriteFile: (payload: { projectPath: string; path: string; content: string }) =>
    ipcRenderer.invoke('voidcast:coding-write-file', payload) as Promise<
      { ok: true; path: string } | { ok: false; error?: string }
    >,
  /**
   * Delete a file inside the project: OS trash by default (reversible), hard
   * delete when `permanent` is true. The main process resolves the path inside
   * projectPath and refuses anything outside it.
   */
  codingDeletePath: (payload: { projectPath: string; path: string; permanent?: boolean }) =>
    ipcRenderer.invoke('voidcast:coding-delete-path', payload) as Promise<
      { ok: true } | { ok: false; error?: string }
    >,
  codingSearchFiles: (payload: {
    projectPath: string
    query: string
    pathPrefix?: string
    recentFiles?: string[]
    regex?: boolean
    glob?: string
    filesOnly?: boolean
  }) =>
    ipcRenderer.invoke('voidcast:coding-search-files', payload) as Promise<
      | { ok: true; result: import('../../src/lib/codingSearch').CodingSearchProcessedResult }
      | { ok: false; error?: string }
    >,
  codingGlobFiles: (payload: {
    projectPath: string
    pathPrefix?: string
    extensions?: string[]
    maxResults?: number
  }) =>
    ipcRenderer.invoke('voidcast:coding-glob-files', payload) as Promise<
      { ok: true; paths: string[] } | { ok: false; error?: string }
    >,
  codingFindSymbols: (payload: {
    projectPath: string
    path: string
    query?: string
    maxSymbols?: number
  }) =>
    ipcRenderer.invoke('voidcast:coding-find-symbols', payload) as Promise<
      | {
          ok: true
          relPath: string
          symbols: import('../../src/lib/codingOutline').SymbolEntry[]
          fileLineCount: number
        }
      | { ok: false; error?: string }
    >,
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
  }) =>
    ipcRenderer.invoke('voidcast:coding-git', payload) as Promise<
      { ok: true; text: string } | { ok: false; error?: string }
    >,
  codingCheckTypes: (payload: { projectPath: string; pathPrefix?: string; paths?: string[] }) =>
    ipcRenderer.invoke('voidcast:coding-check-types', payload) as Promise<
      { ok: true; text: string } | { ok: false; error?: string }
    >,
  codingExecuteCommand: (payload: {
    projectPath: string
    command: string
    timeoutSec?: number
    runInBackground?: boolean
    ownerId?: string
    interactive?: boolean
  }) =>
    ipcRenderer.invoke('voidcast:coding-execute-command', payload) as Promise<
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
    >,
  codingKillCommand: (payload: { runId: string }) =>
    ipcRenderer.invoke('voidcast:coding-kill-command', payload) as Promise<
      { ok: true } | { ok: false; error?: string }
    >,
  codingWriteStdin: (payload: { runId: string; text: string }) =>
    ipcRenderer.invoke('voidcast:coding-write-stdin', payload) as Promise<
      { ok: true } | { ok: false; error?: string }
    >,
  codingListActiveProcesses: () =>
    ipcRenderer.invoke('voidcast:coding-list-active-processes') as Promise<{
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
    }>,
  codingReadProcessOutput: (payload: { runId: string; offset?: number }) =>
    ipcRenderer.invoke('voidcast:coding-read-process-output', payload) as Promise<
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
    >,
  codingKillAllActiveProcesses: () =>
    ipcRenderer.invoke('voidcast:coding-kill-all-active-processes') as Promise<{
      ok: true
      count: number
    }>,
  pickChatAttachments: () =>
    ipcRenderer.invoke('voidcast:pick-chat-attachments') as Promise<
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
    >,
  /**
   * Original on-disk path of a File picked or dragged from the file system. The
   * DOM File hides it; webUtils recovers it, so drag-drop needs no byte copy.
   * Returns '' for clipboard and in-app blobs that have no file on disk.
   */
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  materializeChatImage: (payload: { base64: string; mime?: string; name?: string }) =>
    ipcRenderer.invoke('voidcast:materialize-chat-image', payload) as Promise<
      { ok: true; path: string } | { ok: false; error?: string }
    >,
  materializeChatAttachment: (payload: { bytes: ArrayBuffer; name?: string; mime?: string }) =>
    ipcRenderer.invoke('voidcast:materialize-chat-attachment', payload) as Promise<
      { ok: true; path: string } | { ok: false; error?: string }
    >,
  parseChatAttachmentBuffer: (payload: { name: string; ext: string; bytes: ArrayBuffer }) =>
    ipcRenderer.invoke('voidcast:parse-chat-attachment-buffer', payload) as Promise<
      { ok: true; content?: string; truncated?: boolean } | { ok: false; error?: string }
    >,
  readImageFile: (payload: { path: string }) =>
    ipcRenderer.invoke('voidcast:read-image-file', payload) as Promise<
      | {
          ok: true
          file: { base64: string; mime: string; name: string; path: string }
        }
      | { ok: false; error?: string }
    >,
  /** Shell behind `execute_command`: Git Bash or cmd.exe on Windows, `sh` elsewhere. */
  codingShellKind: () =>
    ipcRenderer.sendSync('voidcast:coding-shell-sync') as 'bash' | 'cmd' | 'sh',
  getToolsAuth: () =>
    ipcRenderer.sendSync('voidcast:get-tools-auth') as { token: string; port: number } | null,
  showWindow: () => ipcRenderer.invoke('voidcast:show-window'),
  /** OS-encrypted API keys. `getAll` is null when the OS has no real key store. */
  secrets: {
    getAll: (): Record<string, string> | null => ipcRenderer.sendSync('voidcast:secrets-get-sync'),
    setAll: (secrets: Record<string, string>): boolean =>
      ipcRenderer.sendSync('voidcast:secrets-set-sync', secrets),
  },
  /** OS toast for a finished reply; main only shows it while the window is minimized/hidden. */
  notifyAgentDone: (payload: { title?: string; body?: string }) =>
    ipcRenderer.invoke('voidcast:notify-agent-done', payload) as Promise<boolean>,
  hideWindow: () => ipcRenderer.invoke('voidcast:hide-window'),
  windowMinimize: () => ipcRenderer.invoke('voidcast:window-minimize'),
  windowToggleMaximize: () =>
    ipcRenderer.invoke('voidcast:window-toggle-maximize') as Promise<boolean>,
  windowClose: () => ipcRenderer.invoke('voidcast:window-close'),
  windowIsMaximized: () => ipcRenderer.invoke('voidcast:window-is-maximized') as Promise<boolean>,
  /** Authoritative focused/minimized/visible state (document.hasFocus() lies when minimized). */
  windowFocusState: () =>
    ipcRenderer.invoke('voidcast:window-focus-state') as Promise<{
      focused: boolean
      minimized: boolean
      visible: boolean
    }>,
  onWindowMaximizedChange: (callback: (maximized: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: unknown) =>
      callback(Boolean(maximized))
    ipcRenderer.on('voidcast:window-maximized-changed', listener)
    return () => ipcRenderer.removeListener('voidcast:window-maximized-changed', listener)
  },
  quitApp: () => ipcRenderer.invoke('voidcast:quit-app'),
  checkForUpdates: () => ipcRenderer.invoke('check-update'),
  setAutoUpdateEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('set-auto-update-enabled', enabled) as Promise<{
      ok: true
      autoUpdateEnabled: boolean
    }>,
  startUpdateDownload: () => ipcRenderer.invoke('start-download'),
  quitAndInstallUpdate: () => ipcRenderer.invoke('quit-and-install'),
  onUpdateCanAvailable: (
    callback: (payload: { update?: boolean; version?: string; newVersion?: string }) => void,
  ) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) =>
      callback((payload ?? {}) as { update?: boolean; version?: string; newVersion?: string })
    ipcRenderer.on('update-can-available', listener)
    return () => ipcRenderer.removeListener('update-can-available', listener)
  },
  onUpdateError: (callback: (payload: { message?: string; error?: unknown }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) =>
      callback((payload ?? {}) as { message?: string; error?: unknown })
    ipcRenderer.on('update-error', listener)
    return () => ipcRenderer.removeListener('update-error', listener)
  },
  onUpdateDownloadProgress: (callback: (payload: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('download-progress', listener)
    return () => ipcRenderer.removeListener('download-progress', listener)
  },
  onUpdateDownloaded: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on('update-downloaded', listener)
    return () => ipcRenderer.removeListener('update-downloaded', listener)
  },
  onClipboardTts: (callback: (text: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, text: unknown) =>
      callback(String(text ?? ''))
    ipcRenderer.on('voidcast:read-clipboard-tts', listener)
    return () => ipcRenderer.removeListener('voidcast:read-clipboard-tts', listener)
  },
  onClipboardBrief: (callback: (text: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, text: unknown) =>
      callback(String(text ?? ''))
    ipcRenderer.on('voidcast:read-clipboard-brief', listener)
    return () => ipcRenderer.removeListener('voidcast:read-clipboard-brief', listener)
  },
  /** Local control API: toggle the main-process server (opt-in, loopback only). */
  setControlApiEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('voidcast:control-set-enabled', enabled) as Promise<{
      enabled: boolean
      port: number | null
    }>,
  /** Answer control-API requests relayed from the main process. */
  onControlRequest: (
    handler: (method: string, params: Record<string, unknown>) => Promise<unknown> | unknown,
  ) => {
    const listener = async (
      _event: Electron.IpcRendererEvent,
      request: { id: string; method: string; params?: Record<string, unknown> },
    ) => {
      let result: unknown
      try {
        result = await handler(request.method, request.params ?? {})
      } catch (error) {
        result = {
          ok: false,
          status: 500,
          error: error instanceof Error ? error.message : String(error),
        }
      }
      void ipcRenderer.invoke('voidcast:control-response', { id: request.id, result })
    }
    ipcRenderer.on('voidcast:control-request', listener)
    return () => ipcRenderer.removeListener('voidcast:control-request', listener)
  },
  onNewChat: (callback: () => void) => {
    ipcRenderer.on('voidcast:new-chat', callback)
    return () => ipcRenderer.removeListener('voidcast:new-chat', callback)
  },
})

// --------- Preload scripts loading ---------
function domReady(condition: DocumentReadyState[] = ['complete', 'interactive']) {
  return new Promise((resolve) => {
    if (condition.includes(document.readyState)) {
      resolve(true)
    } else {
      document.addEventListener('readystatechange', () => {
        if (condition.includes(document.readyState)) {
          resolve(true)
        }
      })
    }
  })
}

const safeDOM = {
  append(parent: HTMLElement, child: HTMLElement) {
    if (!Array.from(parent.children).find((e) => e === child)) {
      return parent.appendChild(child)
    }
  },
  remove(parent: HTMLElement, child: HTMLElement) {
    if (Array.from(parent.children).find((e) => e === child)) {
      return parent.removeChild(child)
    }
  },
}

/**
 * https://tobiasahlin.com/spinkit
 * https://connoratherton.com/loaders
 * https://projects.lukehaas.me/css-loaders
 * https://matejkustec.github.io/SpinThatShit
 */
function useLoading() {
  const className = `loaders-css__square-spin`
  const styleContent = `
@keyframes square-spin {
  25% { transform: perspective(100px) rotateX(180deg) rotateY(0); }
  50% { transform: perspective(100px) rotateX(180deg) rotateY(180deg); }
  75% { transform: perspective(100px) rotateX(0) rotateY(180deg); }
  100% { transform: perspective(100px) rotateX(0) rotateY(0); }
}
.${className} > div {
  animation-fill-mode: both;
  width: 50px;
  height: 50px;
  background: #fff;
  animation: square-spin 3s 0s cubic-bezier(0.09, 0.57, 0.49, 0.9) infinite;
}
.app-loading-wrap {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #282c34;
  z-index: 9;
}
    `
  const oStyle = document.createElement('style')
  const oDiv = document.createElement('div')

  oStyle.id = 'app-loading-style'
  oStyle.innerHTML = styleContent
  oDiv.className = 'app-loading-wrap'
  oDiv.innerHTML = `<div class="${className}"><div></div></div>`

  return {
    appendLoading() {
      safeDOM.append(document.head, oStyle)
      safeDOM.append(document.body, oDiv)
    },
    removeLoading() {
      safeDOM.remove(document.head, oStyle)
      safeDOM.remove(document.body, oDiv)
    },
  }
}

// ----------------------------------------------------------------------

const { appendLoading, removeLoading } = useLoading()
domReady().then(appendLoading)

window.onmessage = (ev) => {
  ev.data.payload === 'removeLoading' && removeLoading()
}

setTimeout(removeLoading, 4999)
