/**
 * Local-only Claude Agent bridge (experimental, no UI).
 *
 * Serves an Anthropic Messages endpoint on 127.0.0.1 that runs the user's own Claude Code login
 * through the Claude Agent SDK, so Voidcast's Custom provider (API style "Messages") can drive
 * Claude with Voidcast's own tools and agent loop.
 *
 * The SDK owns the model loop, Voidcast owns the tools. Voidcast's tools are handed to Claude as
 * an in-process MCP server whose handlers *hold* each call: the call is streamed back to Voidcast
 * as a `tool_use` block, the HTTP response ends, and the handler only resolves when Voidcast's
 * next request carries the matching `tool_result`.
 *
 * The SDK is not a dependency of the app (about 270 MB with its own `claude`). The bridge only
 * starts when it is installed in ~/.voidcast/claude-agent, so it is off for everyone else:
 *
 *   npm install --prefix ~/.voidcast/claude-agent @anthropic-ai/claude-agent-sdk zod
 *
 * Then sign in once with that folder's `claude auth login` (or any Claude Code on the machine:
 * the login lives in ~/.claude) and point the Custom provider, API style Messages, at
 * http://127.0.0.1:8799/v1.
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

type Json = Record<string, unknown>
type Block = Json & { type?: string }
type Msg = { role: 'user' | 'assistant'; content: string | Block[] }
type ToolDef = { name: string; description?: string; input_schema?: Json }
type CallToolResult = { content: Json[]; isError?: boolean }

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK is loaded at runtime, untyped */
type Sdk = {
  query: (p: { prompt: AsyncIterable<any>; options: any }) => AsyncIterable<any> & {
    interrupt(): Promise<unknown>
    close(): void
  }
  createSdkMcpServer: (o: any) => any
  tool: (name: string, desc: string, shape: any, handler: (args: any) => Promise<any>) => any
  getSessionInfo?: (sessionId: string, options?: any) => Promise<{ sessionId?: string } | undefined>
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const MCP_NAME = 'voidcast'
const MCP_PREFIX = `mcp__${MCP_NAME}__`
// The SDK writes 1-hour cache entries; evicting after 5 idle minutes threw them away and a
// cold start then paid full cache creation for the whole prefix again. 55 min keeps the live
// session inside that window of Anthropic's cache.
const IDLE_MS = 55 * 60_000
const MAX_SESSIONS = 6
// Claude may emit several tool calls in one response; collect the ones the SDK starts together.
const TOOL_BATCH_MS = 60

// Used only when the SDK cannot be asked: Claude Code resolves these aliases itself.
const FALLBACK_MODELS = ['opus', 'sonnet', 'haiku', 'fable']

type ModelEntry = { id: string; display_name: string }
let modelsCache: { at: number; list: ModelEntry[] } | null = null

/**
 * Real model ids the signed-in account offers (claude-opus-5-5, ...), from the SDK. It starts a
 * `claude` process that never sends a prompt, so listing costs no tokens.
 */
async function listModels(): Promise<ModelEntry[]> {
  if (modelsCache && Date.now() - modelsCache.at < 10 * 60_000) return modelsCache.list
  const { sdk } = await loadSdk()
  const idle = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }
  const q = sdk.query({ prompt: idle, options: { tools: [], settingSources: [] } }) as ReturnType<
    Sdk['query']
  > & {
    supportedModels(): Promise<
      Array<{ value?: string; resolvedModel?: string; displayName?: string }>
    >
  }
  try {
    const seen = new Set<string>()
    const list: ModelEntry[] = []
    for (const m of await q.supportedModels()) {
      const id = m.resolvedModel
      // `default` is an alias row; the model's own row carries its real name.
      if (m.value === 'default' || !id || seen.has(id)) continue
      seen.add(id)
      list.push({ id, display_name: m.displayName || id })
    }
    if (!list.length) throw new Error('no models')
    modelsCache = { at: Date.now(), list }
    return list
  } finally {
    q.close()
  }
}

const PORT = 8799

function sdkRoot(): string {
  return path.join(os.homedir(), '.voidcast', 'claude-agent')
}

let sdkPromise: Promise<{ sdk: Sdk; z: any }> | null = null // eslint-disable-line @typescript-eslint/no-explicit-any
function loadSdk() {
  if (!sdkPromise) {
    const root = path.join(sdkRoot(), 'node_modules')
    const sdkFile = path.join(root, '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs')
    const zodFile = path.join(root, 'zod', 'index.js')
    if (!existsSync(sdkFile) || !existsSync(zodFile)) {
      return Promise.reject(
        new Error(
          `Claude Agent SDK not found under ${root}. Run: npm install --prefix "${sdkRoot()}" @anthropic-ai/claude-agent-sdk zod`,
        ),
      )
    }
    sdkPromise = Promise.all([
      import(/* @vite-ignore */ pathToFileURL(sdkFile).href),
      import(/* @vite-ignore */ pathToFileURL(zodFile).href),
    ]).then(([sdk, zod]) => ({ sdk: sdk as Sdk, z: zod.z ?? zod }))
    sdkPromise.catch(() => {
      sdkPromise = null
    })
  }
  return sdkPromise
}

/** Async queue feeding user turns into one long-lived SDK query. */
class InputQueue<T> implements AsyncIterable<T> {
  private items: T[] = []
  private waiters: Array<(r: IteratorResult<T>) => void> = []
  private done = false
  push(item: T) {
    const w = this.waiters.shift()
    if (w) w({ value: item, done: false })
    else this.items.push(item)
  }
  end() {
    this.done = true
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true })
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift()
        if (item !== undefined) return Promise.resolve({ value: item, done: false })
        if (this.done) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise((r) => this.waiters.push(r))
      },
    }
  }
}

type HeldCall = {
  id: string
  name: string
  input: Json
  resolve: (r: CallToolResult) => void
}

type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

type Session = {
  key: string
  /** UUID we pass to the SDK so the transcript on disk has a name we can resume later. */
  sdkSessionId: string
  model: string
  /** output_config.effort the process started with; the SDK cannot change it later. */
  effort: string | undefined
  toolsSig: string
  /** messages.length of the last request this session answered. */
  seenLen: number
  /** True when this process resumed an on-disk transcript instead of starting fresh. */
  resumed: boolean
  input: InputQueue<unknown>
  q: ReturnType<Sdk['query']>
  /** Calls already sent to Voidcast, waiting for tool_result. */
  held: HeldCall[]
  /** Calls the SDK started that are not yet sent. */
  fresh: HeldCall[]
  flushTimer: NodeJS.Timeout | null
  res: http.ServerResponse | null
  started: boolean
  nextIndex: number
  /** SDK stream block index → our block index, per API message. */
  indexMap: Map<number, number>
  usage: Usage
  busy: boolean
  closed: boolean
  lastUsed: number
}

const sessions = new Map<string, Session>()

/**
 * Where an SDK session for a chat lives on disk, so a dead live process can resume its
 * transcript (same native prefix, warm cache) instead of paying a full checkpoint creation.
 * Keyed by the same chat key as the live sessions and persisted under the SDK root, so it
 * survives an app restart. Best effort only: any read/write failure just loses the resume.
 */
type PersistedSession = {
  sdkSessionId: string
  model: string
  effort: string | undefined
  toolsSig: string
  seenLen: number
}

function persistedSessionsPath(): string {
  return path.join(sdkRoot(), 'bridge-sessions.json')
}

function loadPersistedSessions(): Map<string, PersistedSession> {
  const out = new Map<string, PersistedSession>()
  try {
    const raw = JSON.parse(readFileSync(persistedSessionsPath(), 'utf8')) as Record<
      string,
      PersistedSession | undefined
    >
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v.sdkSessionId === 'string' && v.sdkSessionId) out.set(k, v)
    }
  } catch {
    // No store yet, or unreadable: resume simply has nothing to continue.
  }
  return out
}

function savePersistedSessions(store: Map<string, PersistedSession>): void {
  try {
    mkdirSync(sdkRoot(), { recursive: true })
    writeFileSync(persistedSessionsPath(), JSON.stringify(Object.fromEntries(store)), 'utf8')
  } catch {
    // Resume is an optimisation; the checkpoint fallback covers a failed store write.
  }
}

/**
 * The on-disk session a new process may resume for this chat, or undefined when the
 * checkpoint fallback has to carry the history. Resume is only sound when the transcript
 * holds exactly what the last request saw (seenLen <= messages.length, so an edit, a
 * compression or a fresh chat cannot graft a new question onto the old transcript), and
 * when model, effort and tools still match: the SDK fixes all three per process, and a
 * resumed process keeps the tools it was started with, not the ones in this request.
 */
async function resumableFor(
  sdk: Sdk,
  key: string,
  opts: { model: string; effort: string | undefined; toolsSig: string; messagesLen: number },
): Promise<PersistedSession | undefined> {
  const saved = loadPersistedSessions().get(key)
  if (!saved) return undefined
  if (
    saved.model !== opts.model ||
    saved.effort !== opts.effort ||
    saved.toolsSig !== opts.toolsSig
  )
    return undefined
  if (!(saved.seenLen <= opts.messagesLen)) return undefined
  let onDisk = false
  try {
    if (typeof sdk.getSessionInfo === 'function') {
      onDisk = !!(await sdk.getSessionInfo(saved.sdkSessionId, { dir: resumeDir() }))
    } else {
      onDisk = existsSync(resumeTranscriptPath(saved.sdkSessionId))
    }
  } catch {
    onDisk = false
  }
  return onDisk ? saved : undefined
}

/** Claude Code names the project folder after its cwd, with separators turned into dashes. */
function resumeDir(): string {
  return path.join(sdkRoot(), 'work')
}

function resumeTranscriptPath(sessionId: string): string {
  const safeDir = resumeDir().replace(/[^a-zA-Z0-9]/g, '-')
  return path.join(os.homedir(), '.claude', 'projects', safeDir, `${sessionId}.jsonl`)
}

function sha(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24)
}

function blocksOf(content: Msg['content']): Block[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return Array.isArray(content) ? content : []
}

function systemText(system: unknown): string {
  if (typeof system === 'string') return system
  if (Array.isArray(system)) {
    return system
      .map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean)
      .join('\n\n')
  }
  return ''
}

/** Voidcast's history for a fresh Claude session: Claude cannot load history it did not write. */
function checkpointText(messages: Msg[]): string {
  const lines: string[] = []
  for (const m of messages) {
    for (const b of blocksOf(m.content)) {
      if (b.type === 'text' && typeof b.text === 'string') {
        lines.push(`[${m.role}] ${b.text}`)
      } else if (b.type === 'tool_use') {
        lines.push(`[assistant called ${String(b.name)}] ${JSON.stringify(b.input ?? {})}`)
      } else if (b.type === 'tool_result') {
        const c = typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '')
        lines.push(`[tool result] ${c.length > 4000 ? `${c.slice(0, 4000)}…[truncated]` : c}`)
      } else if (b.type === 'image') {
        lines.push(`[${m.role} attached an image]`)
      }
    }
  }
  return `<conversation-checkpoint>\nThe conversation so far, from another model or an earlier session. Continue from it.\n\n${lines.join('\n')}\n</conversation-checkpoint>`
}

function userMessage(content: Block[]) {
  return {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    session_id: '',
    origin: { kind: 'human' },
  }
}

/** Plain user blocks (text and images) Claude accepts as a new turn. */
function userBlocks(content: Msg['content']): Block[] {
  return (
    blocksOf(content)
      .filter((b) => b.type === 'text' || b.type === 'image')
      // The SDK places its own 1h cache breakpoints; Voidcast's 5m ones ahead of them make
      // the API reject the request ("a ttl='1h' block must not come after a ttl='5m' block").
      .map(({ cache_control: _cc, ...rest }) => rest)
  )
}

function toolResultToMcp(b: Block): CallToolResult {
  const out: Json[] = []
  const c = b.content
  if (typeof c === 'string') out.push({ type: 'text', text: c })
  else if (Array.isArray(c)) {
    for (const part of c as Block[]) {
      if (part.type === 'text') out.push({ type: 'text', text: String(part.text ?? '') })
      else if (part.type === 'image') {
        const src = part.source as { data?: string; media_type?: string } | undefined
        if (src?.data) out.push({ type: 'image', data: src.data, mimeType: src.media_type })
      }
    }
  }
  if (!out.length) out.push({ type: 'text', text: '' })
  return { content: out, ...(b.is_error ? { isError: true } : {}) }
}

// ---------- SSE output ----------

function sse(s: Session, event: string, data: Json) {
  if (!s.res || s.res.writableEnded) return
  s.res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`)
}

function ensureStarted(s: Session) {
  if (s.started) return
  s.started = true
  sse(s, 'message_start', {
    message: {
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      model: s.model,
      content: [],
      stop_reason: null,
      usage: { ...s.usage, output_tokens: 0 },
    },
  })
}

function finishResponse(s: Session, stopReason: string) {
  ensureStarted(s)
  sse(s, 'message_delta', {
    delta: { stop_reason: stopReason },
    usage: { output_tokens: s.usage.output_tokens },
  })
  sse(s, 'message_stop', {})
  s.res?.end()
  s.res = null
}

function failResponse(s: Session, message: string) {
  if (s.res && !s.res.writableEnded) {
    if (!s.res.headersSent) {
      s.res.writeHead(500, { 'content-type': 'application/json' })
      s.res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }))
    } else {
      sse(s, 'error', { error: { type: 'api_error', message } })
      s.res.end()
    }
  }
  s.res = null
}

function flushToolCalls(s: Session) {
  s.flushTimer = null
  if (!s.fresh.length) return
  ensureStarted(s)
  for (const call of s.fresh) {
    const index = s.nextIndex++
    sse(s, 'content_block_start', {
      index,
      content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} },
    })
    sse(s, 'content_block_delta', {
      index,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) },
    })
    sse(s, 'content_block_stop', { index })
    s.held.push(call)
  }
  s.fresh = []
  finishResponse(s, 'tool_use')
}

/** Forward text and thinking from the SDK's raw stream; tool_use is sent when a handler runs. */
function onStreamEvent(s: Session, ev: Json) {
  const type = ev.type
  if (type === 'message_start') {
    s.indexMap.clear()
    const u = (ev.message as { usage?: Partial<Usage> } | undefined)?.usage
    if (u) {
      s.usage = {
        input_tokens: u.input_tokens ?? 0,
        output_tokens: 0,
        cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
      }
    }
    return
  }
  if (type === 'message_delta') {
    const u = ev.usage as Partial<Usage> | undefined
    if (typeof u?.output_tokens === 'number') s.usage.output_tokens = u.output_tokens
    return
  }
  const srcIndex = typeof ev.index === 'number' ? ev.index : -1
  if (type === 'content_block_start') {
    const kind = (ev.content_block as Block | undefined)?.type
    if (kind !== 'text' && kind !== 'thinking') return
    ensureStarted(s)
    const index = s.nextIndex++
    s.indexMap.set(srcIndex, index)
    sse(s, 'content_block_start', {
      index,
      content_block:
        kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' },
    })
    return
  }
  const index = s.indexMap.get(srcIndex)
  if (index === undefined) return
  if (type === 'content_block_delta') {
    const d = ev.delta as Block | undefined
    if (d?.type === 'text_delta' || d?.type === 'thinking_delta') {
      sse(s, 'content_block_delta', { index, delta: d })
    }
  } else if (type === 'content_block_stop') {
    sse(s, 'content_block_stop', { index })
  }
}

async function pump(s: Session) {
  try {
    for await (const m of s.q) {
      if (s.closed) break
      if (m?.type === 'system' && m.subtype === 'init') {
        // eslint-disable-next-line no-console -- dev-only bridge, shows which model an alias hit
        console.log(`Voidcast: Claude Agent session "${s.model}" runs ${String(m.model)}`)
      } else if (m?.type === 'stream_event' && m.parent_tool_use_id == null) {
        onStreamEvent(s, m.event as Json)
      } else if (m?.type === 'result') {
        s.busy = false
        s.lastUsed = Date.now()
        if (m.subtype === 'success' && m.is_error && typeof m.result === 'string') {
          // Login and plan-limit problems arrive as an error "success" with only this text.
          failResponse(s, `Claude Agent: ${m.result}`)
        } else if (m.subtype === 'success') finishResponse(s, 'end_turn')
        else {
          const errs = Array.isArray(m.errors) ? m.errors.join('; ') : ''
          failResponse(s, `Claude Agent: ${m.subtype}${errs ? ` — ${errs}` : ''}`)
        }
      }
    }
  } catch (e) {
    failResponse(s, `Claude Agent: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    closeSession(s)
  }
}

function closeSession(s: Session) {
  if (s.closed) return
  s.closed = true
  if (s.flushTimer) clearTimeout(s.flushTimer)
  for (const c of [...s.held, ...s.fresh]) {
    c.resolve({ content: [{ type: 'text', text: 'Cancelled.' }], isError: true })
  }
  s.held = []
  s.fresh = []
  s.input.end()
  try {
    s.q.close()
  } catch {
    // already gone
  }
  if (sessions.get(s.key) === s) sessions.delete(s.key)
  if (s.res) failResponse(s, 'Claude Agent session closed')
}

function effortOf(body: Json): string | undefined {
  const e = (body.output_config as { effort?: unknown } | undefined)?.effort
  return typeof e === 'string' ? e : undefined
}

async function startSession(
  key: string,
  body: Json,
  messages: Msg[],
  resume?: PersistedSession,
): Promise<Session> {
  const { sdk, z } = await loadSdk()
  const tools = (Array.isArray(body.tools) ? body.tools : []) as ToolDef[]
  const model = String(body.model || 'sonnet').replace(/^anthropic\//, '')
  const effort = effortOf(body)
  const toolsSig = sha(tools)
  // A resumed process continues the same on-disk transcript; a fresh one gets a UUID we
  // chose, so the next restart knows which file to resume.
  const sdkSessionId = resume?.sdkSessionId ?? randomUUID()

  const s = {
    key,
    sdkSessionId,
    model,
    effort,
    toolsSig,
    seenLen: messages.length,
    resumed: !!resume,
    input: new InputQueue<unknown>(),
    held: [],
    fresh: [],
    flushTimer: null,
    res: null,
    started: false,
    nextIndex: 0,
    indexMap: new Map(),
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    busy: true,
    closed: false,
    lastUsed: Date.now(),
  } as unknown as Session

  const mcpTools = tools.map((t) => {
    let shape: Json = {}
    try {
      const parsed = z.fromJSONSchema(t.input_schema ?? { type: 'object', properties: {} })
      if (parsed?.shape) shape = parsed.shape
    } catch {
      // keep an empty shape: Claude still sees the description
    }
    return sdk.tool(
      t.name,
      t.description ?? '',
      shape,
      (args: Json) =>
        new Promise<CallToolResult>((resolve) => {
          s.fresh.push({
            id: `toolu_${randomUUID().replace(/-/g, '')}`,
            name: t.name,
            input: args,
            resolve,
          })
          if (!s.flushTimer) s.flushTimer = setTimeout(() => flushToolCalls(s), TOOL_BATCH_MS)
        }),
    )
  })

  const sys = systemText(body.system)
  const note =
    'You are running inside Voidcast, a desktop agent app. Use only the tools Voidcast provides.'
  const workDir = path.join(sdkRoot(), 'work')
  mkdirSync(workDir, { recursive: true })
  const env: Record<string, string | undefined> = {
    ...process.env,
    CLAUDE_AGENT_SDK_CLIENT_APP: 'voidcast',
  }
  // Voidcast compacts and times its own tools; these would fight it.
  delete env.MCP_TOOL_TIMEOUT
  delete env.CLAUDE_CODE_EFFORT_LEVEL
  delete env.CLAUDE_CODE_SIMPLE
  env.DISABLE_AUTO_COMPACT = '1'

  s.q = sdk.query({
    prompt: s.input,
    options: {
      model,
      cwd: workDir,
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: mcpTools.length
        ? {
            [MCP_NAME]: sdk.createSdkMcpServer({
              name: MCP_NAME,
              tools: mcpTools,
              alwaysLoad: true,
              // Voidcast tools can wait on the user (approvals, long commands).
              timeout: 24 * 60 * 60_000,
            }),
          }
        : {},
      allowedTools: tools.map((t) => `${MCP_PREFIX}${t.name}`),
      // Only Voidcast's tools exist, all allowed above; anything else is refused without asking.
      permissionMode: 'dontAsk',
      // Voidcast's own prompt only, as every other model gets it. The claude_code preset added
      // ~4.5k tokens describing tools Claude does not have here.
      systemPrompt: sys || note,
      includePartialMessages: true,
      // Name the transcript we write, or continue the named one: the next cold start then
      // resumes it instead of re-creating the whole prefix as a checkpoint.
      ...(resume ? { resume: resume.sdkSessionId } : { sessionId: sdkSessionId }),
      ...(effort
        ? { effort, thinking: { type: 'adaptive', display: 'summarized' } }
        : { thinking: { type: 'disabled' } }),
      env,
    },
  })

  const last = messages[messages.length - 1]
  const lastUser = userBlocks(last.content)
  const midToolLoop = blocksOf(last.content).some((b) => b.type === 'tool_result')
  const cont: Block = { type: 'text', text: 'Continue.' }
  let first: Block[]
  if (resume) {
    // The transcript already holds every earlier round; only the new question is sent, so
    // the prefix stays identical to the last request and can hit the prompt cache.
    first = lastUser.length ? lastUser : [cont]
  } else if (messages.length === 1) first = lastUser.length ? lastUser : [cont]
  // A restart mid tool loop: the checkpoint carries the tool results too.
  else if (midToolLoop) first = [{ type: 'text', text: checkpointText(messages) }, cont]
  else {
    first = [{ type: 'text', text: checkpointText(messages.slice(0, -1)) }, ...lastUser]
    if (!lastUser.length) first.push(cont)
  }
  s.input.push(userMessage(first))

  sessions.set(key, s)
  // Record where this transcript lives before it produces anything, so even a crash
  // mid-turn can resume what was written instead of re-checkpointing the whole history.
  const store = loadPersistedSessions()
  store.set(key, {
    sdkSessionId,
    model,
    effort,
    toolsSig,
    seenLen: messages.length,
  })
  savePersistedSessions(store)
  void pump(s)
  return s
}

function evictIdle() {
  const now = Date.now()
  for (const s of sessions.values()) {
    if (!s.busy && !s.held.length && now - s.lastUsed > IDLE_MS) closeSession(s)
  }
  if (sessions.size > MAX_SESSIONS) {
    const oldest = [...sessions.values()]
      .filter((s) => !s.busy)
      .sort((a, b) => a.lastUsed - b.lastUsed)
    for (const s of oldest.slice(0, sessions.size - MAX_SESSIONS)) closeSession(s)
  }
}

/** Keep the on-disk seenLen in step with what the live session has answered. */
function rememberSeenLen(s: Session): void {
  const store = loadPersistedSessions()
  const saved = store.get(s.key)
  if (!saved || saved.sdkSessionId !== s.sdkSessionId || saved.seenLen === s.seenLen) return
  store.set(s.key, { ...saved, seenLen: s.seenLen })
  savePersistedSessions(store)
}

function attach(s: Session, res: http.ServerResponse) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  s.res = res
  s.started = false
  s.nextIndex = 0
  s.lastUsed = Date.now()
  // The user stopped the turn in Voidcast: drop the session, the next request starts fresh.
  res.on('close', () => {
    if (s.res === res && !res.writableEnded) {
      s.res = null
      void s.q.interrupt().catch(() => {})
      closeSession(s)
    }
  })
}

async function handleMessages(body: Json, res: http.ServerResponse, chat = '') {
  const messages = (Array.isArray(body.messages) ? body.messages : []) as Msg[]
  if (!messages.length) throw new Error('messages is empty')
  // Cache breakpoints move between rounds; keyed on them, round 2 would start a new session.
  // With a chat id the key is the chat plus the system prompt: the first user message is no
  // good there, because on turn 1 it carries the runtime context and from turn 2 on it is
  // rebuilt without it, so every chat lost its session after one turn. The system prompt
  // keeps compression and other side requests in the same chat on sessions of their own.
  // Without a chat id (older clients) the first message is still the key.
  const key = chat
    ? sha(['chat', chat, systemText(body.system)])
    : sha([
        messages[0]?.role,
        blocksOf(messages[0].content)
          .slice(0, 3)
          .map(({ cache_control: _cc, ...rest }) => rest),
      ])
  const last = messages[messages.length - 1]
  const lastBlocks = blocksOf(last.content)
  const results = last.role === 'user' ? lastBlocks.filter((b) => b.type === 'tool_result') : []
  const toolsSig = sha(Array.isArray(body.tools) ? body.tools : [])

  evictIdle()
  let s = sessions.get(key)
  const model = String(body.model || 'sonnet').replace(/^anthropic\//, '')
  // The SDK fixes model and effort per process: changing either mid-chat needs a new one.
  if (
    s &&
    (s.closed || s.toolsSig !== toolsSig || s.model !== model || s.effort !== effortOf(body))
  ) {
    // eslint-disable-next-line no-console -- dev-only bridge: a reset loses the SDK's cache
    console.log(
      `Voidcast: Claude Agent session reset (closed=${s.closed} tools=${s.toolsSig !== toolsSig} model=${s.model !== model} effort=${s.effort !== effortOf(body)})`,
    )
    closeSession(s)
    s = undefined
  }

  // Tool results for calls this session is holding: resume the SDK where it waits.
  if (s && results.length && s.held.length) {
    const ids = new Set(s.held.map((c) => c.id))
    if (results.every((r) => ids.has(String(r.tool_use_id)))) {
      attach(s, res)
      s.busy = true
      s.seenLen = messages.length
      rememberSeenLen(s)
      const extras = lastBlocks.filter((b) => b.type === 'text' || b.type === 'image')
      results.forEach((r, i) => {
        const idx = s!.held.findIndex((c) => c.id === r.tool_use_id)
        const [call] = s!.held.splice(idx, 1)
        const out = toolResultToMcp(r)
        // Notes Voidcast adds next to tool results (records, recalled images) ride on the last one.
        if (i === results.length - 1) {
          for (const b of extras) {
            if (b.type === 'text') out.content.push({ type: 'text', text: String(b.text ?? '') })
            else {
              const src = b.source as { data?: string; media_type?: string } | undefined
              if (src?.data)
                out.content.push({ type: 'image', data: src.data, mimeType: src.media_type })
            }
          }
        }
        call.resolve(out)
      })
      return
    }
  }

  // A new user turn on a session that finished its last one.
  if (s && !results.length && !s.busy && !s.held.length && messages.length > s.seenLen) {
    attach(s, res)
    s.busy = true
    s.seenLen = messages.length
    rememberSeenLen(s)
    const blocks = userBlocks(last.content)
    s.input.push(userMessage(blocks.length ? blocks : [{ type: 'text', text: 'Continue.' }]))
    return
  }

  // A restart replays the chat as a checkpoint and loses the SDK's cache: say why it happened.
  // Mid tool loop there is nothing to resume: the held calls lived only in the dead process,
  // so the checkpoint (which carries the tool results) is the only way back in.
  const why = !s
    ? sessions.size
      ? 'no session for this chat'
      : 'first request'
    : results.length
      ? `tool results do not match held calls (held ${s.held.length}, results ${results.length})`
      : `busy=${s.busy} held=${s.held.length} seen=${s.seenLen} len=${messages.length}`
  // eslint-disable-next-line no-console -- dev-only bridge, see why a chat lost its session
  console.log(
    `Voidcast: Claude Agent new session (${why}; chat=${chat ? 'yes' : 'no'} sys=${sha(systemText(body.system)).slice(0, 8)})`,
  )
  if (s) closeSession(s)
  const { sdk } = await loadSdk()
  const resume = results.length
    ? undefined
    : await resumableFor(sdk, key, {
        model,
        effort: effortOf(body),
        toolsSig,
        messagesLen: messages.length,
      })
  if (resume) {
    // eslint-disable-next-line no-console -- dev-only bridge: tells a cold start from a checkpoint
    console.log('Voidcast: Claude Agent session resumed from disk')
  }
  const fresh = await startSession(key, body, messages, resume)
  attach(fresh, res)
}

let server: http.Server | null = null

export function startClaudeAgentBridge(): void {
  const sdk = path.join(sdkRoot(), 'node_modules', '@anthropic-ai', 'claude-agent-sdk')
  if (server || !existsSync(sdk)) return
  const port = PORT
  server = http.createServer((req, res) => {
    const url = (req.url || '').replace(/\/+$/, '')
    if (req.method === 'GET' && /\/models$/.test(url)) {
      listModels()
        .catch(() => FALLBACK_MODELS.map((id) => ({ id, display_name: id })))
        .then((list) => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ data: list.map((m) => ({ ...m, type: 'model' })) }))
        })
      return
    }
    if (req.method !== 'POST' || !/\/messages$/.test(url)) {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      let body: Json
      try {
        body = JSON.parse(raw) as Json
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'Invalid JSON' },
          }),
        )
        return
      }
      const chatHeader = req.headers['x-bridge-chat']
      const chat = (Array.isArray(chatHeader) ? chatHeader[0] : chatHeader) ?? ''
      handleMessages(body, res, chat.slice(0, 256)).catch((e) => {
        const message = e instanceof Error ? e.message : String(e)
        console.warn('Voidcast: Claude Agent bridge error:', message)
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }))
        } else if (!res.writableEnded) res.end()
      })
    })
  })
  server.on('error', (e) =>
    console.warn('Voidcast: Claude Agent bridge failed to start:', e.message),
  )
  server.listen(port, '127.0.0.1', () => {
    console.log(
      `Voidcast: Claude Agent bridge on http://127.0.0.1:${port}/v1 (Custom provider, API style Messages)`,
    )
  })
}

export function stopClaudeAgentBridge(): void {
  for (const s of [...sessions.values()]) closeSession(s)
  server?.close()
  server = null
}
