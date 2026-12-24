import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  shell,
  Tray,
  nativeImage,
  nativeTheme,
  safeStorage,
  Notification,
  type NativeImage,
  type OpenDialogOptions,
  type WebContents,
} from 'electron'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs'
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { rgPath as rawBundledRgPath } from '@vscode/ripgrep'
import { update } from './update'
import {
  createRendererRequester,
  startControlServer,
  type ControlReply,
  type ControlServerHandle,
} from './controlServer'
import { scrapePublicUrlToText } from './scrape'
import { startClaudeAgentBridge, stopClaudeAgentBridge } from './claudeAgentBridge'
import {
  startOpenAiSubscriptionBridge,
  stopOpenAiSubscriptionBridge,
} from './openaiSubscriptionBridge'
import { createSecretStore } from './secretStore'
import { registerBrowserIpc } from './browser/ipc'
import {
  formatMcpToolName,
  getGlobalMcpConfigPath,
  isMcpProjectTrustedResolved,
  loadProjectMcpConfig,
  mcpManager,
  normalizeMcpProjectPathResolved,
  parseMcpToolName,
  projectHasMcpConfigFile,
  readPersistedMcpResult,
} from './mcpManager'
import { buildMcpProjectServerPreviews } from '../../src/lib/mcpProjectTrust'
import { attachCodingProcessStdio, codingCommandSpawnEnv } from '../../src/lib/codingProcessStdio'
import {
  codingShellSpawn,
  gitBashPathToWindows,
  resolveCodingShell,
  type CodingShell,
} from '../../src/lib/codingShell'
import {
  CODING_RIPGREP_EXCLUDE_GLOBS,
  filterCodingSearchMatches,
  isCodingGeneratedArtifactPath,
  isCodingGitHistoryPath,
  isCodingGitStatePath,
  shouldSkipCodingProjectDir,
} from '../../src/lib/codingProjectSkip'
import { buildGitCommitDetailArgs } from './gitHistory'
import {
  extensionFromAudioMime,
  isPathInsideRoot,
  sanitizeAudioBaseName,
  validateProjectRelativeAudioPath,
} from '../../src/lib/generatedAssetPath'
import {
  CODING_SEARCH_CONTEXT_LINES,
  CODING_SEARCH_INTERNAL_MAX,
  CODING_SEARCH_LINE_TEXT_MAX,
  CODING_SEARCH_MAX_BLOCKS,
  CODING_SEARCH_MAX_PER_FILE,
  buildLiteralSearchPatterns,
  compileCodingSearchGlob,
  countMatchesByFile,
  matchesCodingSearchGlob,
  mergeMatchRanges,
  rankSearchMatches,
  type CodingSearchBlock,
  type CodingSearchBlockLine,
  type CodingSearchGlob,
  type CodingSearchOptions,
  type CodingSearchProcessedResult,
  type CodingSearchRawMatch,
  type ScoredSearchMatch,
} from '../../src/lib/codingSearch'
import {
  detectCheckKind,
  filterTscDiagnostics,
  formatTypecheckReport,
  normalizeTypecheckPath,
  parseCargoJsonDiagnostics,
  parseGoVetDiagnostics,
  parsePyrightJsonDiagnostics,
  parseRuffJsonDiagnostics,
  parseTscDiagnostics,
  PYTHON_PROJECT_MARKER_FILES,
} from '../../src/lib/codingTypecheck'
import { detectLanguageFromExt, extractSymbols } from '../../src/lib/codingOutline'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))

// The built directory structure
//
// ├─┬ dist-electron
// │ ├─┬ main
// │ │ └── index.js    > Electron-Main
// │ └─┬ preload
// │   └── index.mjs   > Preload-Scripts
// ├─┬ dist
// │ └── index.html    > Electron-Renderer
//
process.env.APP_ROOT = path.join(__dirname, '../..')

export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')
export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST

// Disable GPU Acceleration for Windows 7
if (os.release().startsWith('6.1')) app.disableHardwareAcceleration()

// Must equal electron-builder's appId: the NSIS shortcuts carry that id, and the taskbar
// takes the button icon from the shortcut whose id matches the window. Dev keeps its own
// id so it never groups with an installed copy.
if (process.platform === 'win32') {
  app.setAppUserModelId(app.isPackaged ? 'com.voidcast.app' : process.execPath)
}

// Dev on Windows resolves to the same %APPDATA%\voidcast folder as an installed copy
// (case-insensitive), so its single-instance lock and settings would collide. A separate
// userData lets a dev build run beside the installed app. Never honoured when packaged.
const devUserData = process.env.VOIDCAST_DEV_USER_DATA?.trim()
if (!app.isPackaged && devUserData) app.setPath('userData', path.resolve(devUserData))

// Electron advertises FedCM but has no account-chooser UI for it. "Sign in with Google" picks
// FedCM when the user is signed in to Google, and the click then does nothing. Hiding the API
// makes Google fall back to its popup, which the built-in browser supports.
app.commandLine.appendSwitch('disable-blink-features', 'FedCm')

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let win: BrowserWindow | null = null

// Servers connect in the background (a turn's ensure, OAuth, reload), so passive
// status readers are told when to look again instead of polling.
mcpManager.onChange(() => {
  if (win && !win.isDestroyed()) win.webContents.send('voidcast:mcp-status-changed')
})
let tray: Tray | null = null
/** True when user chose Quit (vs close-to-tray). */
let isQuitting = false
let toolsServerProcess: ChildProcessWithoutNullStreams | null = null

import {
  appendProcessOutputBuffer,
  mergeActiveProcessOutputLines,
  sliceProcessOutputBuffer,
  type ActiveCodingProcess,
  type ActiveCodingProcessKind,
} from '../../src/lib/codingActiveProcesses'

/** Foreground + background `execute_command` runs — keyed by runId for STOP / CTX hint. */
type ActiveCodingProcessEntry = ActiveCodingProcess & {
  killed: boolean
  outputBuffer: string
  outputStartOffset: number
}

const activeCodingProcesses = new Map<string, ActiveCodingProcessEntry>()
/** stdin of commands the user started from the RUN row; agent runs never get input. */
const codingProcessStdin = new Map<string, NodeJS.WritableStream>()
let toolsServerStarting = false

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function toPublicProcess(entry: ActiveCodingProcessEntry): ActiveCodingProcess {
  return {
    runId: entry.runId,
    pid: entry.pid,
    command: entry.command,
    kind: entry.kind,
    startedAt: entry.startedAt,
    lastLines: [...entry.lastLines],
    ownerId: entry.ownerId,
    projectPath: entry.projectPath,
  }
}

function pruneDeadCodingProcesses(): void {
  for (const [runId, entry] of activeCodingProcesses) {
    if (entry.killed) continue
    if (entry.pid > 0 && !isPidAlive(entry.pid)) {
      activeCodingProcesses.delete(runId)
    }
  }
}

function listActiveCodingProcesses(): ActiveCodingProcess[] {
  pruneDeadCodingProcesses()
  return [...activeCodingProcesses.values()].map(toPublicProcess)
}

function sendCodingProcessUpdate(
  sender: WebContents,
  payload: { action: 'upsert'; process: ActiveCodingProcess } | { action: 'remove'; runId: string },
): void {
  try {
    sender.send('voidcast:coding-process-update', payload)
  } catch {
    // window may be gone
  }
}

function registerCodingProcess(
  sender: WebContents,
  params: {
    runId: string
    pid: number
    command: string
    kind: ActiveCodingProcessKind
    ownerId?: string
    projectPath?: string
  },
): ActiveCodingProcessEntry {
  const ownerId = (params.ownerId || '').trim() || undefined
  const projectPath = (params.projectPath || '').trim() || undefined
  const entry: ActiveCodingProcessEntry = {
    runId: params.runId,
    pid: params.pid,
    command: params.command,
    kind: params.kind,
    startedAt: Date.now(),
    lastLines: [],
    ownerId,
    projectPath,
    killed: false,
    outputBuffer: '',
    outputStartOffset: 0,
  }
  activeCodingProcesses.set(params.runId, entry)
  sendCodingProcessUpdate(sender, { action: 'upsert', process: toPublicProcess(entry) })
  return entry
}

function appendCodingProcessOutput(runId: string, text: string): void {
  const entry = activeCodingProcesses.get(runId)
  if (!entry || !text) return
  entry.lastLines = mergeActiveProcessOutputLines(entry.lastLines, text)
  const next = appendProcessOutputBuffer(
    { buffer: entry.outputBuffer, startOffset: entry.outputStartOffset },
    text,
  )
  entry.outputBuffer = next.buffer
  entry.outputStartOffset = next.startOffset
}

function readCodingProcessOutput(
  runId: string,
  offset?: number,
):
  | {
      ok: true
      text: string
      nextOffset: number
      truncatedFromStart: boolean
      startOffset: number
      command: string
      kind: ActiveCodingProcessKind
    }
  | { ok: false; error: string } {
  pruneDeadCodingProcesses()
  const entry = activeCodingProcesses.get(runId)
  if (!entry) return { ok: false, error: 'No active process for that runId.' }
  const sliced = sliceProcessOutputBuffer(
    { buffer: entry.outputBuffer, startOffset: entry.outputStartOffset },
    offset,
  )
  return {
    ok: true,
    text: sliced.text,
    nextOffset: sliced.nextOffset,
    truncatedFromStart: sliced.truncatedFromStart,
    startOffset: sliced.startOffset,
    command: entry.command,
    kind: entry.kind,
  }
}

function unregisterCodingProcess(sender: WebContents, runId: string): void {
  if (!activeCodingProcesses.delete(runId)) return
  sendCodingProcessUpdate(sender, { action: 'remove', runId })
}
const preload = path.join(__dirname, '../preload/index.mjs')
const indexHtml = path.join(RENDERER_DIST, 'index.html')
const appIconPath = app.isPackaged
  ? path.join(process.resourcesPath, 'logo_app_nobg.png')
  : path.join(process.env.APP_ROOT, '..', 'logo_app_nobg.png')

function createZoomedTrayIcon(iconPath: string): NativeImage | null {
  const src = nativeImage.createFromPath(iconPath)
  if (src.isEmpty()) return null

  const { width, height } = src.getSize()
  if (width <= 0 || height <= 0) return null

  // Crop to center so the symbol occupies more of the tray icon.
  const cropWidth = Math.max(1, Math.floor(width * 0.5))
  const cropHeight = Math.max(1, Math.floor(height * 0.5))
  const x = Math.max(0, Math.floor((width - cropWidth) / 2))
  const y = Math.max(0, Math.floor((height - cropHeight) / 2))

  return src.crop({ x, y, width: cropWidth, height: cropHeight }).resize({ width: 18, height: 18 })
}

function createZoomedWindowIcon(iconPath: string): NativeImage | null {
  const src = nativeImage.createFromPath(iconPath)
  if (src.isEmpty()) return null

  const { width, height } = src.getSize()
  if (width <= 0 || height <= 0) return null

  // Stronger crop than tray so Windows taskbar/app icon appears visually larger.
  const cropWidth = Math.max(1, Math.floor(width * 0.55))
  const cropHeight = Math.max(1, Math.floor(height * 0.55))
  const x = Math.max(0, Math.floor((width - cropWidth) / 2))
  const y = Math.max(0, Math.floor((height - cropHeight) / 2))

  return src
    .crop({ x, y, width: cropWidth, height: cropHeight })
    .resize({ width: 256, height: 256 })
}

function getToolsServerDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'tts-server')
    : path.join(process.env.APP_ROOT, '..', 'tts-server')
}

function getBundledToolsExePath(): string {
  // Windows ships `voidcast-tools-server.exe`; Linux/macOS ship a plain binary.
  const binName =
    process.platform === 'win32' ? 'voidcast-tools-server.exe' : 'voidcast-tools-server'
  return app.isPackaged
    ? path.join(process.resourcesPath, 'tools', binName)
    : path.join(process.env.APP_ROOT, '..', 'tts-server', 'dist', binName)
}

/** Loopback only: the server rejects non-loopback Host headers anyway (override via VOIDCAST_TOOLS_HOST). */
const TOOLS_SERVER_HOST = process.env.VOIDCAST_TOOLS_HOST?.trim() || '127.0.0.1'
const desktopToken =
  process.env.VOIDCAST_DESKTOP_TOKEN?.trim() || randomBytes(32).toString('base64url')
const TOOLS_SERVER_PORT = process.env.VOIDCAST_TOOLS_PORT?.trim() || '8765'

/** Matches default `--color-void-black` in `index.css` (rgb 10 10 15). */
const WIN_CHROME_BACKGROUND = '#0a0a0f'
const TOOLS_SERVER_HEALTH_URL = `http://127.0.0.1:${TOOLS_SERVER_PORT}`
/** Upper bound for a spawned tools server to answer `/health` before we give up on it. */
const TOOLS_SERVER_READY_TIMEOUT_MS = 90_000

type CapturedCommandResult =
  { ok: true; stdout: string; stderr: string; code: number } | { ok: false; error: string }

function captureSpawnCommand(params: {
  command: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs: number
  timeoutLabel?: string
  notFoundMessage?: string
  trimOutput?: boolean
}): Promise<CapturedCommandResult> {
  const {
    command,
    args,
    cwd,
    env,
    timeoutMs,
    timeoutLabel = command,
    notFoundMessage,
    trimOutput = true,
  } = params
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, shell: false, windowsHide: true })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      resolve({
        ok: false,
        error: `${timeoutLabel} timed out after ${Math.round(timeoutMs / 1000)}s.`,
      })
    }, timeoutMs)
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const code = (err as NodeJS.ErrnoException).code
      resolve({
        ok: false,
        error:
          notFoundMessage && (code === 'ENOENT' || err.message.includes('ENOENT'))
            ? notFoundMessage
            : err.message,
      })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        ok: true,
        stdout: trimOutput ? stdout.trimEnd() : stdout,
        stderr: trimOutput ? stderr.trimEnd() : stderr,
        code: code ?? 0,
      })
    })
  })
}

function runCommandCapture(
  command: string,
  args: string[],
  timeoutMs = 10_000,
): Promise<CapturedCommandResult> {
  return captureSpawnCommand({ command, args, timeoutMs, trimOutput: false })
}

async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform === 'win32') {
    await runCommandCapture('taskkill', ['/PID', String(pid), '/T', '/F'], 15_000)
    return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // ignore kill errors
  }
}

function killProcessTreeSync(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true })
    } catch {
      // ignore kill errors
    }
    return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // ignore kill errors
  }
}

async function killTrackedToolsServer(): Promise<void> {
  const pid = toolsServerProcess?.pid
  if (typeof pid === 'number' && pid > 0) {
    await killProcessTree(pid)
  } else if (toolsServerProcess && !toolsServerProcess.killed) {
    try {
      toolsServerProcess.kill()
    } catch {
      // ignore kill errors
    }
  }
  toolsServerProcess = null
}

function killTrackedToolsServerSync(): void {
  const pid = toolsServerProcess?.pid
  if (typeof pid === 'number' && pid > 0) {
    killProcessTreeSync(pid)
  } else if (toolsServerProcess && !toolsServerProcess.killed) {
    try {
      toolsServerProcess.kill()
    } catch {
      // ignore kill errors
    }
  }
  toolsServerProcess = null
}

type ToolsServerProbe = 'ours' | 'foreign' | 'down'

async function probeToolsServer(): Promise<ToolsServerProbe> {
  try {
    // Bounded probe: a half-dead process squatting on the port must never hang us.
    const res = await fetch(`${TOOLS_SERVER_HEALTH_URL}/health`, {
      headers: { 'x-voidcast-desktop-token': desktopToken },
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) return 'foreign'
    const body = (await res.json().catch(() => null)) as { desktop?: unknown } | null
    // A leftover server from a crashed run holds another token and would answer 403 to
    // every tool call, so it must not count as ready.
    return body?.desktop === true ? 'ours' : 'foreign'
  } catch {
    return 'down'
  }
}

function startToolsServerWithCommand(
  command: string,
  args: string[],
  cwd: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env: {
        ...process.env,
        OMNIVOICE_ENABLE_TTS: '0',
        VOIDCAST_DESKTOP_TOKEN: desktopToken,
        VOIDCAST_TOOLS_HOST: TOOLS_SERVER_HOST,
        VOIDCAST_TOOLS_PORT: TOOLS_SERVER_PORT,
      },
      windowsHide: true,
    })
    toolsServerProcess = child
    let settled = false
    let stderrText = ''

    child.stdout.on('data', (chunk) => {
      const text = String(chunk)
      if (text.trim()) console.log(`[tools-server] ${text.trim()}`)
    })
    child.stderr.on('data', (chunk) => {
      const text = String(chunk)
      stderrText += text
      if (text.trim()) console.warn(`[tools-server] ${text.trim()}`)
    })

    const settle = (ok: boolean) => {
      if (settled) return
      settled = true
      resolve(ok)
    }

    child.once('error', () => {
      if (toolsServerProcess === child) toolsServerProcess = null
      settle(false)
    })

    child.once('exit', () => {
      if (toolsServerProcess === child) toolsServerProcess = null
      if (!settled && /No module named|ModuleNotFoundError/i.test(stderrText)) {
        settle(false)
        return
      }
      settle(false)
    })

    // If process stays alive a bit, treat startup as successful candidate.
    setTimeout(() => {
      settle(!child.killed && child.exitCode === null)
    }, 1200)
  })
}

async function ensureToolsServerRunning(): Promise<void> {
  if (toolsServerStarting) return
  toolsServerStarting = true
  try {
    // The Linux launcher may already be starting the server with our session credential.
    let probe: ToolsServerProbe = 'down'
    for (let i = 0; i < 6; i++) {
      probe = await probeToolsServer()
      if (probe === 'ours') return
      await new Promise((r) => setTimeout(r, 500))
    }
    if (probe === 'foreign') {
      console.error(
        `[tools-server] Port ${TOOLS_SERVER_PORT} is held by another tools server that does not accept this app's credential. Close it (or a leftover voidcast-tools-server process) and restart Voidcast.`,
      )
      return
    }
    const cwd = getToolsServerDir()
    const args = [
      '-m',
      'uvicorn',
      'tools_main:app',
      '--host',
      TOOLS_SERVER_HOST,
      '--port',
      TOOLS_SERVER_PORT,
      '--app-dir',
      cwd,
    ]
    const candidates: Array<{ command: string; args: string[] }> = []
    if (app.isPackaged) {
      // Packaged builds ship a bundled tools executable.
      candidates.push({ command: getBundledToolsExePath(), args: [] })
    } else {
      // Dev: NEVER launch the (possibly stale) bundled exe first — it would bind
      // the port before `dev:tts` and silently serve an old build.
      const devPython = path.join(
        process.env.APP_ROOT,
        '..',
        '.venv',
        process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
      )
      candidates.push({ command: devPython, args })
      candidates.push({ command: 'py', args: ['-3', ...args] })
      candidates.push({ command: 'python', args })
    }

    for (const candidate of candidates) {
      const ok = await startToolsServerWithCommand(candidate.command, candidate.args, cwd)
      if (!ok) continue
      // The packaged server is a PyInstaller one-file exe: every launch unpacks it to %TEMP%
      // and antivirus scans each extracted DLL, so a cold first start after boot can take far
      // longer than a warm one. Keep waiting while the process is alive; killing it early left
      // the app with no server (every proxied call "Failed to fetch") until the next restart.
      const deadline = Date.now() + TOOLS_SERVER_READY_TIMEOUT_MS
      while (toolsServerProcess && Date.now() < deadline) {
        if ((await probeToolsServer()) === 'ours') {
          console.log(`[tools-server] Ready on http://${TOOLS_SERVER_HOST}:${TOOLS_SERVER_PORT}`)
          return
        }
        await new Promise((r) => setTimeout(r, 500))
      }
      await killTrackedToolsServer()
    }
    console.warn(
      app.isPackaged
        ? '[tools-server] Bundled tools server failed to start. Packaged app will not fall back to system Python.'
        : '[tools-server] Auto-start failed. Build may be missing bundled tools executable.',
    )
  } finally {
    toolsServerStarting = false
  }
}

// Create tray icon
function createTray() {
  // Try app icon first, fallback to a simple icon.
  const iconPath = appIconPath

  try {
    const zoomedIcon = createZoomedTrayIcon(iconPath)
    if (zoomedIcon) {
      tray = new Tray(zoomedIcon)
    } else {
      tray = new Tray(createDefaultIcon())
    }
  } catch {
    tray = new Tray(createDefaultIcon())
  }

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show Voidcast',
      click: () => {
        if (win) {
          win.show()
          win.focus()
        }
      },
    },
    {
      label: 'New Chat',
      click: () => {
        if (win) {
          win.show()
          win.focus()
          win.webContents.send('voidcast:new-chat')
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true
        app.quit()
      },
    },
  ])

  tray.setToolTip('Voidcast')
  tray.setContextMenu(contextMenu)

  // Double-click to show window
  tray.on('double-click', () => {
    if (win) {
      win.show()
      win.focus()
    }
  })
}

// Create a simple default icon (cyan triangle)
function createDefaultIcon(): NativeImage {
  // Create a 16x16 PNG icon
  const size = 16
  const canvas = Buffer.alloc(size * size * 4)

  // Fill with transparent and draw a cyan triangle
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4

      // Calculate if pixel is inside triangle
      const cx = size / 2
      const cy = size / 2
      const margin = 2
      const height = size - margin * 2

      // Triangle: top center to bottom left and bottom right
      const topY = margin
      const bottomY = size - margin
      const leftX = margin
      const rightX = size - margin

      // Check if inside triangle
      const relY = (y - topY) / (bottomY - topY)
      if (relY < 0 || relY > 1) {
        canvas[idx] = 0 // R
        canvas[idx + 1] = 0 // G
        canvas[idx + 2] = 0 // B
        canvas[idx + 3] = 0 // A (transparent)
        continue
      }

      const halfWidth = (leftX + (rightX - leftX) * relY) / 2
      const leftEdge = cx - halfWidth
      const rightEdge = cx + halfWidth

      if (x >= leftEdge && x <= rightEdge) {
        // Cyan color #00f5ff
        canvas[idx] = 0 // R
        canvas[idx + 1] = 245 // G
        canvas[idx + 2] = 255 // B
        canvas[idx + 3] = 255 // A
      } else {
        canvas[idx] = 0
        canvas[idx + 1] = 0
        canvas[idx + 2] = 0
        canvas[idx + 3] = 0
      }
    }
  }

  return nativeImage.createFromBuffer(canvas, {
    width: size,
    height: size,
  })
}

async function createWindow() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
  }

  // Windows 10/11: dark caption/title bar even when the OS theme is light.
  if (process.platform === 'win32') {
    nativeTheme.themeSource = 'dark'
  }

  const windowIcon =
    process.platform === 'win32'
      ? (createZoomedWindowIcon(appIconPath) ?? appIconPath)
      : appIconPath

  // Electron supports titleBarStyle 'hidden' on Windows and Linux: the renderer draws the
  // caption buttons and owns the drag region there. macOS keeps its native traffic lights.
  const framelessChrome = process.platform === 'win32' || process.platform === 'linux'

  win = new BrowserWindow({
    title: '',
    autoHideMenuBar: true,
    icon: windowIcon,
    show: false, // Start hidden until ready
    ...(framelessChrome
      ? {
          backgroundColor: WIN_CHROME_BACKGROUND,
          titleBarStyle: 'hidden',
        }
      : {}),
    webPreferences: {
      preload,
      // Warning: Enable nodeIntegration and disable contextIsolation is not secure in production
      // nodeIntegration: true,

      // Consider using contextBridge.exposeInMainWorld
      // Read more on https://www.electronjs.org/docs/latest/tutorial/context-isolation
      // contextIsolation: false,
    },
  })

  if (VITE_DEV_SERVER_URL) {
    // #298
    win.loadURL(VITE_DEV_SERVER_URL)
    // Open devTool if the app is not packaged
    win.webContents.openDevTools()
  } else {
    win.loadFile(indexHtml)
  }

  // Show window when ready
  win.once('ready-to-show', () => {
    win?.show()
  })

  const emitMaximized = () => {
    win?.webContents.send('voidcast:window-maximized-changed', win.isMaximized())
  }
  win.on('maximize', emitMaximized)
  win.on('unmaximize', emitMaximized)

  // Test actively push message to the Electron-Renderer
  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', new Date().toLocaleString())
  })

  // Make all links open with the browser, not with the application
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) shell.openExternal(url)
    return { action: 'deny' }
  })

  // Context menu for copy/paste/select-all
  win.webContents.on('context-menu', (_event, params) => {
    const menu = Menu.buildFromTemplate([
      ...(params.isEditable
        ? [
            { label: 'Undo', role: 'undo' as const },
            { label: 'Redo', role: 'redo' as const },
            { type: 'separator' as const },
            { label: 'Cut', role: 'cut' as const },
            { label: 'Copy', role: 'copy' as const },
            { label: 'Paste', role: 'paste' as const },
            { label: 'Delete', role: 'delete' as const },
            { type: 'separator' as const },
            { label: 'Select All', role: 'selectAll' as const },
          ]
        : [
            { label: 'Copy', role: 'copy' as const },
            ...(params.linkURL
              ? [
                  {
                    label: 'Open Link',
                    click: () => shell.openExternal(params.linkURL),
                  },
                ]
              : []),
            { type: 'separator' as const },
            { label: 'Select All', role: 'selectAll' as const },
          ]),
    ])
    menu.popup()
  })

  // Minimize to tray instead of closing
  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      win?.hide()
    }
  })

  // Auto update
  update(win)

  // Clipboard TTS shortcuts: V reads the text in full, B reads a short spoken brief.
  const clipboardShortcuts = [
    { accelerator: 'CommandOrControl+Alt+Shift+V', channel: 'voidcast:read-clipboard-tts' },
    { accelerator: 'CommandOrControl+Alt+Shift+B', channel: 'voidcast:read-clipboard-brief' },
  ]
  win.webContents.once('did-finish-load', () => {
    for (const { accelerator, channel } of clipboardShortcuts) {
      const ok = globalShortcut.register(accelerator, async () => {
        if (!win) return
        const text = (await clipboard.readText()).trim()
        if (!text) return
        // TTS can run in the tray: do not show/focus the window
        win.webContents.send(channel, text)
      })
      if (!ok) {
        console.warn(`Voidcast: could not register global shortcut ${accelerator}`)
      }
    }
  })
}

app.on('will-quit', () => {
  stopCodingProjectWatch()
  for (const entry of activeCodingProcesses.values()) {
    entry.killed = true
    killProcessTreeSync(entry.pid)
  }
  activeCodingProcesses.clear()
  killTrackedToolsServerSync()
  void mcpManager.stopAll()
  stopClaudeAgentBridge()
  stopOpenAiSubscriptionBridge()
  globalShortcut.unregisterAll()
})

app.whenReady().then(() => {
  void ensureToolsServerRunning()
  startClaudeAgentBridge()
  startOpenAiSubscriptionBridge()
  void pruneChatAttachments()
  createWindow()
  createTray()
})

app.on('window-all-closed', () => {
  // On macOS, don't quit when all windows closed (menu bar app style)
  if (process.platform !== 'darwin') {
    // Don't quit, stay in tray
  }
})

app.on('second-instance', () => {
  if (win) {
    // Focus on the main window if the user tried to open another
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
})

app.on('activate', () => {
  const allWindows = BrowserWindow.getAllWindows()
  if (allWindows.length) {
    allWindows[0].focus()
  } else {
    createWindow()
  }
})

// Handle before-quit to set isQuitting flag
app.on('before-quit', () => {
  isQuitting = true
  void mcpManager.stopAll()
  void controlServer?.stop()
})

ipcMain.handle('voidcast:web-search', async (_evt, query: string) => {
  try {
    const q = String(query ?? '').trim()
    if (!q) return { ok: false, text: 'Empty query' }
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`
    // Hard cap so this IPC fallback can never hang the main process forever.
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
    if (!res.ok) return { ok: false, text: `HTTP ${res.status}` }
    const data = (await res.json()) as {
      AbstractText?: string
      AbstractURL?: string
      Answer?: string
      RelatedTopics?: { Text?: string }[]
    }
    const parts: string[] = []
    if (data.Answer) parts.push(data.Answer)
    if (data.AbstractText) parts.push(data.AbstractText)
    if (data.AbstractURL) parts.push(`Source: ${data.AbstractURL}`)
    const topics = (data.RelatedTopics ?? [])
      .slice(0, 5)
      .map((t) => t.Text)
      .filter(Boolean) as string[]
    if (topics.length) parts.push(`Related: ${topics.join('; ')}`)
    if (parts.length === 0) {
      // Report a failure, not a success: the renderer would otherwise hand this
      // placeholder to the model as if it were a real search result.
      return {
        ok: false,
        text: 'DuckDuckGo Instant Answer returned nothing (fallback path; the ddgs backend is unavailable).',
      }
    }
    return { ok: true, text: parts.join('\n\n') }
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError'
    return {
      ok: false,
      text: aborted ? 'Search fallback timed out' : e instanceof Error ? e.message : String(e),
    }
  }
})

ipcMain.handle(
  'voidcast:scrape-url',
  async (_evt, payload: { url?: string; max_chars?: number }) => {
    const url = String(payload?.url ?? '').trim()
    return scrapePublicUrlToText(url, payload?.max_chars)
  },
)

function sanitizeBaseName(input: string): string {
  const clean = input
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
  return clean || 'runware-image'
}

function extFromContentType(contentType: string): string {
  const ct = contentType.toLowerCase()
  if (ct.includes('image/png')) return '.png'
  if (ct.includes('image/webp')) return '.webp'
  if (ct.includes('image/gif')) return '.gif'
  if (ct.includes('image/bmp')) return '.bmp'
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return '.jpg'
  return '.jpg'
}

function extFromAudioContentType(contentType: string): string {
  const ct = contentType.toLowerCase()
  if (ct.includes('audio/mpeg') || ct.includes('audio/mp3')) return '.mp3'
  if (ct.includes('audio/wav') || ct.includes('audio/wave') || ct.includes('audio/x-wav'))
    return '.wav'
  if (ct.includes('audio/flac')) return '.flac'
  if (ct.includes('audio/ogg')) return '.ogg'
  return '.mp3'
}

async function nextAvailablePath(
  outputDir: string,
  baseName: string,
  ext: string,
): Promise<string> {
  for (let i = 0; i < 500; i++) {
    const suffix = i === 0 ? '' : `-${i + 1}`
    const candidate = path.join(outputDir, `${baseName}${suffix}${ext}`)
    try {
      await stat(candidate)
      continue
    } catch {
      return candidate
    }
  }
  return path.join(outputDir, `${baseName}-${Date.now()}${ext}`)
}

ipcMain.handle(
  'voidcast:save-image-from-url',
  async (
    _evt,
    payload: {
      imageUrl?: string
      outputDir?: string
      filename?: string
    },
  ) => {
    try {
      const imageUrl = String(payload?.imageUrl ?? '').trim()
      const outputDir =
        String(payload?.outputDir ?? '').trim() ||
        path.join(app.getPath('userData'), 'generated-images')
      if (!imageUrl) return { ok: false, text: 'Missing imageUrl' }
      await mkdir(outputDir, { recursive: true })

      let bytes: Buffer
      let contentType = 'image/png'
      if (imageUrl.startsWith('data:image/')) {
        const commaIdx = imageUrl.indexOf(',')
        if (commaIdx < 0) return { ok: false, text: 'Invalid data URL for image' }
        const header = imageUrl.slice(0, commaIdx)
        const encoded = imageUrl.slice(commaIdx + 1)
        const mimeMatch = /^data:(image\/[a-zA-Z0-9.+-]+)/.exec(header)
        if (mimeMatch?.[1]) contentType = mimeMatch[1]
        bytes = Buffer.from(encoded, 'base64')
        if (!bytes.length) return { ok: false, text: 'Empty image data URL' }
      } else {
        const res = await fetch(imageUrl)
        if (!res.ok) {
          return { ok: false, text: `Image download failed: HTTP ${res.status}` }
        }
        const ab = await res.arrayBuffer()
        bytes = Buffer.from(ab)
        contentType = res.headers.get('content-type') || 'image/jpeg'
      }

      const urlName = (() => {
        if (imageUrl.startsWith('data:')) return ''
        try {
          const p = new URL(imageUrl).pathname
          return path.basename(p) || ''
        } catch {
          return ''
        }
      })()
      const inputBase = String(payload?.filename ?? '').trim()
      const fallbackBase = `voidcast-image-${new Date().toISOString().replace(/[:.]/g, '-')}`
      const chosenBase = sanitizeBaseName(
        inputBase || path.basename(urlName, path.extname(urlName)) || fallbackBase,
      )
      const ext = path.extname(urlName) || extFromContentType(contentType)
      const outPath = await nextAvailablePath(outputDir, chosenBase, ext)

      await writeFile(outPath, bytes)
      return { ok: true, text: `Saved image: ${outPath}` }
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:save-audio-from-url',
  async (
    _evt,
    payload: {
      audioUrl?: string
      outputDir?: string
      filename?: string
    },
  ) => {
    try {
      const audioUrl = String(payload?.audioUrl ?? '').trim()
      const outputDir = String(payload?.outputDir ?? '').trim()
      if (!audioUrl) return { ok: false, text: 'Missing audioUrl' }
      if (!outputDir) return { ok: false, text: 'Missing outputDir' }
      await mkdir(outputDir, { recursive: true })

      const res = await fetch(audioUrl)
      if (!res.ok) {
        return { ok: false, text: `Audio download failed: HTTP ${res.status}` }
      }
      const ab = await res.arrayBuffer()
      const contentType = res.headers.get('content-type') || 'audio/mpeg'

      const urlName = (() => {
        try {
          const p = new URL(audioUrl).pathname
          return path.basename(p) || ''
        } catch {
          return ''
        }
      })()
      const inputBase = String(payload?.filename ?? '').trim()
      const fallbackBase = `runware-audio-${new Date().toISOString().replace(/[:.]/g, '-')}`
      const chosenBase = sanitizeBaseName(
        inputBase || path.basename(urlName, path.extname(urlName)) || fallbackBase,
      )
      const ext = path.extname(urlName) || extFromAudioContentType(contentType)
      const outPath = await nextAvailablePath(outputDir, chosenBase, ext)

      await writeFile(outPath, Buffer.from(ab))
      return { ok: true, text: `Saved audio: ${outPath}` }
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:save-audio-bytes',
  async (
    _evt,
    payload: {
      bytes?: ArrayBuffer | Uint8Array | number[]
      mime?: string
      filename?: string
      /** App/generated folder when not writing into a coding project. */
      outputDir?: string
      /** Coding project root — required when relativePath is set. */
      projectPath?: string
      /** Project-relative destination (validated). */
      relativePath?: string
    },
  ) => {
    try {
      const rawBytes = payload?.bytes
      let bytes: Buffer
      if (rawBytes instanceof ArrayBuffer) {
        bytes = Buffer.from(rawBytes)
      } else if (ArrayBuffer.isView(rawBytes)) {
        bytes = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
      } else if (Array.isArray(rawBytes)) {
        bytes = Buffer.from(rawBytes)
      } else {
        return { ok: false, text: 'Missing audio bytes' }
      }
      if (!bytes.length) return { ok: false, text: 'Empty audio payload' }

      const mime = String(payload?.mime ?? '').trim() || 'audio/mpeg'
      const projectPath = String(payload?.projectPath ?? '').trim()
      const relativePath = String(payload?.relativePath ?? '').trim()
      const outputDirRaw = String(payload?.outputDir ?? '').trim()
      const filenameHint = String(payload?.filename ?? '').trim()

      let outPath: string
      let relativeOut = ''

      if (relativePath) {
        if (!projectPath) {
          return { ok: false, text: 'projectPath is required when relativePath is set' }
        }
        const validated = validateProjectRelativeAudioPath(relativePath, { mime })
        if (!validated.ok) return { ok: false, text: validated.error }
        const root = path.resolve(projectPath)
        try {
          const rootStat = await stat(root)
          if (!rootStat.isDirectory()) {
            return { ok: false, text: 'Coding project path is not a directory.' }
          }
        } catch {
          return { ok: false, text: 'Coding project path does not exist.' }
        }
        const absCandidate = path.resolve(root, validated.relativePath)
        if (!isPathInsideRoot(root, absCandidate)) {
          return { ok: false, text: 'Path escapes project root.' }
        }
        await mkdir(path.dirname(absCandidate), { recursive: true })
        const parent = path.dirname(absCandidate)
        if (!isPathInsideRoot(root, parent) && path.resolve(parent) !== root) {
          return { ok: false, text: 'Path escapes project root after mkdir.' }
        }
        const base = path.basename(absCandidate, path.extname(absCandidate))
        const ext = path.extname(absCandidate) || validated.ext
        outPath = await nextAvailablePath(parent, base, ext)
        if (!isPathInsideRoot(root, outPath)) {
          return { ok: false, text: 'Resolved output path escapes project root.' }
        }
        relativeOut = path.relative(root, outPath).split(path.sep).join('/')
      } else {
        const outputDir = outputDirRaw || path.join(app.getPath('userData'), 'generated-audio')
        await mkdir(outputDir, { recursive: true })
        const ext = extensionFromAudioMime(mime)
        const base = sanitizeAudioBaseName(
          filenameHint || `voidcast-tts-${new Date().toISOString().replace(/[:.]/g, '-')}`,
        )
        outPath = await nextAvailablePath(outputDir, base, ext)
      }

      await writeFile(outPath, bytes)
      const text = relativeOut
        ? `Saved audio: ${outPath}\naudio_rel_path: ${relativeOut}`
        : `Saved audio: ${outPath}`
      return { ok: true, text, path: outPath, relativePath: relativeOut || undefined }
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:read-audio-file',
  async (_evt, payload: { path?: string; maxBytes?: number }) => {
    try {
      const filePath = String(payload?.path ?? '').trim()
      if (!filePath) return { ok: false, error: 'Missing path' }
      const abs = path.resolve(filePath)
      // Checked before reading: the whole file crosses IPC as base64.
      const maxBytes = Number(payload?.maxBytes) || 0
      if (maxBytes > 0) {
        const st = await stat(abs)
        if (!st.isFile()) return { ok: false, error: 'Not a file' }
        if (st.size > maxBytes) {
          const mb = (n: number) => (n / (1024 * 1024)).toFixed(1)
          return {
            ok: false,
            error: `File is ${mb(st.size)} MB; the limit is ${mb(maxBytes)} MB`,
          }
        }
      }
      const bytes = await readFile(abs)
      const ext = path.extname(abs).toLowerCase()
      const mime =
        ext === '.wav'
          ? 'audio/wav'
          : ext === '.flac'
            ? 'audio/flac'
            : ext === '.ogg'
              ? 'audio/ogg'
              : ext === '.m4a'
                ? 'audio/mp4'
                : 'audio/mpeg'
      return {
        ok: true,
        file: {
          base64: bytes.toString('base64'),
          mime,
          name: path.basename(abs),
          path: abs,
        },
      }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:runware-proxy',
  async (
    _evt,
    payload: {
      api_base_url?: string
      api_key?: string
      tasks?: unknown[]
    },
  ) => {
    try {
      const base = String(payload?.api_base_url ?? '')
        .trim()
        .replace(/\/+$/, '')
      const key = String(payload?.api_key ?? '').trim()
      const tasks = Array.isArray(payload?.tasks) ? payload.tasks : []
      if (!base) return { ok: false, detail: 'api_base_url is required' }
      if (!base.startsWith('https://')) {
        return { ok: false, detail: 'Runware base URL must use https://' }
      }
      if (!key) return { ok: false, detail: 'api_key is required' }
      if (tasks.length === 0) return { ok: false, detail: 'tasks must not be empty' }

      const res = await fetch(base, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(tasks),
      })
      const data = (await res.json().catch(() => ({}))) as {
        errors?: Array<{ message?: string }>
        message?: string
        error?: string
      }
      if (!res.ok) {
        const detail =
          data?.errors?.[0]?.message || data?.message || data?.error || `Runware HTTP ${res.status}`
        return { ok: false, detail }
      }
      return { ok: true, data }
    } catch (e) {
      return {
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      }
    }
  },
)

ipcMain.handle(
  'voidcast:llm-chat-proxy',
  async (
    _evt,
    payload: {
      api_base_url?: string
      api_key?: string
      body?: unknown
    },
  ) => {
    try {
      const base = String(payload?.api_base_url ?? '')
        .trim()
        .replace(/\/+$/, '')
      const key = String(payload?.api_key ?? '').trim()
      if (!base) return { ok: false, detail: 'api_base_url is required' }
      if (!base.startsWith('https://')) {
        return { ok: false, detail: 'LLM base URL must use https://' }
      }
      if (!key) return { ok: false, detail: 'api_key is required' }
      const reqBody = payload?.body ?? {}
      const requestUrl = `${base}/chat/completions`
      const res = await fetch(requestUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(reqBody),
      })
      const raw = await res.text().catch(() => '')
      let data = {} as {
        error?: { message?: string } | string
        message?: string
      }
      try {
        data = raw ? (JSON.parse(raw) as typeof data) : {}
      } catch {
        data = {}
      }
      if (!res.ok) {
        const model =
          reqBody && typeof reqBody === 'object' && 'model' in reqBody
            ? String((reqBody as { model?: unknown }).model ?? '')
            : ''
        const detail =
          (typeof data.error === 'string' ? data.error : data.error?.message) ||
          data.message ||
          raw ||
          `LLM HTTP ${res.status}`
        const modelSuffix = model ? ` [model=${model}]` : ''
        const urlSuffix = ` [url=${requestUrl}]`
        const normalizedDetail =
          detail.startsWith('LLM HTTP ') || detail.startsWith('HTTP ')
            ? detail
            : `HTTP ${res.status}: ${detail}`
        return {
          ok: false,
          detail: `${normalizedDetail}${modelSuffix}${urlSuffix}`,
          status: res.status,
        }
      }
      return { ok: true, data, status: res.status }
    } catch (e) {
      return {
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      }
    }
  },
)

// Per-round agent log for development, on only with VOIDCAST_AGENT_DEBUG=1: tool results can
// hold secrets from the user's files. Lives outside the project so the agent never sees it.
const AGENT_DEBUG_DIR = path.join(os.homedir(), '.voidcast', 'agent-debug')
const AGENT_DEBUG_ENABLED = /^(1|true|yes|on)$/i.test(
  process.env.VOIDCAST_AGENT_DEBUG?.trim() ?? '',
)
ipcMain.on('voidcast:agent-debug-enabled-sync', (event) => {
  event.returnValue = AGENT_DEBUG_ENABLED
})
ipcMain.handle(
  'voidcast:agent-debug-append',
  async (_evt, payload: { file?: unknown; lines?: unknown }) => {
    if (!AGENT_DEBUG_ENABLED) return { ok: false as const, error: 'agent debug log is off' }
    const file = typeof payload?.file === 'string' ? payload.file : ''
    const lines = Array.isArray(payload?.lines)
      ? payload.lines.filter((l): l is string => typeof l === 'string')
      : []
    if (!/^[\w.-]{1,120}\.jsonl$/.test(file) || lines.length === 0) {
      return { ok: false as const, error: 'invalid file name or empty batch' }
    }
    try {
      await mkdir(AGENT_DEBUG_DIR, { recursive: true })
      await appendFile(path.join(AGENT_DEBUG_DIR, file), `${lines.join('\n')}\n`, 'utf8')
      return { ok: true as const, path: path.join(AGENT_DEBUG_DIR, file) }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle('voidcast:pick-directory', async () => {
  const opts: OpenDialogOptions = {
    title: 'Choose folder for PDFs',
    properties: ['openDirectory'],
  }
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (result.canceled || !result.filePaths?.[0]) {
    return { ok: false as const }
  }
  return { ok: true as const, path: result.filePaths[0] }
})

function resolveInsideProject(projectPath: string, inputPath: string): string {
  const root = path.resolve(projectPath)
  const requested = inputPath.trim() ? inputPath.trim() : '.'
  const abs = path.resolve(root, requested)
  const rel = path.relative(root, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path escapes project root.')
  }
  return abs
}

const CODING_SOURCE_EXTENSIONS = [
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'md',
  'mdx',
  'txt',
  'py',
  'java',
  'cs',
  'css',
  'scss',
  'html',
  'htm',
  'yml',
  'yaml',
  'rs',
  'go',
  'vue',
  'svelte',
  'kt',
  'kts',
  'toml',
  'sh',
  'bash',
] as const

const CODING_SOURCE_FILE_RE = new RegExp(`\\.(${CODING_SOURCE_EXTENSIONS.join('|')})$`, 'i')

const CODING_READ_SOFT_CHAR_LIMIT = 220_000

const MAX_GIT_OUTPUT_CHARS = 450_000
const GIT_COMMAND_TIMEOUT_MS = 25_000

function truncateGitOutput(text: string): string {
  if (text.length <= MAX_GIT_OUTPUT_CHARS) return text
  return `${text.slice(0, MAX_GIT_OUTPUT_CHARS)}\n\n… [output truncated to ${MAX_GIT_OUTPUT_CHARS} characters]`
}

function runGitCapture(
  cwd: string,
  args: string[],
  timeoutMs = GIT_COMMAND_TIMEOUT_MS,
): Promise<CapturedCommandResult> {
  return captureSpawnCommand({
    command: 'git',
    args,
    cwd,
    timeoutMs,
    timeoutLabel: 'Git command',
    notFoundMessage: 'Git executable not found on PATH.',
  })
}

const RIPGREP_TIMEOUT_MS = 90_000
const CODING_BINARY_SCAN_BYTES = 65_536

// asarUnpack ships the real binary in `app.asar.unpacked`, but @vscode/ripgrep resolves the
// packed path inside `app.asar` — and spawn() cannot execute from inside the archive (ENOTDIR).
// Anchor on the path segment only: replace('app.asar', …) would also rewrite an earlier,
// unrelated occurrence (e.g. a checkout folder literally named `app.asar`).
const bundledRgPath = rawBundledRgPath?.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')

let cachedRipgrepCommand: string | undefined

/** Only candidates that can actually be executed count — existsSync() lies inside app.asar. */
function canExecute(cmd: string): boolean {
  try {
    return spawnSync(cmd, ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0
  } catch {
    return false
  }
}

/** optional VOIDCAST_RG_PATH → bundled @vscode/ripgrep → system `rg` on PATH. */
function resolveRipgrepCommand(): string {
  if (cachedRipgrepCommand) return cachedRipgrepCommand

  const envPath = process.env.VOIDCAST_RG_PATH?.trim()
  const candidates = [envPath, bundledRgPath, 'rg'].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0,
  )

  for (const candidate of candidates) {
    if (canExecute(candidate)) {
      cachedRipgrepCommand = candidate
      return candidate
    }
    // A silent fallback hides a misconfigured VOIDCAST_RG_PATH or a broken bundle.
    console.warn(`[ripgrep] not executable, trying next candidate: ${candidate}`)
  }

  console.warn('[ripgrep] no executable ripgrep found, search will report no results')
  cachedRipgrepCommand = 'rg'
  return 'rg'
}

const RIPGREP_EXCLUDE_GLOBS = CODING_RIPGREP_EXCLUDE_GLOBS

function runRipgrepCapture(
  cwd: string,
  args: string[],
  timeoutMs = RIPGREP_TIMEOUT_MS,
): Promise<CapturedCommandResult> {
  return captureSpawnCommand({
    command: resolveRipgrepCommand(),
    args,
    cwd,
    timeoutMs,
    timeoutLabel: 'ripgrep',
    notFoundMessage: 'ENOENT',
  })
}

/**
 * @returns `null` if ripgrep is missing or failed; empty array = no matches.
 */
async function searchProjectWithRipgrep(
  projectRoot: string,
  searchRoot: string,
  query: string,
  maxMatches: number,
  options: { regex?: boolean; glob?: CodingSearchGlob | null } = {},
): Promise<CodingSearchRawMatch[] | null> {
  // Align with searchProjectFilesWalk: do not use ignore files (.gitignore, .ignore, …), and
  // include hidden paths. Walk only skips named dirs (shouldSkipCodingProjectDir) + globs below.
  // Bound the collection: giant files and long minified lines are noise the ranker drops anyway.
  const args: string[] = [
    '--json',
    '-i',
    ...(options.regex ? [] : ['-F']),
    '--no-ignore',
    '--hidden',
    '--max-filesize=2M',
    '--max-columns=400',
    '-m',
    '50',
  ]
  // A positive glob replaces the source-extension whitelist: ripgrep ORs positive globs, so
  // keeping both would let every source file through. A negative glob narrows it instead.
  const glob = options.glob
  if (!glob || glob.negated) {
    for (const ext of CODING_SOURCE_EXTENSIONS) {
      args.push('-g', `*.${ext}`)
    }
  }
  if (glob) args.push('--iglob', `${glob.negated ? '!' : ''}${glob.pattern}`)
  for (const g of RIPGREP_EXCLUDE_GLOBS) {
    args.push('--glob', g)
  }
  // Run from the project root with the prefix as the search path so reported paths stay
  // project-relative: buildSearchBlocks and read_file resolve them against the root, and a
  // subfolder search used to emit prefix-relative paths that resolved to nothing.
  const relSearchRoot = path.relative(projectRoot, searchRoot).replace(/\\/g, '/')
  // A plain query also matches its snake/kebab/compact spellings, one -e per pattern. -e takes
  // its value verbatim, so a query like `-m` or `--files` is searched for, not obeyed; the `--`
  // then ends flag parsing before the path.
  const patterns = options.regex ? [query] : buildLiteralSearchPatterns(query)
  for (const pattern of patterns) args.push('-e', pattern)
  args.push('--', relSearchRoot || '.')
  const r = await runRipgrepCapture(projectRoot, args)
  if (!r.ok) return null
  if (r.code !== 0 && r.code !== 1) return null
  const matches: CodingSearchRawMatch[] = []
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim() || matches.length >= maxMatches) break
    let msg: {
      type?: string
      data?: { path?: { text?: string }; lines?: { text?: string }; line_number?: number }
    }
    try {
      msg = JSON.parse(line) as typeof msg
    } catch {
      continue
    }
    if (msg.type !== 'match' || !msg.data) continue
    const rel = (msg.data.path?.text ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
    const lineNum = msg.data.line_number ?? 0
    const lineText = (msg.data.lines?.text ?? '').split(/\r?\n/)[0] ?? ''
    matches.push({
      path: rel,
      line: lineNum,
      text: lineText.trim().slice(0, CODING_SEARCH_LINE_TEXT_MAX),
    })
  }
  return matches
}

async function searchProjectFilesWalk(
  projectRoot: string,
  searchRoot: string,
  query: string,
  maxMatches: number,
  options: { regex?: RegExp | null; glob?: CodingSearchGlob | null } = {},
): Promise<CodingSearchRawMatch[]> {
  const needles = buildLiteralSearchPatterns(query).map((pattern) => pattern.toLowerCase())
  const re = options.regex
  const lineMatches = re
    ? (line: string) => re.test(line)
    : (line: string) => {
        const lower = line.toLowerCase()
        return needles.some((needle) => lower.includes(needle))
      }
  const glob = options.glob
  const results: CodingSearchRawMatch[] = []
  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (results.length >= maxMatches) return
      if (entry.isDirectory()) {
        if (shouldSkipCodingProjectDir(entry.name)) continue
        await visit(path.join(dir, entry.name))
        continue
      }
      const full = path.join(dir, entry.name)
      const rel = path.relative(projectRoot, full).replace(/\\/g, '/')
      if ((!glob || glob.negated) && !CODING_SOURCE_FILE_RE.test(rel)) continue
      if (glob && !matchesCodingSearchGlob(rel, glob)) continue
      const content = await readFile(full, 'utf8').catch(() => '')
      if (!content) continue
      const lines = content.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (results.length >= maxMatches) return
        if (lineMatches(lines[i])) {
          results.push({
            path: rel,
            line: i + 1,
            text: lines[i].trim().slice(0, CODING_SEARCH_LINE_TEXT_MAX),
          })
        }
      }
    }
  }
  await visit(searchRoot)
  return results
}

async function buildSearchBlocks(
  projectRoot: string,
  ranked: ScoredSearchMatch[],
  contextLines: number,
): Promise<CodingSearchBlock[]> {
  const rangesByFile = mergeMatchRanges(ranked, contextLines)
  const blocks: CodingSearchBlock[] = []

  for (const [relPath, ranges] of rangesByFile) {
    let absFile: string
    try {
      absFile = resolveInsideProject(projectRoot, relPath)
    } catch {
      continue
    }
    const content = await readFile(absFile, 'utf8').catch(() => '')
    if (!content) continue
    const fileLines = content.split(/\r?\n/)

    for (const range of ranges) {
      const lines: CodingSearchBlockLine[] = []
      const end = Math.min(range.end, fileLines.length)
      for (let ln = range.start; ln <= end; ln++) {
        const raw = fileLines[ln - 1] ?? ''
        lines.push({
          line: ln,
          text: raw.trimEnd().slice(0, CODING_SEARCH_LINE_TEXT_MAX),
          isMatch: range.matchLines.has(ln),
        })
      }
      if (lines.length > 0) {
        blocks.push({
          path: relPath,
          startLine: range.start,
          endLine: end,
          lines,
        })
      }
    }
  }

  blocks.sort((a, b) => a.path.localeCompare(b.path) || a.startLine - b.startLine)
  return blocks
}

async function processCodingSearch(
  projectPath: string,
  searchRoot: string,
  query: string,
  recentFiles: string[] = [],
  options: CodingSearchOptions & { compiledGlob?: CodingSearchGlob | null } = {},
): Promise<CodingSearchProcessedResult> {
  const glob = options.compiledGlob ?? null
  let raw = await searchProjectWithRipgrep(
    projectPath,
    searchRoot,
    query,
    CODING_SEARCH_INTERNAL_MAX,
    { regex: options.regex, glob },
  )
  if (raw === null) {
    // Also the path for JS-only regex syntax ripgrep rejects (lookaround, backreferences).
    const regex = options.regex ? new RegExp(query, 'i') : null
    raw = await searchProjectFilesWalk(projectPath, searchRoot, query, CODING_SEARCH_INTERNAL_MAX, {
      regex,
      glob,
    })
  }
  // Collector-level cap — check before artifact filtering shrinks the count below it.
  const truncatedCollection = raw.length >= CODING_SEARCH_INTERNAL_MAX
  raw = filterCodingSearchMatches(raw)

  const fileMatchCounts = countMatchesByFile(raw)
  const meta = {
    query,
    regex: options.regex || undefined,
    glob: options.glob || undefined,
    filesOnly: options.filesOnly || undefined,
    totalRawMatches: raw.length,
    totalFiles: fileMatchCounts.size,
    truncatedCollection,
    fileMatchCounts: Object.fromEntries(fileMatchCounts),
  }
  if (options.filesOnly) return { ...meta, blocks: [] }

  const ranked = rankSearchMatches(raw, query, {
    recentFiles,
    maxPerFile: CODING_SEARCH_MAX_PER_FILE,
    maxBlocks: CODING_SEARCH_MAX_BLOCKS,
  })
  const blocks = await buildSearchBlocks(projectPath, ranked, CODING_SEARCH_CONTEXT_LINES)

  return { ...meta, blocks }
}

function fileLooksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, CODING_BINARY_SCAN_BYTES)
  for (let i = 0; i < n; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

ipcMain.handle('voidcast:coding-pick-directory', async () => {
  const opts: OpenDialogOptions = {
    title: 'Choose coding project folder',
    properties: ['openDirectory'],
  }
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (result.canceled || !result.filePaths?.[0]) return { ok: false as const }
  return { ok: true as const, path: result.filePaths[0] }
})

// Built-in Voidcast browser (coding panel WEB view) — driven by agent browser_* tools
// through in-process CDP. The window getter keeps registration independent of createWindow timing.
registerBrowserIpc(() => win)

// API keys live encrypted outside localStorage. Sync IPC because the renderer loads settings
// synchronously at startup.
const secretStore = createSecretStore(path.join(app.getPath('userData'), 'secrets.json'), {
  // Linux without a keyring falls back to a hardcoded password; that is not encryption, so
  // the renderer keeps its old storage there instead of pretending.
  isAvailable: () =>
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (cipher) => safeStorage.decryptString(cipher),
})
ipcMain.on('voidcast:secrets-get-sync', (evt) => {
  evt.returnValue = secretStore.available() ? secretStore.getAll() : null
})
ipcMain.on('voidcast:secrets-set-sync', (evt, secrets: Record<string, string>) => {
  evt.returnValue = secretStore.setAll(secrets && typeof secrets === 'object' ? secrets : {})
})

/** Live disk watch → renderer refreshes file tree / git colors when Explorer (etc.) mutates the project. */
let codingProjectWatcher: FSWatcher | null = null
let codingWatchProjectRoot = ''
let codingFsChangeTimer: ReturnType<typeof setTimeout> | null = null
let codingGitHistoryChanged = false
const CODING_FS_CHANGE_DEBOUNCE_MS = 350

function stopCodingProjectWatch(): void {
  codingGitHistoryChanged = false
  if (codingFsChangeTimer) {
    clearTimeout(codingFsChangeTimer)
    codingFsChangeTimer = null
  }
  if (codingProjectWatcher) {
    try {
      codingProjectWatcher.close()
    } catch {
      /* already closed */
    }
    codingProjectWatcher = null
  }
  codingWatchProjectRoot = ''
}

function emitCodingFsChange(gitHistoryChanged: boolean): void {
  if (!win || win.isDestroyed()) return
  win.webContents.send('voidcast:coding-fs-change', gitHistoryChanged)
}

function scheduleCodingFsChange(gitHistoryChanged: boolean): void {
  codingGitHistoryChanged ||= gitHistoryChanged
  if (codingFsChangeTimer) clearTimeout(codingFsChangeTimer)
  codingFsChangeTimer = setTimeout(() => {
    codingFsChangeTimer = null
    emitCodingFsChange(codingGitHistoryChanged)
    codingGitHistoryChanged = false
  }, CODING_FS_CHANGE_DEBOUNCE_MS)
}

function shouldIgnoreCodingWatchPath(relPath: string | null | undefined): boolean {
  if (!relPath) return false
  const normalized = relPath.replace(/\\/g, '/')
  if (isCodingGitStatePath(normalized)) return false
  // Ignore noise under heavy/generated folders; still notify for other project paths.
  return isCodingGeneratedArtifactPath(normalized)
}

function startCodingProjectWatch(projectPath: string): { ok: true } | { ok: false; error: string } {
  const root = path.resolve(projectPath.trim())
  if (!root || !existsSync(root)) {
    stopCodingProjectWatch()
    return { ok: false as const, error: 'Coding project path does not exist.' }
  }
  if (codingWatchProjectRoot === root && codingProjectWatcher) {
    return { ok: true as const }
  }
  stopCodingProjectWatch()
  try {
    codingProjectWatcher = watch(root, { recursive: true }, (eventType, filename) => {
      const relativePath = filename?.toString()
      if (shouldIgnoreCodingWatchPath(relativePath)) return
      const gitHistoryChanged =
        relativePath != null &&
        isCodingGitHistoryPath(relativePath) &&
        (relativePath.toLowerCase() !== '.git' || eventType === 'rename')
      scheduleCodingFsChange(gitHistoryChanged)
    })
    codingProjectWatcher.on('error', () => {
      // Broken watcher (deleted project root, etc.) — tear down; renderer may re-subscribe.
      stopCodingProjectWatch()
    })
    codingWatchProjectRoot = root
    return { ok: true as const }
  } catch (e) {
    stopCodingProjectWatch()
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}

ipcMain.handle(
  'voidcast:coding-watch-project',
  async (_evt, payload: { projectPath?: string | null }) => {
    const projectPath = String(payload?.projectPath ?? '').trim()
    if (!projectPath) {
      stopCodingProjectWatch()
      return { ok: true as const }
    }
    return startCodingProjectWatch(projectPath)
  },
)

ipcMain.handle(
  'voidcast:coding-list-directory',
  async (_evt, payload: { projectPath?: string; path?: string; includeIgnored?: boolean }) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      if (!projectPath) return { ok: false as const, error: 'Missing coding project path.' }
      const absDir = resolveInsideProject(projectPath, String(payload?.path ?? ''))
      const includeIgnored = payload?.includeIgnored === true
      const entries = await readdir(absDir, { withFileTypes: true })
      const mapped = await Promise.all(
        entries
          .filter((e) => {
            if (e.isDirectory() && e.name === '.git') return false
            if (!includeIgnored && e.isDirectory() && shouldSkipCodingProjectDir(e.name))
              return false
            return true
          })
          .map(async (entry) => {
            const fullPath = path.join(absDir, entry.name)
            const st = await stat(fullPath).catch(() => null)
            return {
              name: entry.name,
              path: path.relative(projectPath, fullPath).replace(/\\/g, '/'),
              type: entry.isDirectory() ? ('directory' as const) : ('file' as const),
              size: entry.isDirectory() ? undefined : st?.size,
            }
          }),
      )
      mapped.sort((a, b) =>
        a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1,
      )
      return { ok: true as const, entries: mapped }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:coding-delete-path',
  async (_evt, payload: { projectPath?: string; path?: string; permanent?: boolean }) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      const relPath = String(payload?.path ?? '').trim()
      if (!projectPath || !relPath) {
        return { ok: false as const, error: 'Missing projectPath or path.' }
      }
      const absPath = resolveInsideProject(projectPath, relPath)
      if (path.resolve(absPath) === path.resolve(projectPath)) {
        return { ok: false as const, error: 'Refusing to delete the project folder itself.' }
      }
      // Folders are supported too: trashItem moves a whole directory (contents
      // included) to the Recycle Bin, while a permanent delete needs a recursive
      // remove because unlink fails on a directory with EISDIR.
      const isDir = (await stat(absPath)).isDirectory()
      if (payload?.permanent === true) {
        // Shift-click: no Recycle Bin copy.
        await rm(absPath, { recursive: isDir, force: true })
      } else {
        // Reversible: the OS moves it to the Recycle Bin / trash (folder + contents).
        await shell.trashItem(absPath)
      }
      return { ok: true as const }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:coding-read-file',
  async (
    _evt,
    payload: {
      projectPath?: string
      path?: string
      startLine?: number
      endLine?: number
      maxChars?: number
      allowLargeRead?: boolean
    },
  ) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      const filePath = String(payload?.path ?? '').trim()
      if (!projectPath || !filePath) {
        return { ok: false as const, error: 'Missing projectPath or path.' }
      }
      const absFile = resolveInsideProject(projectPath, filePath)
      const buf = await readFile(absFile)
      if (fileLooksBinary(buf)) {
        return {
          ok: false as const,
          error:
            'File appears to be binary (e.g. contains null bytes in the first portion scanned); text read skipped.',
        }
      }
      const content = buf.toString('utf8')
      const allowLarge = payload?.allowLargeRead === true
      const startLine =
        typeof payload?.startLine === 'number' && Number.isFinite(payload.startLine)
          ? Math.max(1, Math.floor(payload.startLine))
          : undefined
      const endLine =
        typeof payload?.endLine === 'number' && Number.isFinite(payload.endLine)
          ? Math.max(1, Math.floor(payload.endLine))
          : undefined
      const maxChars =
        typeof payload?.maxChars === 'number' && Number.isFinite(payload.maxChars)
          ? Math.min(500_000, Math.max(1, Math.floor(payload.maxChars)))
          : undefined

      const hasPartial = startLine !== undefined || endLine !== undefined || maxChars !== undefined

      if (!allowLarge && !hasPartial && content.length > CODING_READ_SOFT_CHAR_LIMIT) {
        return {
          ok: false as const,
          error: `File is too large to read at once (${content.length} chars; soft limit ${CODING_READ_SOFT_CHAR_LIMIT}). Use start_line/end_line (1-based) or max_chars, or read a smaller range.`,
        }
      }

      let out = content
      let lineRangeNote = ''

      if (startLine !== undefined || endLine !== undefined) {
        const lines = content.split(/\r?\n/)
        const total = lines.length
        const from = startLine !== undefined ? startLine - 1 : 0
        let to =
          endLine !== undefined
            ? endLine - 1
            : startLine !== undefined
              ? startLine - 1 + 399
              : total - 1
        if (endLine === undefined && startLine !== undefined) {
          to = Math.min(startLine - 1 + 399, total - 1)
        }
        const safeFrom = Math.max(0, Math.min(from, total > 0 ? total - 1 : 0))
        const safeTo = Math.max(safeFrom, Math.min(to, total > 0 ? total - 1 : 0))
        const slice = lines.slice(safeFrom, safeTo + 1)
        const numbered = slice.map((line, i) => {
          const n = safeFrom + i + 1
          return `${n}| ${line}`
        })
        out = numbered.join('\n')
        lineRangeNote = `\n(lines ${safeFrom + 1}-${safeTo + 1} of ${total})`
      }

      if (maxChars !== undefined && out.length > maxChars) {
        out = `${out.slice(0, maxChars)}\n\n… [truncated to ${maxChars} characters]${lineRangeNote}`
      } else if (lineRangeNote && !out.endsWith(lineRangeNote.trim())) {
        out = `${out}${lineRangeNote}`
      }

      const lineEndings = content.includes('\r\n') ? ('crlf' as const) : ('lf' as const)
      return { ok: true as const, content: out, lineEndings }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:coding-write-file',
  async (_evt, payload: { projectPath?: string; path?: string; content?: string }) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      const filePath = String(payload?.path ?? '').trim()
      if (!projectPath || !filePath) {
        return { ok: false as const, error: 'Missing projectPath or path.' }
      }
      const absFile = resolveInsideProject(projectPath, filePath)
      const content = String(payload?.content ?? '')
      await mkdir(path.dirname(absFile), { recursive: true })
      const tmpFile = `${absFile}.voidcast-tmp`
      try {
        await writeFile(tmpFile, content, 'utf8')
        await rename(tmpFile, absFile)
      } catch (e) {
        try {
          await unlink(tmpFile)
        } catch {
          // ignore cleanup errors
        }
        throw e
      }
      return { ok: true as const, path: filePath.replace(/\\/g, '/') }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:coding-search-files',
  async (
    _evt,
    payload: {
      projectPath?: string
      query?: string
      pathPrefix?: string
      recentFiles?: string[]
      regex?: boolean
      glob?: string
      filesOnly?: boolean
    },
  ) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      const query = String(payload?.query ?? '').trim()
      if (!projectPath || !query) {
        return { ok: false as const, error: 'Missing projectPath or query.' }
      }
      const root = path.resolve(projectPath)
      const prefix = String(payload?.pathPrefix ?? '').trim()
      let searchRoot = prefix ? resolveInsideProject(projectPath, prefix) : root
      if (prefix) {
        const prefixStat = await stat(searchRoot).catch(() => null)
        if (!prefixStat) return { ok: false as const, error: `path_prefix not found: ${prefix}` }
        // A file path_prefix (common agent shorthand) searches that file's folder.
        if (prefixStat.isFile()) searchRoot = path.dirname(searchRoot)
      }
      const recentFiles = Array.isArray(payload?.recentFiles)
        ? payload.recentFiles.filter((x): x is string => typeof x === 'string')
        : []
      const regex = payload?.regex === true
      if (regex) {
        try {
          new RegExp(query, 'i')
        } catch (e) {
          return {
            ok: false as const,
            error: `Invalid regex: ${e instanceof Error ? e.message : String(e)}`,
          }
        }
      }
      const globText = String(payload?.glob ?? '').trim()
      const compiledGlob = globText ? compileCodingSearchGlob(globText) : null
      if (globText && !compiledGlob) {
        return { ok: false as const, error: `Invalid glob: ${globText}` }
      }
      const result = await processCodingSearch(projectPath, searchRoot, query, recentFiles, {
        regex,
        glob: globText || undefined,
        filesOnly: payload?.filesOnly === true,
        compiledGlob,
      })
      return { ok: true as const, result }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:coding-glob-files',
  async (
    _evt,
    payload: {
      projectPath?: string
      pathPrefix?: string
      extensions?: string[]
      maxResults?: number
    },
  ) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      if (!projectPath) return { ok: false as const, error: 'Missing projectPath.' }
      const root = path.resolve(projectPath)
      const prefix = String(payload?.pathPrefix ?? '').trim()
      const walkRoot = prefix ? resolveInsideProject(projectPath, prefix) : root
      const rawExt = Array.isArray(payload?.extensions) ? payload.extensions : []
      const extensions = rawExt
        .map((e) => String(e).trim().replace(/^\./, '').toLowerCase())
        .filter(Boolean)
      const useExt = extensions.length > 0 ? extensions : [...CODING_SOURCE_EXTENSIONS]
      const maxRaw = Number(payload?.maxResults)
      const maxResults = Number.isFinite(maxRaw)
        ? Math.min(500, Math.max(1, Math.floor(maxRaw)))
        : 150

      const paths: string[] = []
      const visit = async (dir: string): Promise<void> => {
        if (paths.length >= maxResults) return
        const entries = await readdir(dir, { withFileTypes: true })
        for (const entry of entries) {
          if (paths.length >= maxResults) return
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) {
            if (shouldSkipCodingProjectDir(entry.name)) continue
            await visit(full)
            continue
          }
          const rel = path.relative(root, full).replace(/\\/g, '/')
          const dot = rel.lastIndexOf('.')
          const ext = dot >= 0 ? rel.slice(dot + 1).toLowerCase() : ''
          if (!useExt.includes(ext)) continue
          paths.push(rel)
        }
      }
      await visit(walkRoot)
      return { ok: true as const, paths }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:coding-find-symbols',
  async (
    _evt,
    payload: {
      projectPath: string
      path: string
      query?: string
      maxSymbols?: number
    },
  ) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      const filePath = String(payload?.path ?? '').trim()
      if (!projectPath || !filePath) {
        return { ok: false as const, error: 'Missing projectPath or path.' }
      }
      const absFile = resolveInsideProject(projectPath, filePath)
      const relPath = path.relative(projectPath, absFile).replace(/\\/g, '/')
      const lang = detectLanguageFromExt(relPath)
      if (!lang) {
        return {
          ok: false as const,
          error: `Unsupported file type for symbol extraction: ${relPath}. Supported: .ts/.tsx/.js/.jsx/.mjs/.cjs/.py/.go/.rs/.md/.mdx`,
        }
      }
      const buf = await readFile(absFile)
      if (fileLooksBinary(buf)) {
        return {
          ok: false as const,
          error:
            'File appears to be binary (e.g. contains null bytes in the first portion scanned); text read skipped.',
        }
      }
      const fullContent = buf.toString('utf8')
      const totalLines = fullContent.split(/\r?\n/).length
      const maxSymbols =
        typeof payload?.maxSymbols === 'number' && Number.isFinite(payload.maxSymbols)
          ? Math.max(1, Math.floor(payload.maxSymbols))
          : 400
      const query =
        typeof payload?.query === 'string' && payload.query.trim()
          ? payload.query.trim()
          : undefined
      // For very large files, extract from a truncated prefix to bound regex cost;
      // the output is already capped by maxSymbols regardless.
      let content = fullContent
      let truncatedNote = ''
      if (fullContent.length > CODING_READ_SOFT_CHAR_LIMIT) {
        content = fullContent.slice(0, CODING_READ_SOFT_CHAR_LIMIT)
        truncatedNote = ` (symbols from first ${CODING_READ_SOFT_CHAR_LIMIT} chars; file truncated)`
      }
      // Filter by query during scan, then cap — so late matches aren't dropped by an early cap.
      const symbols = extractSymbols(content, lang, maxSymbols, query)
      return {
        ok: true as const,
        relPath: relPath + truncatedNote,
        symbols,
        fileLineCount: totalLines,
      }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:coding-git',
  async (
    _evt,
    payload: {
      projectPath?: string
      mode?:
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
      /** When discarding: also reset index to HEAD (`git restore --source=HEAD --staged --worktree`). */
      toHead?: boolean
      /** When committing: stage all changes first (`git add -A`), like VS Code Commit All. */
      commitAll?: boolean
      commitMessage?: string
      logMaxCount?: number
      logSkip?: number
      logPath?: string
      showRef?: string
      showPath?: string
      previousPath?: string
      /** stash push message / stash pop ref (stash@{n}). */
      stashMessage?: string
      stashRef?: string
      /** stash push: include untracked files (-u). */
      stashIncludeUntracked?: boolean
    },
  ) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      if (!projectPath) return { ok: false as const, error: 'Missing projectPath.' }
      const root = path.resolve(projectPath)
      const modeRaw = payload?.mode
      const mode:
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
        | 'stashPop' =
        modeRaw === 'diff' ||
        modeRaw === 'log' ||
        modeRaw === 'history' ||
        modeRaw === 'commitFiles' ||
        modeRaw === 'commitDiff' ||
        modeRaw === 'show' ||
        modeRaw === 'stage' ||
        modeRaw === 'unstage' ||
        modeRaw === 'commit' ||
        modeRaw === 'discard' ||
        modeRaw === 'discardAll' ||
        modeRaw === 'stashList' ||
        modeRaw === 'stashPush' ||
        modeRaw === 'stashPop'
          ? modeRaw
          : 'status'

      const inside = await runGitCapture(root, ['rev-parse', '--is-inside-work-tree'])
      if (!inside.ok) return { ok: false as const, error: inside.error }
      if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
        const hint = inside.stderr?.trim() || 'Not a git repository.'
        if (mode === 'history' && /not a git repository/i.test(hint)) {
          return { ok: true as const, text: '' }
        }
        return {
          ok: false as const,
          error: /not a git repository/i.test(hint) ? 'Not a git repository.' : hint,
        }
      }

      if (mode === 'commit') {
        const message = String(payload?.commitMessage ?? '').trim()
        if (!message) return { ok: false as const, error: 'Commit message is empty.' }
        if (message.length > 4000) {
          return { ok: false as const, error: 'Commit message too long (max 4000 chars).' }
        }
        const commitAll = payload?.commitAll === true
        if (commitAll) {
          const add = await runGitCapture(root, ['-c', 'core.quotepath=false', 'add', '-A'])
          if (!add.ok) return { ok: false as const, error: add.error }
          if (add.code !== 0) {
            return {
              ok: false as const,
              error:
                add.stderr.trim() || add.stdout.trim() || `git add -A failed (exit ${add.code}).`,
            }
          }
        }
        const r = await runGitCapture(root, ['-c', 'core.quotepath=false', 'commit', '-m', message])
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || r.stdout.trim() || `git commit failed (exit ${r.code}).`,
          }
        }
        const combined = [r.stdout, r.stderr].filter(Boolean).join('\n').trim()
        return { ok: true as const, text: truncateGitOutput(combined || 'Committed.') }
      }

      if (mode === 'discardAll') {
        // Restore tracked staged + worktree to HEAD, then remove untracked files/dirs.
        const restore = await runGitCapture(root, [
          '-c',
          'core.quotepath=false',
          'restore',
          '--source=HEAD',
          '--staged',
          '--worktree',
          '.',
        ])
        if (!restore.ok) return { ok: false as const, error: restore.error }
        // restore may fail on empty index edge cases; still try clean
        const clean = await runGitCapture(root, ['-c', 'core.quotepath=false', 'clean', '-fd'])
        if (!clean.ok) return { ok: false as const, error: clean.error }
        if (clean.code !== 0) {
          return {
            ok: false as const,
            error:
              clean.stderr.trim() ||
              clean.stdout.trim() ||
              `git clean failed (exit ${clean.code}).`,
          }
        }
        // If restore failed but clean ok, surface restore error when non-zero
        if (restore.code !== 0) {
          const hint = restore.stderr.trim() || restore.stdout.trim()
          // Empty tree / nothing to restore is fine
          if (hint && !/did not match|pathspec|No such file/i.test(hint)) {
            return {
              ok: false as const,
              error: hint || `git restore failed (exit ${restore.code}).`,
            }
          }
        }
        const combined = [restore.stdout, restore.stderr, clean.stdout, clean.stderr]
          .filter(Boolean)
          .join('\n')
          .trim()
        return {
          ok: true as const,
          text: truncateGitOutput(combined || 'Discarded all changes.'),
        }
      }

      if (mode === 'stage' || mode === 'unstage' || mode === 'discard') {
        const rel = String(payload?.path ?? '').trim()
        if (!rel) {
          return {
            ok: false as const,
            error: `Missing path for git ${mode}.`,
          }
        }
        const abs = resolveInsideProject(projectPath, rel)
        const relGit = path.relative(root, abs).replace(/\\/g, '/')
        const toHead = mode === 'discard' && payload?.toHead === true
        const args =
          mode === 'stage'
            ? ['-c', 'core.quotepath=false', 'add', '--', relGit]
            : mode === 'unstage'
              ? ['-c', 'core.quotepath=false', 'restore', '--staged', '--', relGit]
              : toHead
                ? [
                    '-c',
                    'core.quotepath=false',
                    'restore',
                    '--source=HEAD',
                    '--staged',
                    '--worktree',
                    '--',
                    relGit,
                  ]
                : ['-c', 'core.quotepath=false', 'restore', '--', relGit]
        const r = await runGitCapture(root, args)
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || r.stdout.trim() || `git ${mode} failed (exit ${r.code}).`,
          }
        }
        const combined = [r.stdout, r.stderr].filter(Boolean).join('\n').trim()
        const doneLabel =
          mode === 'stage'
            ? 'staged'
            : mode === 'unstage'
              ? 'unstaged'
              : toHead
                ? 'restored (HEAD, staged+worktree)'
                : 'restored (worktree from index)'
        return {
          ok: true as const,
          text: truncateGitOutput(combined || `${doneLabel}: ${relGit}`),
        }
      }

      if (mode === 'stashList') {
        const r = await runGitCapture(root, ['-c', 'core.quotepath=false', 'stash', 'list'])
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || `git stash list failed (exit ${r.code}).`,
          }
        }
        const combined = [r.stdout, r.stderr].filter(Boolean).join('\n').trim()
        return {
          ok: true as const,
          text: truncateGitOutput(combined || '(no stashes)'),
        }
      }

      if (mode === 'stashPush') {
        const messageRaw = String(payload?.stashMessage ?? '').trim() || 'voidcast checkpoint'
        const message = messageRaw.replace(/[\r\n]+/g, ' ').slice(0, 200)
        const includeUntracked = payload?.stashIncludeUntracked === true
        const rel = String(payload?.path ?? '').trim()
        const args = ['-c', 'core.quotepath=false', 'stash', 'push', '-m', message]
        if (includeUntracked) args.push('-u')
        if (rel) {
          const abs = resolveInsideProject(projectPath, rel)
          const relGit = path.relative(root, abs).replace(/\\/g, '/')
          args.push('--', relGit)
        }
        const r = await runGitCapture(root, args)
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || r.stdout.trim() || `git stash push failed (exit ${r.code}).`,
          }
        }
        const combined = [r.stdout, r.stderr].filter(Boolean).join('\n').trim()
        return {
          ok: true as const,
          text: truncateGitOutput(
            combined || `Stashed checkpoint${rel ? ` for ${rel}` : ''}: ${message}`,
          ),
        }
      }

      if (mode === 'stashPop') {
        const refRaw = String(payload?.stashRef ?? '').trim()
        let ref = 'stash@{0}'
        if (refRaw) {
          if (/^stash@\{\d+\}$/.test(refRaw)) {
            ref = refRaw
          } else if (/^\d+$/.test(refRaw)) {
            ref = `stash@{${refRaw}}`
          } else {
            return {
              ok: false as const,
              error: 'Invalid stash ref. Use stash@{n} or a non-negative integer.',
            }
          }
        }
        const r = await runGitCapture(root, ['-c', 'core.quotepath=false', 'stash', 'pop', ref])
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || r.stdout.trim() || `git stash pop failed (exit ${r.code}).`,
          }
        }
        const combined = [r.stdout, r.stderr].filter(Boolean).join('\n').trim()
        return {
          ok: true as const,
          text: truncateGitOutput(combined || `Popped ${ref}.`),
        }
      }

      if (mode === 'status') {
        // No optional locks: a status that rewrites .git/index would re-trigger the
        // project watcher (which now watches the index) and loop.
        const r = await runGitCapture(root, [
          '--no-optional-locks',
          '-c',
          'core.quotepath=false',
          'status',
          '--short',
          '--branch',
          '--untracked-files=all',
        ])
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || `git status failed (exit ${r.code}).`,
          }
        }
        const combined = [r.stdout, r.stderr].filter(Boolean).join('\n').trim()
        return {
          ok: true as const,
          text: truncateGitOutput(combined || '(no status output)'),
        }
      }

      if (mode === 'log') {
        const nRaw = Number(payload?.logMaxCount)
        const n = Number.isFinite(nRaw) ? Math.min(100, Math.max(1, Math.floor(nRaw))) : 25
        const rel = String(payload?.logPath ?? '').trim()
        const args = [
          '-c',
          'core.quotepath=false',
          'log',
          '--no-color',
          '-n',
          String(n),
          '--oneline',
          '--decorate',
        ]
        if (rel) {
          const abs = resolveInsideProject(projectPath, rel)
          const relGit = path.relative(root, abs).replace(/\\/g, '/')
          args.push('--', relGit)
        }
        const r = await runGitCapture(root, args)
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || `git log failed (exit ${r.code}).`,
          }
        }
        const combined = [r.stdout, r.stderr].filter(Boolean).join('\n').trim()
        return { ok: true as const, text: truncateGitOutput(combined || '(no commits)') }
      }

      if (mode === 'history') {
        const nRaw = Number(payload?.logMaxCount)
        const n = Number.isFinite(nRaw) ? Math.min(100, Math.max(1, Math.floor(nRaw))) : 50
        const skipRaw = Number(payload?.logSkip)
        const skip = Number.isFinite(skipRaw)
          ? Math.min(100_000, Math.max(0, Math.floor(skipRaw)))
          : 0
        const args = [
          '-c',
          'core.quotepath=false',
          'log',
          '--no-color',
          '-n',
          String(n),
          '--skip',
          String(skip),
          '--decorate',
          '--format=%H%x1f%P%x1f%an%x1f%aI%x1f%D%x1f%s%x1e',
        ]
        const r = await runGitCapture(root, args)
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          // A repo with no commits yet has no HEAD to log; the panel shows empty state.
          if (/does not have any commits yet|unknown revision/i.test(r.stderr)) {
            return { ok: true as const, text: '' }
          }
          return {
            ok: false as const,
            error: r.stderr.trim() || `git log failed (exit ${r.code}).`,
          }
        }
        return { ok: true as const, text: truncateGitOutput(r.stdout || '') }
      }

      if (mode === 'commitFiles' || mode === 'commitDiff') {
        const ref = payload?.showRef
        if (typeof ref !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(ref)) {
          return { ok: false as const, error: 'Invalid commit ref.' }
        }
        let paths: string[] | undefined
        if (mode === 'commitDiff') {
          const candidates = [payload?.showPath]
          if (payload?.previousPath !== undefined) candidates.push(payload.previousPath)
          paths = candidates.filter(
            (candidate): candidate is string =>
              typeof candidate === 'string' &&
              !candidate.includes('\0') &&
              candidate.split('/').every((part) => part && part !== '.' && part !== '..'),
          )
          if (paths.length !== candidates.length) {
            return { ok: false as const, error: 'Invalid commit file path.' }
          }
        }
        const r = await runGitCapture(root, buildGitCommitDetailArgs(ref, paths))
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || `git show failed (exit ${r.code}).`,
          }
        }
        if (mode === 'commitFiles' && r.stdout.length > MAX_GIT_OUTPUT_CHARS) {
          return { ok: false as const, error: 'The commit file list is too large to display.' }
        }
        return {
          ok: true as const,
          text: mode === 'commitFiles' ? r.stdout : truncateGitOutput(r.stdout),
        }
      }

      if (mode === 'show') {
        const ref = String(payload?.showRef ?? 'HEAD').trim() || 'HEAD'
        const rel = String(payload?.showPath ?? '').trim()
        const args = ['-c', 'core.quotepath=false', 'show', '--no-color']
        if (rel) {
          const abs = resolveInsideProject(projectPath, rel)
          const relGit = path.relative(root, abs).replace(/\\/g, '/')
          args.push(ref, '--', relGit)
        } else {
          args.push(ref)
        }
        const r = await runGitCapture(root, args)
        if (!r.ok) return { ok: false as const, error: r.error }
        if (r.code !== 0) {
          return {
            ok: false as const,
            error: r.stderr.trim() || `git show failed (exit ${r.code}).`,
          }
        }
        let out = r.stdout
        if (r.stderr) out = [out, r.stderr].filter(Boolean).join('\n')
        return { ok: true as const, text: truncateGitOutput(out.trim() || '(no output)') }
      }

      const staged = payload?.staged === true
      const rel = String(payload?.path ?? '').trim()
      const args: string[] = staged ? ['diff', '--cached', '--no-color'] : ['diff', '--no-color']
      if (rel) {
        const abs = resolveInsideProject(projectPath, rel)
        const relGit = path.relative(root, abs).replace(/\\/g, '/')
        args.push('--', relGit)
      }
      const r = await runGitCapture(root, args)
      if (!r.ok) return { ok: false as const, error: r.error }
      if (r.code !== 0) {
        return {
          ok: false as const,
          error: r.stderr.trim() || `git diff failed (exit ${r.code}).`,
        }
      }
      let out = r.stdout
      if (r.stderr) out = [out, r.stderr].filter(Boolean).join('\n')
      const trimmed = out.trim()
      return {
        ok: true as const,
        text: truncateGitOutput(trimmed ? trimmed : '(no diff)'),
      }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

const TYPECHECK_COMMAND_TIMEOUT_MS = 120_000

/**
 * Electron only runs a script through `process.execPath` when it is told to behave like
 * plain node. In a packaged build `process.execPath` is Voidcast.exe, which otherwise
 * boots the app itself: the second instance fails `requestSingleInstanceLock()`, calls
 * `process.exit(0)` and prints nothing — which the typecheck report read as "no errors".
 */
const NODE_SCRIPT_ENV: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }

function resolveTscCommand(
  cwd: string,
): { command: string; args: string[]; env?: NodeJS.ProcessEnv } | null {
  const tscArgs = ['--noEmit', '--pretty', 'false']
  const tscJs = path.join(cwd, 'node_modules', 'typescript', 'bin', 'tsc')
  if (existsSync(tscJs)) {
    return { command: process.execPath, args: [tscJs, ...tscArgs], env: NODE_SCRIPT_ENV }
  }
  // `node_modules/.bin/tsc.cmd` cannot be spawned with shell:false (EINVAL on Node 20+),
  // so fall back to the real entry point rather than the shim.
  const tscLib = path.join(cwd, 'node_modules', 'typescript', 'lib', 'tsc.js')
  if (existsSync(tscLib)) {
    return { command: process.execPath, args: [tscLib, ...tscArgs], env: NODE_SCRIPT_ENV }
  }
  return null
}

function typecheckRootLabel(projectRoot: string, checkCwd: string): string {
  const rel = path.relative(projectRoot, checkCwd)
  if (!rel || rel === '.') return 'project root'
  return normalizeTypecheckPath(rel)
}

function hasPythonProjectMarkers(dir: string): boolean {
  for (const name of PYTHON_PROJECT_MARKER_FILES) {
    if (existsSync(path.join(dir, name))) return true
  }
  return false
}

/** Resolve ruff or pyright from project venv, then PATH. */
function resolvePythonToolCommand(
  cwd: string,
  tool: 'ruff' | 'pyright',
): { command: string; args: string[] } | null {
  const win = process.platform === 'win32'
  const exe = win ? `${tool}.exe` : tool
  const candidates = [
    path.join(cwd, '.venv', win ? 'Scripts' : 'bin', exe),
    path.join(cwd, 'venv', win ? 'Scripts' : 'bin', exe),
  ]
  for (const c of candidates) {
    if (existsSync(c)) return { command: c, args: [] }
  }
  // Fall back to PATH — existence checked via spawn ENOENT.
  return { command: tool, args: [] }
}

function relativizeDiagnosticFiles(
  diags: ReturnType<typeof parseRuffJsonDiagnostics>,
  checkCwd: string,
): ReturnType<typeof parseRuffJsonDiagnostics> {
  return diags.map((d) => {
    const abs = path.isAbsolute(d.file) ? d.file : path.resolve(checkCwd, d.file)
    let rel = path.relative(checkCwd, abs).replace(/\\/g, '/')
    if (rel.startsWith('..')) rel = normalizeTypecheckPath(d.file)
    return { ...d, file: rel || normalizeTypecheckPath(d.file) }
  })
}

ipcMain.handle(
  'voidcast:coding-check-types',
  async (_evt, payload: { projectPath?: string; pathPrefix?: string; paths?: string[] }) => {
    try {
      const projectPath = String(payload?.projectPath ?? '').trim()
      if (!projectPath) return { ok: false as const, error: 'Missing projectPath.' }
      const root = path.resolve(projectPath)
      const pathPrefix = String(payload?.pathPrefix ?? '').trim()
      let checkCwd: string
      try {
        checkCwd = pathPrefix ? resolveInsideProject(root, pathPrefix) : root
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.message : 'Invalid path_prefix.',
        }
      }
      const filterPaths = Array.isArray(payload?.paths)
        ? payload.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        : []
      const hasTsconfig = existsSync(path.join(checkCwd, 'tsconfig.json'))
      const hasPython = hasPythonProjectMarkers(checkCwd)
      const hasGoMod = existsSync(path.join(checkCwd, 'go.mod'))
      const hasCargoToml = existsSync(path.join(checkCwd, 'Cargo.toml'))
      const kind = detectCheckKind({
        paths: filterPaths,
        hasTsconfig,
        hasPythonProject: hasPython,
        hasGoMod,
        hasCargoToml,
      })
      const label = typecheckRootLabel(root, checkCwd)

      if (!kind) {
        return {
          ok: false as const,
          error:
            `No check target in ${label}. Need tsconfig.json (TypeScript), a Python project marker ` +
            `(requirements.txt / pyproject.toml / ruff.toml / …), go.mod, or Cargo.toml — ` +
            `or pass paths ending in .ts/.tsx/.py/.go/.rs. Set path_prefix to the package folder.`,
        }
      }

      if (kind === 'typescript') {
        if (!hasTsconfig) {
          return {
            ok: false as const,
            error: `No tsconfig.json in ${label}. Set path_prefix to the package folder that contains tsconfig.json.`,
          }
        }
        const tsc = resolveTscCommand(checkCwd)
        if (!tsc) {
          return {
            ok: false as const,
            error:
              'TypeScript not found in node_modules. Run npm install (or pnpm/yarn install) in the check root first.',
          }
        }
        const r = await captureSpawnCommand({
          command: tsc.command,
          args: tsc.args,
          cwd: checkCwd,
          env: tsc.env,
          timeoutMs: TYPECHECK_COMMAND_TIMEOUT_MS,
          timeoutLabel: 'Typecheck',
          notFoundMessage: 'TypeScript compiler (tsc) not found.',
        })
        if (!r.ok) {
          return {
            ok: true as const,
            text: formatTypecheckReport({
              checkRootLabel: label,
              diagnostics: [],
              exitCode: 1,
              timedOut: /timed out/i.test(r.error),
              rawOutput: r.error,
              checker: 'TypeScript',
            }),
          }
        }
        const rawOutput = [r.stdout, r.stderr].filter(Boolean).join('\n')
        const parsed = parseTscDiagnostics(rawOutput)
        const diagnostics = filterTscDiagnostics(parsed, filterPaths, pathPrefix)
        return {
          ok: true as const,
          text: formatTypecheckReport({
            checkRootLabel: label,
            diagnostics,
            exitCode: r.code,
            rawOutput,
            checker: 'TypeScript',
          }),
        }
      }

      if (kind === 'go') {
        if (!hasGoMod) {
          return {
            ok: false as const,
            error: `No go.mod in ${label}. Set path_prefix to the module root that contains go.mod.`,
          }
        }
        const r = await captureSpawnCommand({
          command: 'go',
          args: ['vet', './...'],
          cwd: checkCwd,
          timeoutMs: TYPECHECK_COMMAND_TIMEOUT_MS,
          timeoutLabel: 'go vet',
          notFoundMessage: 'Go toolchain (go) not found on PATH.',
        })
        if (!r.ok) {
          const timedOut = /timed out/i.test(r.error)
          const notFound = /not found|ENOENT/i.test(r.error)
          if (notFound) {
            return {
              ok: false as const,
              error: `Go check requested for ${label}, but go was not found on PATH. Install Go from https://go.dev/dl/`,
            }
          }
          return {
            ok: true as const,
            text: formatTypecheckReport({
              checkRootLabel: label,
              diagnostics: [],
              exitCode: 1,
              timedOut,
              rawOutput: r.error,
              checker: 'go vet',
            }),
          }
        }
        const rawOutput = [r.stdout, r.stderr].filter(Boolean).join('\n')
        // go vet prints findings to stderr and exits non-zero when issues exist.
        const parsed = relativizeDiagnosticFiles(parseGoVetDiagnostics(rawOutput), checkCwd)
        const diagnostics = filterTscDiagnostics(parsed, filterPaths, pathPrefix)
        return {
          ok: true as const,
          text: formatTypecheckReport({
            checkRootLabel: label,
            diagnostics,
            exitCode: r.code,
            rawOutput,
            checker: 'go vet',
          }),
        }
      }

      if (kind === 'rust') {
        if (!hasCargoToml) {
          return {
            ok: false as const,
            error: `No Cargo.toml in ${label}. Set path_prefix to the crate/workspace root that contains Cargo.toml.`,
          }
        }
        const r = await captureSpawnCommand({
          command: 'cargo',
          args: ['check', '--message-format=json'],
          cwd: checkCwd,
          timeoutMs: TYPECHECK_COMMAND_TIMEOUT_MS,
          timeoutLabel: 'cargo check',
          notFoundMessage: 'Rust toolchain (cargo) not found on PATH.',
        })
        if (!r.ok) {
          const timedOut = /timed out/i.test(r.error)
          const notFound = /not found|ENOENT/i.test(r.error)
          if (notFound) {
            return {
              ok: false as const,
              error: `Rust check requested for ${label}, but cargo was not found on PATH. Install Rust from https://rustup.rs/`,
            }
          }
          // cargo may exit non-zero with JSON still on stdout — try parsing error string too
          const fromErr = parseCargoJsonDiagnostics(r.error)
          if (fromErr.length > 0) {
            const diagnostics = filterTscDiagnostics(
              relativizeDiagnosticFiles(fromErr, checkCwd),
              filterPaths,
              pathPrefix,
            )
            return {
              ok: true as const,
              text: formatTypecheckReport({
                checkRootLabel: label,
                diagnostics,
                exitCode: 1,
                timedOut,
                rawOutput: r.error,
                checker: 'cargo',
              }),
            }
          }
          return {
            ok: true as const,
            text: formatTypecheckReport({
              checkRootLabel: label,
              diagnostics: [],
              exitCode: 1,
              timedOut,
              rawOutput: r.error,
              checker: 'cargo',
            }),
          }
        }
        const rawOutput = [r.stdout, r.stderr].filter(Boolean).join('\n')
        const parsed = relativizeDiagnosticFiles(parseCargoJsonDiagnostics(rawOutput), checkCwd)
        const diagnostics = filterTscDiagnostics(parsed, filterPaths, pathPrefix)
        return {
          ok: true as const,
          text: formatTypecheckReport({
            checkRootLabel: label,
            diagnostics,
            exitCode: r.code,
            rawOutput,
            checker: 'cargo',
          }),
        }
      }

      // Python: ruff first, then pyright.
      const pyTargets = filterPaths.filter((p) => /\.pyw?$/i.test(p))
      const ruffTargets =
        pyTargets.length > 0
          ? pyTargets.map((p) => {
              try {
                return path.relative(checkCwd, resolveInsideProject(root, p)) || p
              } catch {
                return p
              }
            })
          : ['.']

      const ruff = resolvePythonToolCommand(checkCwd, 'ruff')
      if (ruff) {
        const r = await captureSpawnCommand({
          command: ruff.command,
          args: [...ruff.args, 'check', '--output-format', 'json', ...ruffTargets],
          cwd: checkCwd,
          timeoutMs: TYPECHECK_COMMAND_TIMEOUT_MS,
          timeoutLabel: 'ruff',
          notFoundMessage: 'ENOENT',
        })
        if (r.ok || (r.error && !/ENOENT|not found/i.test(r.error))) {
          if (!r.ok) {
            return {
              ok: true as const,
              text: formatTypecheckReport({
                checkRootLabel: label,
                diagnostics: [],
                exitCode: 1,
                timedOut: /timed out/i.test(r.error),
                rawOutput: r.error,
                checker: 'ruff',
              }),
            }
          }
          const rawOutput = [r.stdout, r.stderr].filter(Boolean).join('\n')
          // ruff exit 1 = findings; still parse stdout JSON
          const parsed = relativizeDiagnosticFiles(
            parseRuffJsonDiagnostics(r.stdout || rawOutput),
            checkCwd,
          )
          const diagnostics = filterTscDiagnostics(parsed, filterPaths, pathPrefix)
          return {
            ok: true as const,
            text: formatTypecheckReport({
              checkRootLabel: label,
              diagnostics,
              exitCode: r.code,
              rawOutput,
              checker: 'ruff',
            }),
          }
        }
      }

      const pyright = resolvePythonToolCommand(checkCwd, 'pyright')
      if (pyright) {
        const args = [...pyright.args, '--outputjson', ...ruffTargets]
        const r = await captureSpawnCommand({
          command: pyright.command,
          args,
          cwd: checkCwd,
          timeoutMs: TYPECHECK_COMMAND_TIMEOUT_MS,
          timeoutLabel: 'pyright',
          notFoundMessage: 'ENOENT',
        })
        if (r.ok || (r.error && !/ENOENT|not found/i.test(r.error))) {
          if (!r.ok) {
            return {
              ok: true as const,
              text: formatTypecheckReport({
                checkRootLabel: label,
                diagnostics: [],
                exitCode: 1,
                timedOut: /timed out/i.test(r.error),
                rawOutput: r.error,
                checker: 'pyright',
              }),
            }
          }
          const rawOutput = [r.stdout, r.stderr].filter(Boolean).join('\n')
          const parsed = relativizeDiagnosticFiles(
            parsePyrightJsonDiagnostics(r.stdout || rawOutput),
            checkCwd,
          )
          const diagnostics = filterTscDiagnostics(parsed, filterPaths, pathPrefix)
          return {
            ok: true as const,
            text: formatTypecheckReport({
              checkRootLabel: label,
              diagnostics,
              exitCode: r.code,
              rawOutput,
              checker: 'pyright',
            }),
          }
        }
      }

      return {
        ok: false as const,
        error:
          `Python check requested for ${label}, but neither ruff nor pyright was found ` +
          `(looked in .venv/venv and PATH). Install with: pip install ruff`,
      }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

let codingShellCache: CodingShell | null = null

/** Resolved once: Git Bash on Windows when installed, else cmd.exe; `sh` elsewhere. */
function getCodingShell(): CodingShell {
  if (!codingShellCache) {
    codingShellCache = resolveCodingShell(process.platform, process.env, (p) => {
      try {
        return statSync(p).isFile()
      } catch {
        return false
      }
    })
    console.log('[voidcast] execute_command shell:', codingShellCache)
  }
  return codingShellCache
}

ipcMain.on('voidcast:coding-shell-sync', (event) => {
  event.returnValue = getCodingShell().kind
})

ipcMain.handle(
  'voidcast:coding-execute-command',
  async (
    evt,
    payload: {
      projectPath?: string
      command?: string
      timeoutSec?: number
      runInBackground?: boolean
      ownerId?: string
      /** Typed by the user: no timeout, no idle hand-back, stdin stays writable, colors on. */
      interactive?: boolean
    },
  ) => {
    const projectPath = String(payload?.projectPath ?? '').trim()
    const command = String(payload?.command ?? '').trim()
    if (!projectPath || !command) {
      return { ok: false as const, error: 'Missing projectPath or command.' }
    }
    const timeoutSecRaw = Number(payload?.timeoutSec)
    const timeoutMs = Number.isFinite(timeoutSecRaw)
      ? Math.min(120_000, Math.max(3_000, Math.round(timeoutSecRaw * 1000)))
      : 20_000
    const interactive = payload?.interactive === true
    const runInBackground = !interactive && payload?.runInBackground === true
    const ownerId = String(payload?.ownerId ?? '').trim() || undefined
    const runId = randomUUID()
    type OkResult = {
      ok: true
      stdout: string
      stderr: string
      code: number
      timedOut?: boolean
      killed?: boolean
      /** Still running (background start or idle promotion): `code` is not an exit status. */
      running?: boolean
      pid?: number
      runId: string
      streamed: boolean
    }
    type ErrResult = { ok: false; error: string; runId?: string; streamed?: boolean }
    return new Promise<OkResult | ErrResult>((resolve) => {
      const spawnSpec = codingShellSpawn(getCodingShell(), command)
      const child = spawn(spawnSpec.file, spawnSpec.args, {
        cwd: projectPath,
        shell: spawnSpec.shell,
        // Never detach — Windows detached children often abandon our pipes (empty output buffer).
        detached: false,
        stdio: 'pipe',
        windowsHide: true,
        env: interactive
          ? { ...codingCommandSpawnEnv(), FORCE_COLOR: '1', CLICOLOR_FORCE: '1' }
          : codingCommandSpawnEnv(),
      })
      if (interactive) {
        codingProcessStdin.set(runId, child.stdin)
        child.stdin.on('error', () => codingProcessStdin.delete(runId))
        child.on('close', () => codingProcessStdin.delete(runId))
      }

      /** Flips on idle promotion, so the panel can move the run into its own tab. */
      let isBackground = runInBackground
      const sendOutput = (payloadOut: {
        stream?: 'stdout' | 'stderr' | 'system'
        text?: string
        done?: boolean
        code?: number
        timedOut?: boolean
        killed?: boolean
      }) => {
        try {
          evt.sender.send('voidcast:coding-command-output', {
            runId,
            ownerId,
            projectPath,
            source: interactive ? 'manual' : 'agent',
            background: isBackground || undefined,
            ...payloadOut,
          })
        } catch {
          // window may be gone
        }
      }

      const pid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : 0
      const kind: ActiveCodingProcessKind = runInBackground ? 'background' : 'foreground'
      const runState = registerCodingProcess(evt.sender, {
        runId,
        pid,
        command,
        kind,
        ownerId,
        projectPath,
      })

      if (runInBackground) {
        sendOutput({ stream: 'system', text: `$ ${command}  (background)` })
        const stdio = attachCodingProcessStdio(
          child,
          (stream, text) => {
            sendOutput({ stream, text })
            appendCodingProcessOutput(runId, text)
          },
          50,
        )
        child.on('error', (err) => {
          sendOutput({ stream: 'stderr', text: err.message })
          stdio.flush()
          unregisterCodingProcess(evt.sender, runId)
          sendOutput({ done: true, code: 1 })
        })
        child.on('close', (code) => {
          stdio.flush()
          if (runState.killed) {
            sendOutput({ stream: 'stderr', text: 'Command was stopped.' })
          }
          unregisterCodingProcess(evt.sender, runId)
          sendOutput({
            done: true,
            code: runState.killed ? 130 : (code ?? 0),
            killed: runState.killed || undefined,
          })
        })
        // Keep handle so we get close/exit; do not unref.
        resolve({
          ok: true,
          stdout: `Started in background (pid ${pid || 'n/a'})`,
          stderr: '',
          code: 0,
          running: true,
          pid: pid || undefined,
          runId,
          streamed: true,
        })
        return
      }

      sendOutput({ stream: 'system', text: `$ ${command}` })

      let stdout = ''
      let stderr = ''
      let settled = false
      let timedOut = false
      let promotedToBackground = false
      let idleTimer: ReturnType<typeof setTimeout> | null = null
      /** After output stops arriving, return to the agent instead of waiting forever
       *  for process exit (agent-browser, dev servers, etc. keep stdio open). */
      const IDLE_PROMOTE_MS = 2_500
      const timeoutLabel = `Command timed out after ${Math.round(timeoutMs / 1000)}s and was stopped.`
      const stoppedLabel = 'Command was stopped.'

      const clearIdleTimer = () => {
        if (idleTimer) {
          clearTimeout(idleTimer)
          idleTimer = null
        }
      }

      const bumpIdlePromote = () => {
        if (settled) return
        clearIdleTimer()
        idleTimer = setTimeout(() => {
          promoteToBackground()
        }, IDLE_PROMOTE_MS)
      }

      const stdio = attachCodingProcessStdio(
        child,
        (stream, text) => {
          sendOutput({ stream, text })
          appendCodingProcessOutput(runId, text)
          // The panel shows the stream; keeping a dev server's whole log here would only grow.
          if (interactive) return
          if (stream === 'stdout') stdout += text
          else stderr += text
          bumpIdlePromote()
        },
        50,
      )

      const finish = (result: OkResult | ErrResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearIdleTimer()
        unregisterCodingProcess(evt.sender, runId)
        stdio.flush()
        sendOutput({
          done: true,
          code: result.ok ? result.code : undefined,
          timedOut: result.ok ? result.timedOut : undefined,
          killed: result.ok ? result.killed : undefined,
        })
        resolve(result)
      }

      const promoteToBackground = () => {
        if (settled) return
        // Drain throttle before the empty check / agent snapshot (same race as close).
        stdio.flush()
        if (!stdout.trim() && !stderr.trim()) return
        settled = true
        promotedToBackground = true
        clearTimeout(timer)
        clearIdleTimer()
        runState.kind = 'background'
        isBackground = true
        sendCodingProcessUpdate(evt.sender, {
          action: 'upsert',
          process: toPublicProcess(runState),
        })
        sendOutput({
          stream: 'system',
          text: '[still running — returned to agent; tracked as background]',
        })
        const body = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n')
        resolve({
          ok: true,
          stdout:
            `${body}\n\n[process still running — moved to background tracking (pid ${pid || 'n/a'})]`.trim(),
          stderr: '',
          code: 0,
          running: true,
          pid: pid || undefined,
          runId,
          streamed: true,
        })
      }

      const timer = interactive
        ? undefined
        : setTimeout(() => {
            timedOut = true
            void killProcessTree(pid)
          }, timeoutMs)

      child.on('error', (err) => {
        sendOutput({ stream: 'stderr', text: err.message })
        finish({ ok: false, error: err.message, runId, streamed: true })
      })
      child.on('close', (code) => {
        clearIdleTimer()
        if (promotedToBackground) {
          stdio.flush()
          if (runState.killed) {
            sendOutput({ stream: 'stderr', text: stoppedLabel })
          }
          unregisterCodingProcess(evt.sender, runId)
          sendOutput({
            done: true,
            code: runState.killed ? 130 : (code ?? 0),
            killed: runState.killed || undefined,
          })
          return
        }
        // Drain ChunkThrottle BEFORE snapshotting stdout/stderr. Fast commands
        // (nvidia-smi, echo, …) often exit while output is still buffered; flushing
        // only inside finish() left the agent with "(no output)" while the UI still
        // received the late chunks.
        stdio.flush()
        if (runState.killed) {
          sendOutput({ stream: 'stderr', text: stoppedLabel })
          finish({
            ok: true,
            stdout: stdout.trim(),
            stderr: [stderr.trim(), stoppedLabel].filter(Boolean).join('\n'),
            code: 130,
            killed: true,
            runId,
            streamed: true,
          })
          return
        }
        if (timedOut) {
          finish({
            ok: true,
            stdout: stdout.trim(),
            stderr: [stderr.trim(), timeoutLabel].filter(Boolean).join('\n'),
            code: 124,
            timedOut: true,
            runId,
            streamed: true,
          })
          return
        }
        finish({
          ok: true,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          code: code ?? 0,
          runId,
          streamed: true,
        })
      })
    })
  },
)

ipcMain.handle(
  'voidcast:coding-write-stdin',
  async (_evt, payload: { runId?: string; text?: string }) => {
    const runId = String(payload?.runId ?? '').trim()
    const stdin = runId ? codingProcessStdin.get(runId) : undefined
    if (!stdin) return { ok: false as const, error: 'No running command accepts input.' }
    try {
      stdin.write(String(payload?.text ?? ''))
      return { ok: true as const }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle('voidcast:coding-kill-command', async (_evt, payload: { runId?: string }) => {
  const runId = String(payload?.runId ?? '').trim()
  if (!runId) return { ok: false as const, error: 'Missing runId.' }
  const entry = activeCodingProcesses.get(runId)
  if (!entry) return { ok: false as const, error: 'No running command for that runId.' }
  entry.killed = true
  try {
    await killProcessTree(entry.pid)
    return { ok: true as const }
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('voidcast:coding-list-active-processes', async () => {
  return { processes: listActiveCodingProcesses() }
})

ipcMain.handle(
  'voidcast:coding-read-process-output',
  async (_evt, payload: { runId?: string; offset?: number }) => {
    const runId = String(payload?.runId ?? '').trim()
    if (!runId) return { ok: false as const, error: 'Missing runId.' }
    const offset =
      typeof payload?.offset === 'number' && Number.isFinite(payload.offset)
        ? Math.floor(payload.offset)
        : undefined
    return readCodingProcessOutput(runId, offset)
  },
)

ipcMain.handle('voidcast:coding-kill-all-active-processes', async () => {
  const entries = [...activeCodingProcesses.values()]
  for (const entry of entries) {
    entry.killed = true
    try {
      await killProcessTree(entry.pid)
    } catch {
      // ignore per-process kill errors
    }
  }
  return { ok: true as const, count: entries.length }
})

const MAX_CHAT_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_CHAT_IMAGE_FILES = 4
const MAX_CHAT_FILE_BYTES = 5 * 1024 * 1024
const MAX_CHAT_FILE_SNAPSHOT_BYTES = 400 * 1024
const MAX_CHAT_FILE_COUNT = 8
const CHAT_FILE_EXTENSIONS = new Set([
  'txt',
  'md',
  'pdf',
  'docx',
  'csv',
  'json',
  'js',
  'ts',
  'py',
  'java',
  'cs',
  'html',
  'css',
])
const CHAT_TEXT_FILE_EXTENSIONS = new Set([
  'txt',
  'md',
  'pdf',
  'docx',
  'csv',
  'json',
  'js',
  'ts',
  'py',
  'java',
  'cs',
  'html',
  'css',
])
const CHAT_IMAGE_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'avif',
  'tif',
  'tiff',
  'svg',
  'heic',
  'heif',
]
const CHAT_IMAGE_EXTENSION_SET = new Set(CHAT_IMAGE_EXTENSIONS)

function clampSnapshotText(raw: string): { content?: string; truncated?: boolean } {
  const text = String(raw ?? '')
  if (!text.trim()) return {}
  if (text.length <= MAX_CHAT_FILE_SNAPSHOT_BYTES) return { content: text }
  return {
    content: text.slice(0, MAX_CHAT_FILE_SNAPSHOT_BYTES),
    truncated: true,
  }
}

function mimeFromImagePath(filePath: string): string {
  const e = path.extname(filePath).replace(/^\./, '').toLowerCase()
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    avif: 'image/avif',
    ico: 'image/x-icon',
    svg: 'image/svg+xml',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    heic: 'image/heic',
    heif: 'image/heif',
  }
  return map[e] ?? 'image/png'
}

function extFromPath(filePath: string): string {
  return path.extname(filePath).replace(/^\./, '').toLowerCase()
}

function mimeFromChatFilePath(filePath: string): string {
  const ext = extFromPath(filePath)
  const map: Record<string, string> = {
    txt: 'text/plain',
    md: 'text/markdown',
    csv: 'text/csv',
    json: 'application/json',
    js: 'text/javascript',
    ts: 'text/typescript',
    py: 'text/x-python',
    java: 'text/x-java-source',
    cs: 'text/plain',
    html: 'text/html',
    css: 'text/css',
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  }
  return map[ext] || 'application/octet-stream'
}

async function toChatFileSnapshot(filePath: string): Promise<{
  name: string
  path: string
  mime: string
  size: number
  ext: string
  content?: string
  truncated?: boolean
}> {
  const st = await stat(filePath)
  if (st.size > MAX_CHAT_FILE_BYTES) {
    throw new Error(`Too large (max 5 MB): ${path.basename(filePath)}`)
  }
  const ext = extFromPath(filePath)
  if (!CHAT_FILE_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported file type: ${path.basename(filePath)}`)
  }
  const base = {
    name: path.basename(filePath),
    path: filePath,
    mime: mimeFromChatFilePath(filePath),
    size: st.size,
    ext,
  }
  if (!CHAT_TEXT_FILE_EXTENSIONS.has(ext)) return base
  const buf = await readFile(filePath)
  try {
    return { ...base, ...(await extractTextFromBuffer(buf, ext)) }
  } catch {
    // Soft-fail: still attach the file metadata if PDF/DOCX parsing blows up.
    return base
  }
}

/**
 * Extract text content from a file Buffer for chat attachment snapshots.
 * Shared by the native file picker (toChatFileSnapshot) and the renderer
 * buffer round-trip (voidcast:parse-chat-attachment-buffer), so both paths
 * use the exact same parser logic — zero divergence between drag-and-drop
 * and the native picker.
 *
 * Throws on PDF/DOCX parser failures so the IPC path can surface `ok: false`.
 * Callers that want soft-fail (native picker) should catch.
 */
async function extractTextFromBuffer(
  buf: Buffer,
  ext: string,
): Promise<{ content?: string; truncated?: boolean }> {
  if (ext === 'pdf') {
    const pdfParseMod = await import('pdf-parse')
    const PDFParseCtor = (
      pdfParseMod as {
        PDFParse: new (args: { data: Buffer }) => {
          getText: () => Promise<{ text?: string }>
          destroy: () => Promise<void>
        }
      }
    ).PDFParse
    const parser = new PDFParseCtor({ data: buf })
    try {
      const parsed = await parser.getText()
      return clampSnapshotText(parsed?.text || '')
    } finally {
      await parser.destroy().catch(() => {})
    }
  }
  if (ext === 'docx') {
    const mammothMod = await import('mammoth')
    const mammoth = mammothMod.default ?? mammothMod
    // Node input is `{ buffer }`; `{ arrayBuffer }` is browser-only and rejected here.
    const extracted = await mammoth.extractRawText({ buffer: buf })
    return clampSnapshotText(extracted?.value || '')
  }
  return clampSnapshotText(buf.toString('utf8'))
}

ipcMain.handle('voidcast:read-image-file', async (_evt, payload: { path?: string }) => {
  try {
    const raw = String(payload?.path ?? '').trim()
    if (!raw) return { ok: false as const, error: 'Missing image path.' }
    // The agent's shell is Git Bash on Windows, so it may hand over `/tmp/...` or `/c/...`.
    const fp =
      process.platform === 'win32' && raw.startsWith('/') && !raw.startsWith('//')
        ? gitBashPathToWindows(raw, os.tmpdir())
        : raw
    const buf = await readFile(fp)
    return {
      ok: true as const,
      file: {
        base64: buf.toString('base64'),
        mime: mimeFromImagePath(fp),
        name: path.basename(fp),
        path: fp,
      },
    }
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
    }
  }
})

ipcMain.handle('voidcast:pick-chat-attachments', async () => {
  const opts: OpenDialogOptions = {
    title: 'Choose attachment(s) for chat',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Supported attachments',
        extensions: [...CHAT_IMAGE_EXTENSIONS, ...Array.from(CHAT_FILE_EXTENSIONS)],
      },
    ],
  }
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (result.canceled || !result.filePaths?.length) {
    return { ok: false as const }
  }
  const imagePaths = result.filePaths
    .filter((fp) => CHAT_IMAGE_EXTENSION_SET.has(extFromPath(fp)))
    .slice(0, MAX_CHAT_IMAGE_FILES)
  const filePaths = result.filePaths
    .filter((fp) => !CHAT_IMAGE_EXTENSION_SET.has(extFromPath(fp)))
    .slice(0, MAX_CHAT_FILE_COUNT)
  const images: { base64: string; mime: string; name: string; path: string }[] = []
  for (const fp of imagePaths) {
    const st = await stat(fp)
    if (st.size > MAX_CHAT_IMAGE_BYTES) {
      return { ok: false as const, error: `Too large (max 4 MB): ${path.basename(fp)}` }
    }
    const buf = await readFile(fp)
    images.push({
      base64: buf.toString('base64'),
      mime: mimeFromImagePath(fp),
      name: path.basename(fp),
      path: fp,
    })
  }
  const files: Array<{
    name: string
    path: string
    mime: string
    size: number
    ext: string
    content?: string
    truncated?: boolean
  }> = []
  for (const fp of filePaths) {
    files.push(await toChatFileSnapshot(fp))
  }
  return { ok: true as const, images, files }
})

/**
 * Renderer → Main buffer round-trip for PDF/DOCX text extraction.
 * Drag-and-drop and the <input> file picker land here so that binary
 * document formats go through the exact same parser as the native picker.
 */
ipcMain.handle(
  'voidcast:parse-chat-attachment-buffer',
  async (
    _evt,
    payload: { name?: string; ext?: string; bytes?: ArrayBuffer },
  ): Promise<
    { ok: true; content?: string; truncated?: boolean } | { ok: false; error?: string }
  > => {
    try {
      const name = String(payload?.name ?? '')
      const ext = String(payload?.ext ?? '').toLowerCase()
      const bytes = payload?.bytes
      if (!ext || !CHAT_TEXT_FILE_EXTENSIONS.has(ext)) {
        return { ok: false, error: `Unsupported file type: .${ext || '?'}` }
      }
      if (!bytes || bytes.byteLength <= 0) {
        return { ok: false, error: 'Empty file buffer' }
      }
      if (bytes.byteLength > MAX_CHAT_FILE_BYTES) {
        return { ok: false, error: `Too large (max 5 MB): ${name || ext}` }
      }
      const buf = Buffer.from(bytes)
      const extracted = await extractTextFromBuffer(buf, ext)
      return { ok: true as const, ...extracted }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

/** Extension for a materialized chat image: prefer the source file name, else the MIME. */
function extFromImageNameOrMime(name: string, mime: string): string {
  const fromName = path.extname(name).replace(/^\./, '').toLowerCase()
  if (fromName && CHAT_IMAGE_EXTENSION_SET.has(fromName)) return `.${fromName}`
  return extFromContentType(mime)
}

const CHAT_ATTACHMENT_TTL_MS = 14 * 24 * 60 * 60 * 1000

/**
 * Where materialized copies of path-less chat attachments live. These are scratch
 * data — the agent only needs them while a session is open — and userData sits
 * under Roaming on Windows, which Electron documents as possibly backed up to
 * cloud storage. Use the per-OS cache dir instead, falling back to userData when
 * no absolute cache root is available.
 */
function chatAttachmentsDir(): string {
  const home = app.getPath('home')
  const cacheRoot =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA
      : process.platform === 'darwin'
        ? path.join(home, 'Library', 'Caches')
        : process.env.XDG_CACHE_HOME || path.join(home, '.cache')
  if (cacheRoot && path.isAbsolute(cacheRoot)) {
    return path.join(cacheRoot, app.getName(), 'chat-attachments')
  }
  return path.join(app.getPath('userData'), 'chat-attachments')
}

/** Drop materialized attachments past the TTL; nothing else ever prunes them. */
async function pruneChatAttachments(): Promise<void> {
  const dir = chatAttachmentsDir()
  const cutoff = Date.now() - CHAT_ATTACHMENT_TTL_MS
  try {
    for (const name of await readdir(dir)) {
      const full = path.join(dir, name)
      try {
        const st = await stat(full)
        if (st.isFile() && st.mtimeMs < cutoff) await unlink(full)
      } catch {
        // Vanished or unreadable — nothing to do.
      }
    }
  } catch {
    // Directory does not exist yet.
  }
}

/**
 * Persist a chat image that arrived without an on-disk path (paste, web <input>,
 * or a drag source outside the file system) into the per-OS cache dir, so
 * the agent always receives a real path it can read or copy. Native-picker
 * attachments keep their original path and never reach this handler.
 */
ipcMain.handle(
  'voidcast:materialize-chat-image',
  async (
    _evt,
    payload: { base64?: string; mime?: string; name?: string },
  ): Promise<{ ok: true; path: string } | { ok: false; error?: string }> => {
    try {
      const base64 = String(payload?.base64 ?? '').replace(/\s+/g, '')
      if (!base64) return { ok: false, error: 'Missing image data' }
      const buf = Buffer.from(base64, 'base64')
      if (!buf.length) return { ok: false, error: 'Empty image data' }
      if (buf.length > MAX_CHAT_IMAGE_BYTES) {
        return { ok: false, error: 'Too large (max 4 MB)' }
      }
      const name = String(payload?.name ?? '').trim()
      const mime = String(payload?.mime ?? '')
        .trim()
        .toLowerCase()
      const ext = extFromImageNameOrMime(name, mime)
      const base = sanitizeBaseName(path.basename(name, path.extname(name)) || 'image')
      const dir = chatAttachmentsDir()
      await mkdir(dir, { recursive: true })
      const outPath = await nextAvailablePath(dir, base, ext)
      await writeFile(outPath, buf)
      return { ok: true as const, path: outPath }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

/** Extension for a materialized chat file: validated source-name ext, else the MIME. */
function extFromChatFileNameOrMime(name: string, mime: string): string {
  const fromName = path.extname(name).replace(/^\./, '').toLowerCase()
  if (fromName && CHAT_FILE_EXTENSIONS.has(fromName)) return `.${fromName}`
  const ct = mime.toLowerCase()
  if (ct.includes('pdf')) return '.pdf'
  if (ct.includes('wordprocessingml') || ct.includes('msword')) return '.docx'
  if (ct.includes('json')) return '.json'
  if (ct.includes('csv')) return '.csv'
  if (ct.includes('markdown')) return '.md'
  if (ct.includes('html')) return '.html'
  if (ct.includes('css')) return '.css'
  if (ct.includes('javascript')) return '.js'
  if (ct.includes('typescript')) return '.ts'
  if (ct.includes('python')) return '.py'
  if (ct.includes('java')) return '.java'
  return '.txt'
}

/**
 * Persist a chat file that arrived without an on-disk path (paste or the web
 * <input>) into the per-OS cache dir, mirroring
 * voidcast:materialize-chat-image so the agent always receives a real path it can
 * read or copy instead of a bare file name. Native-picker attachments keep their
 * original path and never reach this handler.
 */
ipcMain.handle(
  'voidcast:materialize-chat-attachment',
  async (
    _evt,
    payload: { bytes?: ArrayBuffer; name?: string; mime?: string },
  ): Promise<{ ok: true; path: string } | { ok: false; error?: string }> => {
    try {
      const raw = payload?.bytes
      if (!raw || raw.byteLength <= 0) return { ok: false, error: 'Empty file buffer' }
      if (raw.byteLength > MAX_CHAT_FILE_BYTES) {
        return { ok: false, error: 'Too large (max 5 MB)' }
      }
      const name = String(payload?.name ?? '').trim()
      const mime = String(payload?.mime ?? '')
        .trim()
        .toLowerCase()
      const ext = extFromChatFileNameOrMime(name, mime)
      const base = sanitizeBaseName(path.basename(name, path.extname(name)) || 'attachment')
      const dir = chatAttachmentsDir()
      await mkdir(dir, { recursive: true })
      const outPath = await nextAvailablePath(dir, base, ext)
      await writeFile(outPath, Buffer.from(raw))
      return { ok: true as const, path: outPath }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

// IPC to show/hide window
ipcMain.handle('voidcast:show-window', () => {
  if (win) {
    win.show()
    win.focus()
  }
})

ipcMain.handle('voidcast:hide-window', () => {
  if (win) {
    win.hide()
  }
})

ipcMain.handle('voidcast:window-minimize', () => {
  win?.minimize()
})

ipcMain.handle('voidcast:window-toggle-maximize', () => {
  if (!win) return false
  if (win.isMaximized()) win.unmaximize()
  else win.maximize()
  return win.isMaximized()
})

ipcMain.handle('voidcast:window-close', () => {
  win?.close()
})

/**
 * OS toast for a finished agent reply. Only fires when the window is out of the
 * way (minimized, or hidden in the tray) — if the user is looking at the app they
 * already see the reply. `silent` avoids doubling the in-app notification sound.
 */
ipcMain.handle('voidcast:notify-agent-done', (_event, payload: unknown) => {
  if (!win || win.isDestroyed() || isQuitting) return false
  if (!win.isMinimized() && win.isVisible()) return false
  if (!Notification.isSupported()) return false
  const src = (payload ?? {}) as { title?: unknown; body?: unknown }
  const title = typeof src.title === 'string' && src.title.trim() ? src.title.trim() : 'Voidcast'
  const body = typeof src.body === 'string' ? src.body.trim().slice(0, 400) : ''
  try {
    const toast = new Notification({ title, body, silent: true })
    toast.on('click', () => {
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
    toast.show()
    return true
  } catch {
    return false
  }
})

ipcMain.handle('voidcast:window-is-maximized', () => {
  return win?.isMaximized() ?? false
})

/**
 * Authoritative window state. `document.hasFocus()` in the renderer lies for a
 * minimized window, so background-safe focus guards must ask main instead.
 */
ipcMain.handle('voidcast:window-focus-state', () => {
  if (!win || win.isDestroyed()) return { focused: false, minimized: true, visible: false }
  return {
    focused: win.isFocused(),
    minimized: win.isMinimized(),
    visible: win.isVisible(),
  }
})

// Local control API (opt-in): relays external requests to the renderer, where the agent runs.
let controlServer: ControlServerHandle | null = null
const controlRequester = createRendererRequester({
  send: (request) => {
    if (!win || win.isDestroyed()) return false
    win.webContents.send('voidcast:control-request', request)
    return true
  },
})

ipcMain.handle(
  'voidcast:control-response',
  (_event, payload: { id: string; result: ControlReply }) => {
    controlRequester.resolve(payload)
  },
)

ipcMain.handle('voidcast:control-set-enabled', async (_event, enabled: boolean) => {
  if (!enabled) {
    await controlServer?.stop()
    controlServer = null
    return { enabled: false, port: null }
  }
  if (!controlServer) {
    controlServer = await startControlServer({
      userDataDir: app.getPath('userData'),
      dispatch: controlRequester.dispatch,
    })
  }
  return { enabled: true, port: controlServer.port }
})

ipcMain.handle('voidcast:quit-app', () => {
  isQuitting = true
  app.quit()
})

function isDesktopAppFrame(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame
  if (!frame || event.sender !== win?.webContents || frame !== event.sender.mainFrame) return false
  const url = new URL(frame.url)
  if (VITE_DEV_SERVER_URL) return url.origin === new URL(VITE_DEV_SERVER_URL).origin
  url.hash = ''
  url.search = ''
  return url.href === pathToFileURL(indexHtml).href
}

ipcMain.on('voidcast:get-tools-auth', (event) => {
  event.returnValue = isDesktopAppFrame(event)
    ? { token: desktopToken, port: Number(TOOLS_SERVER_PORT) }
    : null
})

ipcMain.handle('voidcast:open-path', async (_evt, filePath: string) => {
  const p = String(filePath ?? '').trim()
  if (!p) return { ok: false, text: 'Missing file path' }
  try {
    const err = await shell.openPath(p)
    if (err) return { ok: false, text: err }
    return { ok: true, text: `Opened: ${p}` }
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : String(e) }
  }
})

// ── MCP (stdio servers from ~/.voidcast/mcp.json + project .mcp.json) ────────

function mcpEnabledMapFromPayload(payload?: {
  enabledServers?: Record<string, boolean>
}): Record<string, boolean> {
  const raw = payload?.enabledServers
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'boolean') out[k] = v
  }
  return out
}

type McpIpcPayload = {
  projectPath?: string
  enabledServers?: Record<string, boolean>
  trustedProjectPaths?: string[]
}

function mcpProjectPathFromPayload(payload?: McpIpcPayload): string {
  return typeof payload?.projectPath === 'string' ? payload.projectPath.trim() : ''
}

function mcpTrustedPathsFromPayload(payload?: McpIpcPayload): string[] {
  const raw = payload?.trustedProjectPaths
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
  )
}

function mcpConnectionOpts(payload?: McpIpcPayload): { allowProjectConfig: boolean } {
  const projectPath = mcpProjectPathFromPayload(payload)
  if (!projectPath || !projectHasMcpConfigFile(projectPath)) {
    return { allowProjectConfig: true }
  }
  return {
    allowProjectConfig: isMcpProjectTrustedResolved(
      projectPath,
      mcpTrustedPathsFromPayload(payload),
    ),
  }
}

ipcMain.handle('voidcast:mcp-list-tools', async (_evt, payload?: McpIpcPayload) => {
  try {
    const projectPath = mcpProjectPathFromPayload(payload)
    const enabledServers = mcpEnabledMapFromPayload(payload)
    await mcpManager.ensureConnected(
      projectPath || undefined,
      enabledServers,
      mcpConnectionOpts(payload),
    )
    return { ok: true as const, tools: mcpManager.listTools() }
  } catch (e) {
    return {
      ok: false as const,
      tools: [] as ReturnType<typeof mcpManager.listTools>,
      error: e instanceof Error ? e.message : String(e),
    }
  }
})

ipcMain.handle(
  'voidcast:mcp-execute-tool',
  async (
    _evt,
    payload: {
      serverId?: string
      toolName?: string
      qualifiedName?: string
      args?: Record<string, unknown>
      projectPath?: string
      enabledServers?: Record<string, boolean>
      trustedProjectPaths?: string[]
      ownerId?: string
      imageOutputDir?: string
    },
  ) => {
    try {
      const projectPath = mcpProjectPathFromPayload(payload)
      const enabledServers = mcpEnabledMapFromPayload(payload)
      await mcpManager.ensureConnected(
        projectPath || undefined,
        enabledServers,
        mcpConnectionOpts(payload),
      )

      let serverId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : ''
      let toolName = typeof payload?.toolName === 'string' ? payload.toolName.trim() : ''
      const qualified =
        typeof payload?.qualifiedName === 'string' ? payload.qualifiedName.trim() : ''
      if ((!serverId || !toolName) && qualified) {
        const parsed = parseMcpToolName(qualified)
        if (parsed) {
          serverId = parsed.serverId
          toolName = parsed.toolName
        }
      }
      if (!serverId || !toolName) {
        return {
          ok: false as const,
          result: 'Error: missing MCP serverId/toolName (or qualifiedName).',
        }
      }
      if (enabledServers[serverId] === false) {
        return {
          ok: false as const,
          result: `Error: MCP server "${serverId}" is disabled in settings.`,
        }
      }
      const args =
        payload?.args && typeof payload.args === 'object' && !Array.isArray(payload.args)
          ? payload.args
          : {}
      const ownerId = typeof payload?.ownerId === 'string' ? payload.ownerId.trim() : undefined
      const imageOutputDir =
        (typeof payload?.imageOutputDir === 'string' ? payload.imageOutputDir.trim() : '') ||
        path.join(app.getPath('userData'), 'generated-images')
      const result = await mcpManager.callTool(serverId, toolName, args, {
        ownerId: ownerId || undefined,
        imageOutputDir,
      })
      return { ok: true as const, result, qualifiedName: formatMcpToolName(serverId, toolName) }
    } catch (e) {
      return {
        ok: false as const,
        result: `Error: MCP tool execution failed: ${e instanceof Error ? e.message : String(e)}`,
      }
    }
  },
)

ipcMain.handle(
  'voidcast:mcp-read-result',
  async (
    _evt,
    payload?: {
      path?: string
      startLine?: number
      endLine?: number
      offset?: number
      maxChars?: number
      itemOffset?: number
      itemLimit?: number
      query?: string
    },
  ) => {
    try {
      const result = await readPersistedMcpResult({
        path: typeof payload?.path === 'string' ? payload.path : '',
        startLine: payload?.startLine,
        endLine: payload?.endLine,
        offset: payload?.offset,
        maxChars: payload?.maxChars,
        itemOffset: payload?.itemOffset,
        itemLimit: payload?.itemLimit,
        query: typeof payload?.query === 'string' ? payload.query : undefined,
      })
      return { ok: !result.startsWith('Error:') as boolean, result }
    } catch (e) {
      return {
        ok: false as const,
        result: `Error: ${e instanceof Error ? e.message : String(e)}`,
      }
    }
  },
)

ipcMain.handle('voidcast:mcp-reload', async (_evt, payload?: McpIpcPayload) => {
  try {
    const projectPath = mcpProjectPathFromPayload(payload)
    const enabledServers = mcpEnabledMapFromPayload(payload)
    return await mcpManager.reload(
      projectPath || undefined,
      enabledServers,
      mcpConnectionOpts(payload),
    )
  } catch (e) {
    return {
      ok: false as const,
      status: [] as ReturnType<typeof mcpManager.getStatus>,
      error: e instanceof Error ? e.message : String(e),
    }
  }
})

ipcMain.handle(
  'voidcast:mcp-status',
  async (
    _evt,
    payload?: {
      projectPath?: string
      ensure?: boolean
      enabledServers?: Record<string, boolean>
      trustedProjectPaths?: string[]
    },
  ) => {
    try {
      const projectPath = mcpProjectPathFromPayload(payload)
      const enabledServers = mcpEnabledMapFromPayload(payload)
      const connectionOpts = mcpConnectionOpts(payload)
      // Without ensure, answer for the caller's project and enabled map rather than
      // whatever the last ensure (possibly another chat) left behind.
      let status: ReturnType<typeof mcpManager.getStatus>
      if (payload?.ensure) {
        await mcpManager.ensureConnected(projectPath || undefined, enabledServers, connectionOpts)
        status = mcpManager.getStatus()
      } else {
        status = await mcpManager.statusFor(
          projectPath || undefined,
          enabledServers,
          connectionOpts,
        )
      }
      const pendingProjectTrust =
        Boolean(projectPath) &&
        projectHasMcpConfigFile(projectPath) &&
        !connectionOpts.allowProjectConfig
      return {
        ok: true as const,
        status,
        configPath: getGlobalMcpConfigPath(),
        pendingProjectTrust,
      }
    } catch (e) {
      return {
        ok: false as const,
        status: [] as ReturnType<typeof mcpManager.getStatus>,
        configPath: getGlobalMcpConfigPath(),
        error: e instanceof Error ? e.message : String(e),
      }
    }
  },
)

ipcMain.handle('voidcast:mcp-open-config', async () => {
  const ensured = await mcpManager.ensureGlobalConfigExists()
  if (!ensured.ok) return { ok: false as const, error: ensured.error }
  try {
    const err = await shell.openPath(ensured.path)
    if (err) return { ok: false as const, path: ensured.path, error: err }
    return { ok: true as const, path: ensured.path }
  } catch (e) {
    return {
      ok: false as const,
      path: ensured.path,
      error: e instanceof Error ? e.message : String(e),
    }
  }
})

ipcMain.handle('voidcast:mcp-stop-all', async () => {
  await mcpManager.stopAll()
  return { ok: true as const }
})

ipcMain.handle('voidcast:mcp-cancel-active-calls', async (_evt, payload?: { ownerId?: string }) => {
  mcpManager.cancelActiveCalls(typeof payload?.ownerId === 'string' ? payload.ownerId : undefined)
  return { ok: true as const }
})

ipcMain.handle('voidcast:mcp-project-config-preview', async (_evt, payload?: McpIpcPayload) => {
  try {
    const projectPath = mcpProjectPathFromPayload(payload)
    if (!projectPath) {
      return { ok: false as const, error: 'Missing project path.' }
    }
    if (!projectHasMcpConfigFile(projectPath)) {
      return { ok: true as const, servers: [] as ReturnType<typeof buildMcpProjectServerPreviews> }
    }
    const projectCfg = await loadProjectMcpConfig(projectPath)
    return {
      ok: true as const,
      servers: buildMcpProjectServerPreviews(projectCfg.mcpServers),
      normalizedProjectPath: normalizeMcpProjectPathResolved(projectPath),
    }
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
      servers: [] as ReturnType<typeof buildMcpProjectServerPreviews>,
    }
  }
})

ipcMain.handle(
  'voidcast:mcp-oauth-sign-in',
  async (_evt, payload?: McpIpcPayload & { serverId?: string }) => {
    const serverId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : ''
    if (!serverId) {
      return {
        ok: false as const,
        status: [] as ReturnType<typeof mcpManager.getStatus>,
        error: 'Missing MCP server id.',
      }
    }
    try {
      const projectPath = mcpProjectPathFromPayload(payload)
      const enabledServers = mcpEnabledMapFromPayload(payload)
      const connectionOpts = mcpConnectionOpts(payload)
      const result = await mcpManager.signInOAuth(
        serverId,
        projectPath || undefined,
        enabledServers,
        connectionOpts,
      )
      if (!result.ok) {
        return {
          ok: false as const,
          status: mcpManager.getStatus(),
          error: result.error,
        }
      }
      return { ok: true as const, status: mcpManager.getStatus() }
    } catch (e) {
      return {
        ok: false as const,
        status: mcpManager.getStatus(),
        error: e instanceof Error ? e.message : String(e),
      }
    }
  },
)

ipcMain.handle(
  'voidcast:mcp-oauth-sign-out',
  async (_evt, payload?: McpIpcPayload & { serverId?: string }) => {
    const serverId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : ''
    if (!serverId) {
      return {
        ok: false as const,
        status: [] as ReturnType<typeof mcpManager.getStatus>,
        error: 'Missing MCP server id.',
      }
    }
    try {
      await mcpManager.signOutOAuth(serverId)
      return { ok: true as const, status: mcpManager.getStatus() }
    } catch (e) {
      return {
        ok: false as const,
        status: mcpManager.getStatus(),
        error: e instanceof Error ? e.message : String(e),
      }
    }
  },
)

ipcMain.handle('voidcast:get-app-version', () => {
  return app.getVersion()
})

// ── Agent Skills (project + ~/.agents|~/.claude|~/.cursor/skills/*/SKILL.md) ─

type AgentSkillSource = 'project' | 'agents' | 'claude' | 'cursor'

type AgentSkillMeta = {
  id: string
  name: string
  description: string
  dirPath: string
  source: AgentSkillSource
}

const GLOBAL_AGENT_SKILL_ROOTS: ReadonlyArray<{
  source: Exclude<AgentSkillSource, 'project'>
  segments: string[]
}> = [{ source: 'agents', segments: ['.agents', 'skills'] }]

/** Project-relative skill roots; scanned first so they override globals. */
const PROJECT_SKILL_ROOT_SEGMENTS: ReadonlyArray<string[]> = [
  ['.cursor', 'skills'],
  ['.claude', 'skills'],
  ['.agents', 'skills'],
  ['skills'],
]

const PROJECT_AGENT_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'] as const

function parseSkillFrontmatterLite(raw: string): { name?: string; description?: string } {
  const text = raw.replace(/^\uFEFF/, '')
  if (!text.startsWith('---')) return {}
  const end = text.indexOf('\n---', 3)
  if (end < 0) return {}
  const fm = text.slice(3, end).replace(/^\r?\n/, '')
  const lines = fm.split(/\r?\n/)

  const readBlock = (startIdx: number): string => {
    const parts: string[] = []
    let j = startIdx
    while (j < lines.length && /^\s+/.test(lines[j] ?? '')) {
      parts.push((lines[j] ?? '').replace(/^\s+/, ''))
      j++
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim()
  }

  const extract = (key: string): string | undefined => {
    const keyRe = new RegExp(`^${key}\\s*:\\s*(.*)$`, 'i')
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i]?.match(keyRe)
      if (!m) continue
      let rest = m[1].trim()
      if (rest === '>' || rest === '|' || rest === '>-' || rest === '|-') {
        return readBlock(i + 1) || undefined
      }
      if (!rest) {
        const next = lines[i + 1]?.trim() ?? ''
        if (next === '>' || next === '|' || next === '>-' || next === '|-') {
          return readBlock(i + 2) || undefined
        }
        if (/^\s+\S/.test(lines[i + 1] ?? '')) return readBlock(i + 1) || undefined
        return undefined
      }
      if (
        (rest.startsWith('"') && rest.endsWith('"') && rest.length >= 2) ||
        (rest.startsWith("'") && rest.endsWith("'") && rest.length >= 2)
      ) {
        rest = rest.slice(1, -1)
      }
      return rest.trim() || undefined
    }
    return undefined
  }

  return { name: extract('name'), description: extract('description') }
}

async function scanSkillRootDir(
  rootDir: string,
  source: AgentSkillSource,
  seen: Set<string>,
  found: AgentSkillMeta[],
): Promise<void> {
  let entries: string[] = []
  try {
    entries = await readdir(rootDir)
  } catch {
    return
  }
  for (const entry of entries) {
    const dirPath = path.join(rootDir, entry)
    let isDir = false
    try {
      isDir = (await stat(dirPath)).isDirectory()
    } catch {
      continue
    }
    if (!isDir) continue
    const skillMd = path.join(dirPath, 'SKILL.md')
    let raw = ''
    try {
      raw = await readFile(skillMd, 'utf8')
    } catch {
      continue
    }
    const fm = parseSkillFrontmatterLite(raw)
    const name = (fm.name || entry).trim()
    if (!name) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    found.push({
      id: name,
      name,
      description: (fm.description || '').trim(),
      dirPath,
      source,
    })
  }
}

async function discoverAgentSkillsFromDisk(projectPath?: string): Promise<AgentSkillMeta[]> {
  const found: AgentSkillMeta[] = []
  const seen = new Set<string>()
  const projectRoot = String(projectPath ?? '').trim()

  if (projectRoot) {
    const rootResolved = path.resolve(projectRoot)
    try {
      if ((await stat(rootResolved)).isDirectory()) {
        for (const segments of PROJECT_SKILL_ROOT_SEGMENTS) {
          await scanSkillRootDir(path.join(rootResolved, ...segments), 'project', seen, found)
        }
      }
    } catch {
      // ignore missing / unreadable project path
    }
  }

  const home = os.homedir()
  for (const root of GLOBAL_AGENT_SKILL_ROOTS) {
    await scanSkillRootDir(path.join(home, ...root.segments), root.source, seen, found)
  }

  found.sort((a, b) => a.name.localeCompare(b.name))
  return found
}

async function readProjectAgentInstructionFiles(
  projectPath: string,
): Promise<{ fileName: string; content: string }[]> {
  const root = path.resolve(projectPath)
  try {
    if (!(await stat(root)).isDirectory()) return []
  } catch {
    return []
  }
  const out: { fileName: string; content: string }[] = []
  for (const fileName of PROJECT_AGENT_INSTRUCTION_FILES) {
    const abs = path.join(root, fileName)
    const resolved = path.resolve(abs)
    if (resolved !== root && !resolved.startsWith(root + path.sep)) continue
    try {
      const content = await readFile(resolved, 'utf8')
      if (content.trim()) out.push({ fileName, content })
    } catch {
      // missing file is fine
    }
  }
  return out
}

ipcMain.handle('voidcast:list-agent-skills', async (_evt, payload?: { projectPath?: string }) => {
  try {
    const projectPath = String(payload?.projectPath ?? '').trim() || undefined
    const skills = await discoverAgentSkillsFromDisk(projectPath)
    return { ok: true as const, skills }
  } catch (e) {
    return {
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
      skills: [] as AgentSkillMeta[],
    }
  }
})

ipcMain.handle(
  'voidcast:read-agent-skill',
  async (_evt, payload: { name?: string; projectPath?: string }) => {
    const want = String(payload?.name ?? '').trim()
    if (!want) return { ok: false as const, error: 'Missing skill name.' }
    try {
      const projectPath = String(payload?.projectPath ?? '').trim() || undefined
      const skills = await discoverAgentSkillsFromDisk(projectPath)
      const skill =
        skills.find((s) => s.name.toLowerCase() === want.toLowerCase()) ??
        skills.find((s) => path.basename(s.dirPath).toLowerCase() === want.toLowerCase())
      if (!skill) {
        return { ok: false as const, error: `Skill not found: ${want}` }
      }
      const skillMd = path.join(skill.dirPath, 'SKILL.md')
      const resolved = path.resolve(skillMd)
      const rootResolved = path.resolve(skill.dirPath)
      if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
        return { ok: false as const, error: 'Invalid skill path.' }
      }
      const content = await readFile(resolved, 'utf8')
      return { ok: true as const, name: skill.name, content, dirPath: skill.dirPath }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  },
)

ipcMain.handle(
  'voidcast:read-project-agent-instructions',
  async (_evt, payload: { projectPath?: string }) => {
    const projectPath = String(payload?.projectPath ?? '').trim()
    if (!projectPath) {
      return {
        ok: false as const,
        error: 'Missing project path.',
        files: [] as { fileName: string; content: string }[],
      }
    }
    try {
      const files = await readProjectAgentInstructionFiles(projectPath)
      return { ok: true as const, files }
    } catch (e) {
      return {
        ok: false as const,
        error: e instanceof Error ? e.message : String(e),
        files: [] as { fileName: string; content: string }[],
      }
    }
  },
)
