import { applySnippetEdit } from '@/lib/codingEol'
import { isFailedExecuteCommandStatus } from '@/lib/codingCommandStream'

export type CodingCommandMemo = {
  command: string
  ok: boolean
  snippet: string
}

export type CodingTurnSummaryCoverage = {
  assistantMessageId: string
  filePaths: string[]
  commandSummaries: string[]
}

export type CodingContextMemo = {
  projectPath: string
  lastDirectory: string
  recentFiles: string[]
  recentSearches: string[]
  recentCommands: CodingCommandMemo[]
  recentGitOps: string[]
  recentFailures: string[]
  /**
   * Compact digest of the last completed coding turn (what changed / failed / agent note).
   * Session-scoped — not written to the project localStorage snapshot.
   */
  lastTurnSummary: string
  lastTurnSummaryCoverage?: CodingTurnSummaryCoverage
  /**
   * Structural digests of recently read/outlined files (cross-turn).
   * Session-scoped — not written to the project localStorage snapshot.
   */
  recentFileDigests: CodingFileDigestEntry[]
}

export type CodingFileDigestEntry = {
  path: string
  digest: string
}

export const CODING_FILE_DIGEST_MAX_ENTRIES = 8
export const CODING_FILE_DIGEST_MAX_CHARS = 400

/** Upsert a path digest into the memo (LRU front). */
export function upsertFileDigest(
  digests: CodingFileDigestEntry[],
  path: string,
  digest: string,
): CodingFileDigestEntry[] {
  const trimmed = path.trim()
  const body = digest.trim().slice(0, CODING_FILE_DIGEST_MAX_CHARS)
  if (!trimmed || !body) return digests
  const without = digests.filter((d) => d.path !== trimmed)
  return [{ path: trimmed, digest: body }, ...without].slice(0, CODING_FILE_DIGEST_MAX_ENTRIES)
}

export function removeFileDigest(
  digests: CodingFileDigestEntry[],
  path: string,
): CodingFileDigestEntry[] {
  return digests.filter((d) => d.path !== path.trim())
}

/** Per-turn working-set cache — survives old-tool-result clearing. */
export type CodingFileCacheEntry = {
  path: string
  content: string
}

export type CodingFileCache = {
  entries: CodingFileCacheEntry[]
}

export const CODING_FILE_CACHE_MAX_FILES = 6
export const CODING_FILE_CACHE_MAX_TOTAL_CHARS = 15_000
export const CODING_FILE_CACHE_MAX_PER_FILE_CHARS = 3_000

export function emptyCodingFileCache(): CodingFileCache {
  return { entries: [] }
}

/** Upsert a file read/edit/write result into the working-set cache. LRU: promoted to front. */
export function upsertCodingFileCache(
  cache: CodingFileCache,
  path: string,
  content: string,
): CodingFileCache {
  const trimmed = path.trim()
  if (!trimmed || !content) return cache
  const capped =
    content.length > CODING_FILE_CACHE_MAX_PER_FILE_CHARS
      ? content.slice(0, CODING_FILE_CACHE_MAX_PER_FILE_CHARS)
      : content
  const without = cache.entries.filter((e) => e.path !== trimmed)
  const entry: CodingFileCacheEntry = { path: trimmed, content: capped }
  const next = [entry, ...without].slice(0, CODING_FILE_CACHE_MAX_FILES)
  // Trim by total char budget (drop oldest entries first).
  let total = 0
  const survivors: CodingFileCacheEntry[] = []
  for (const e of next) {
    total += e.content.length
    if (total > CODING_FILE_CACHE_MAX_TOTAL_CHARS) break
    survivors.push(e)
  }
  return { entries: survivors.slice(0, CODING_FILE_CACHE_MAX_FILES) }
}

/** Remove a path from cache (on edit code or stale read). */
export function invalidateCodingFileCache(cache: CodingFileCache, path: string): CodingFileCache {
  return {
    entries: cache.entries.filter((e) => e.path !== path.trim()),
  }
}

/**
 * After a successful edit_code, patch the working-set cache in memory so the agent
 * does not need to re-read. If the snippet is not in the cached text (partial/stale
 * range), invalidate the entry instead of leaving wrong content.
 */
export function updateCodingFileCacheAfterEdit(
  cache: CodingFileCache,
  path: string,
  findText: string,
  replaceText: string,
  options?: {
    replaceAll?: boolean
    startLine?: number
    endLine?: number
    ignoreWhitespace?: boolean
  },
): CodingFileCache {
  const trimmed = path.trim()
  if (!trimmed) return cache
  const entry = cache.entries.find((e) => e.path === trimmed)
  if (!entry) return cache
  if (!findText) return invalidateCodingFileCache(cache, trimmed)

  const baseOpts = {
    replaceAll: options?.replaceAll === true,
    ignoreWhitespace: options?.ignoreWhitespace === true,
  }

  let applied = applySnippetEdit(entry.content, findText, replaceText, {
    ...baseOpts,
    startLine: options?.startLine,
    endLine: options?.endLine,
  })
  // Cached body may be a range slice — full-file line anchors won't match; retry without them.
  if (!applied.ok && (options?.startLine != null || options?.endLine != null)) {
    applied = applySnippetEdit(entry.content, findText, replaceText, baseOpts)
  }
  if (!applied.ok) return invalidateCodingFileCache(cache, trimmed)
  return upsertCodingFileCache(cache, trimmed, applied.next)
}

/** Build a compact injection block for the working set. Empty string if nothing to inject. */
export function buildWorkingSetHint(
  cache: CodingFileCache,
  /** Paths currently uncleared in tool-result messages — skip these to avoid duplication. */
  unclearedPaths: string[],
): string {
  const toShow = cache.entries.filter((e) => !unclearedPaths.includes(e.path) && e.content.trim())
  if (toShow.length === 0) return ''
  const lines = [
    '[Working memory — files read this turn, still current. Use this instead of re-reading.]',
    ...toShow.map((e) => {
      const label =
        e.content.length >= CODING_FILE_CACHE_MAX_PER_FILE_CHARS
          ? `${e.path} (first ${CODING_FILE_CACHE_MAX_PER_FILE_CHARS} chars cached)`
          : e.path
      return `### ${label}\n${e.content}`
    }),
  ]
  return lines.join('\n\n')
}

export type CodingProjectSnapshot = Pick<
  CodingContextMemo,
  'lastDirectory' | 'recentFiles' | 'recentFailures' | 'recentCommands'
>

const PROJECT_MEMO_STORAGE_KEY = 'voidcast-coding-project-memo-v1'
/** Output kept per command: head + tail, because statuses ("accepted", exit codes) sit at the end. */
const COMMAND_SNIPPET_MAX = 200
const COMMAND_SNIPPET_HEAD = 80
/** Command text in a turn event; long pipelines would otherwise eat the whole output budget. */
const COMMAND_DETAIL_CMD_MAX = 100
const TURN_EVENT_DETAIL_MAX = 220
const FAIL_SNIPPET_MAX = 140
const FAIL_SNIPPET_HEAD = 60
const COMMAND_EVENT_DETAIL_MAX = COMMAND_DETAIL_CMD_MAX + COMMAND_SNIPPET_MAX + 12
/** ~450–500 tokens; keep the next-prompt digest compact. */
export const CODING_TURN_SUMMARY_MAX_CHARS = 1800
const CODING_TURN_LOG_MAX_EVENTS = 40

export type CodingTurnEventKind =
  | 'edit'
  | 'write'
  | 'workers'
  | 'command'
  | 'search'
  | 'git'
  | 'check'
  | 'explore'
  | 'symbols'
  | 'fail'

export type CodingTurnEvidence = {
  filesChanged: number
  filePaths: string[]
  commandsRun: number
  commandSummaries: string[]
  gitMutations: number
  gitSummaries: string[]
  hadAnyToolEvents: boolean
  hadFileMutation: boolean
  hadCommand: boolean
  hadGitMutation: boolean
  hadRepoAction: boolean
}

const EVIDENCE_MAX_PATHS = 8
const EVIDENCE_MAX_COMMANDS = 6
const EVIDENCE_MAX_GIT = 3

/** Git log lines that mutate repo state (not status/diff/log/show). */
export function isGitMutationDetail(detail: string): boolean {
  const d = detail.trim().toLowerCase()
  if (!d) return false
  if (d.startsWith('git_restore')) return true
  if (d.startsWith('git_stash push')) return true
  if (d === 'git_stash pop') return true
  return false
}

export function emptyCodingTurnEvidence(): CodingTurnEvidence {
  return {
    filesChanged: 0,
    filePaths: [],
    commandsRun: 0,
    commandSummaries: [],
    gitMutations: 0,
    gitSummaries: [],
    hadAnyToolEvents: false,
    hadFileMutation: false,
    hadCommand: false,
    hadGitMutation: false,
    hadRepoAction: false,
  }
}

/** Language-neutral digest from turn tool events only (no assistant chat text). */
export function summarizeCodingTurnEvidence(log: CodingTurnLog): CodingTurnEvidence {
  const events = log.events
  if (events.length === 0) return emptyCodingTurnEvidence()

  const filePaths = uniqueDetails(events, 'edit', EVIDENCE_MAX_PATHS)
    .concat(uniqueDetails(events, 'write', EVIDENCE_MAX_PATHS))
    .concat(uniqueDetails(events, 'workers', EVIDENCE_MAX_PATHS))
  const uniqueFilePaths = [...new Set(filePaths)].slice(0, EVIDENCE_MAX_PATHS)

  // Latest commands: after a "continue" the end state of the turn matters more than its start.
  const commandSummaries = uniqueDetails(events, 'command', EVIDENCE_MAX_COMMANDS, true)
  const gitSummaries = events
    .filter((e) => e.kind === 'git' && isGitMutationDetail(e.detail))
    .map((e) => e.detail)
    .filter((d, i, arr) => arr.indexOf(d) === i)
    .slice(0, EVIDENCE_MAX_GIT)

  const hadFileMutation = uniqueFilePaths.length > 0
  const hadCommand = commandSummaries.length > 0
  const hadGitMutation = gitSummaries.length > 0

  return {
    filesChanged: uniqueFilePaths.length,
    filePaths: uniqueFilePaths,
    commandsRun: commandSummaries.length,
    commandSummaries,
    gitMutations: gitSummaries.length,
    gitSummaries,
    hadAnyToolEvents: true,
    hadFileMutation,
    hadCommand,
    hadGitMutation,
    hadRepoAction: hadFileMutation || hadCommand || hadGitMutation,
  }
}

export type CodingTurnEvent = {
  kind: CodingTurnEventKind
  detail: string
}

export type CodingTurnLog = {
  events: CodingTurnEvent[]
}

export function emptyCodingTurnLog(): CodingTurnLog {
  return { events: [] }
}

function pushTurnEvent(
  log: CodingTurnLog,
  kind: CodingTurnEventKind,
  detail: string,
  maxLen = TURN_EVENT_DETAIL_MAX,
): CodingTurnLog {
  const d = detail.trim()
  if (!d) return log
  const event: CodingTurnEvent = { kind, detail: d.slice(0, maxLen) }
  // Drop exact duplicate of the previous event (common with retries).
  const last = log.events[log.events.length - 1]
  if (last && last.kind === event.kind && last.detail === event.detail) return log
  return { events: [...log.events, event].slice(-CODING_TURN_LOG_MAX_EVENTS) }
}

/** Record a coding tool call into the in-turn event log (skips pure reads — noise). */
export function recordCodingToolInTurnLog(
  log: CodingTurnLog,
  name: string,
  args: Record<string, unknown> | undefined,
  result: string,
): CodingTurnLog {
  const failed = isCodingToolFailure(name, result)
  const path = typeof args?.path === 'string' ? args.path.trim() : ''

  if (failed) {
    let label = name
    if (
      path &&
      (name === 'edit_code' ||
        name === 'write_file' ||
        name === 'read_file' ||
        name === 'find_symbols')
    ) {
      label = `${name} (${path})`
    } else if (name === 'execute_command') {
      const c = typeof args?.command === 'string' ? args.command.trim() : ''
      if (c) label = `${name}: ${c.split(/\s+/)[0]}`
      // A command that ran and exited non-zero belongs in the command list too, otherwise
      // "last N commands" silently means "last N successful commands".
      if (c && result.trim().startsWith('$ ')) {
        const cmd = clipText(c.replace(/\s+/g, ' '), COMMAND_DETAIL_CMD_MAX)
        const snip = commandResultSnippet(result)
        log = pushTurnEvent(
          log,
          'command',
          snip ? `${cmd} → FAIL: ${snip}` : `${cmd} → FAIL`,
          COMMAND_EVENT_DETAIL_MAX,
        )
      }
    }
    // Head + tail: the exit status and the real error usually sit at the end.
    const body = headTail(result.trim().replace(/\s+/g, ' '), FAIL_SNIPPET_MAX, FAIL_SNIPPET_HEAD)
    return pushTurnEvent(log, 'fail', `${label}: ${body}`)
  }

  switch (name) {
    case 'edit_code': {
      if (!path) return log
      // Lazy import avoided — formatEditedFileMemoEntry lives in codingEol; use result prefix.
      const edited = result.trim().split(/\r?\n/)[0] || `${path} (edited)`
      return pushTurnEvent(
        log,
        'edit',
        edited.startsWith('Edited ') ? edited.slice('Edited '.length) : edited,
      )
    }
    case 'write_file':
      return path ? pushTurnEvent(log, 'write', `${path} (written)`) : log
    case 'execute_command': {
      const c = typeof args?.command === 'string' ? args.command.trim() : ''
      if (!c) return log
      const cmd = clipText(c.replace(/\s+/g, ' '), COMMAND_DETAIL_CMD_MAX)
      const snip = commandResultSnippet(result)
      return pushTurnEvent(
        log,
        'command',
        snip ? `${cmd} → OK: ${snip}` : `${cmd} → OK`,
        COMMAND_EVENT_DETAIL_MAX,
      )
    }
    case 'search_files': {
      const q = typeof args?.query === 'string' ? args.query.trim() : ''
      return q ? pushTurnEvent(log, 'search', q) : log
    }
    case 'find_symbols': {
      const q = typeof args?.query === 'string' ? args.query.trim() : ''
      const label = path ? (q ? `${path} ? ${q}` : path) : q
      return label ? pushTurnEvent(log, 'symbols', label) : log
    }
    case 'check_types': {
      const first = result.trim().split(/\r?\n/)[0] || 'check_types'
      return pushTurnEvent(log, 'check', first.slice(0, 220))
    }
    case 'git_status':
    case 'git_diff':
    case 'git_log':
    case 'git_show': {
      let label: string = name
      if (name === 'git_diff') {
        const p = typeof args?.path === 'string' ? args.path : ''
        const staged = args?.staged === true
        label = p
          ? `git_diff${staged ? ' --staged' : ''} -- ${p}`
          : `git_diff${staged ? ' --staged' : ''}`
      } else if (name === 'git_log') {
        const p = typeof args?.path === 'string' ? args.path : ''
        label = p ? `git_log -- ${p}` : 'git_log'
      } else if (name === 'git_show') {
        const ref = typeof args?.ref === 'string' ? args.ref : ''
        const p = typeof args?.path === 'string' ? args.path : ''
        label = p ? `git_show ${ref || 'HEAD'} -- ${p}` : `git_show ${ref || 'HEAD'}`
      }
      return pushTurnEvent(log, 'git', label)
    }
    case 'git_restore': {
      const p = typeof args?.path === 'string' ? args.path.trim() : ''
      const toHead = args?.to_head === true
      return p ? pushTurnEvent(log, 'git', `git_restore ${p}${toHead ? ' (HEAD)' : ''}`) : log
    }
    case 'git_stash': {
      const action = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : 'list'
      const p = typeof args?.path === 'string' ? args.path.trim() : ''
      const label =
        action === 'push'
          ? `git_stash push${p ? ` -- ${p}` : ''}`
          : action === 'pop'
            ? `git_stash pop`
            : 'git_stash list'
      return pushTurnEvent(log, 'git', label)
    }
    case 'coding_explore': {
      const goal = typeof args?.goal === 'string' ? args.goal.trim() : ''
      return goal ? pushTurnEvent(log, 'explore', goal.slice(0, 160)) : log
    }
    case 'run_coding_workers': {
      const tasks = args?.tasks
      const count = Array.isArray(tasks) ? tasks.length : 0
      const label = count > 0 ? `workers (${count} task${count === 1 ? '' : 's'})` : 'workers'
      const first = result.trim().split(/\r?\n/)[0] || label
      return pushTurnEvent(log, 'workers', first.slice(0, 220))
    }
    default:
      return log
  }
}

function uniqueDetails(
  events: CodingTurnEvent[],
  kind: CodingTurnEventKind,
  limit: number,
  latest = false,
): string[] {
  const out: string[] = []
  const ordered = latest ? [...events].reverse() : events
  for (const e of ordered) {
    if (e.kind !== kind) continue
    if (out.includes(e.detail)) continue
    out.push(e.detail)
    if (out.length >= limit) break
  }
  // Keep chronological order for display.
  return latest ? out.reverse() : out
}

/**
 * Build a compact next-prompt digest from this turn's tool events + a short reply note.
 * Empty string when nothing actionable happened.
 */
export function buildCodingTurnSummary(params: CodingTurnSummaryParams): string {
  return buildCodingTurnSummaryDetails(params).text
}

type CodingTurnSummaryParams = {
  userGoal: string
  log: CodingTurnLog
  assistantReply?: string
}

export function buildCodingTurnSummaryDetails(params: CodingTurnSummaryParams): {
  text: string
  filePaths: string[]
  commandSummaries: string[]
} {
  const { log } = params
  const filePaths: string[] = []
  const commandSummaries: string[] = []
  if (log.events.length === 0) return { text: '', filePaths, commandSummaries }

  const evidence = summarizeCodingTurnEvidence(log)
  const edits = uniqueDetails(log.events, 'edit', 10)
  const writes = uniqueDetails(log.events, 'write', 8)
  const workers = uniqueDetails(log.events, 'workers', 4)
  const commands = uniqueDetails(log.events, 'command', 6, true)
  const checks = uniqueDetails(log.events, 'check', 3)
  const fails = uniqueDetails(log.events, 'fail', 6)
  const searches = uniqueDetails(log.events, 'search', 4)
  const explores = uniqueDetails(log.events, 'explore', 2)
  const symbols = uniqueDetails(log.events, 'symbols', 4)
  const gitMutations = log.events
    .filter((e) => e.kind === 'git' && isGitMutationDetail(e.detail))
    .map((e) => e.detail)
    .filter((d, i, arr) => arr.indexOf(d) === i)
    .slice(0, 6)

  const hasSignal =
    edits.length +
      writes.length +
      workers.length +
      commands.length +
      checks.length +
      fails.length +
      gitMutations.length >
    0
  if (!hasSignal && searches.length === 0 && explores.length === 0 && symbols.length === 0) {
    return { text: '', filePaths, commandSummaries }
  }

  const goal = params.userGoal.trim().replace(/\s+/g, ' ').slice(0, 160)
  const lines: string[] = ['Last coding turn:']
  if (goal) lines.push(`Goal: ${goal}`)

  const addDetail = (line: string, detail: string, entries: string[]) => {
    lines.push(line)
    // A line cut by the summary budget is not a replacement for the record.
    if (lines.join('\n').length <= CODING_TURN_SUMMARY_MAX_CHARS) entries.push(detail)
  }

  if (edits.length || writes.length || workers.length) {
    lines.push('Changed:')
    for (const e of edits) addDetail(`- edited ${e}`, e, filePaths)
    for (const w of writes) addDetail(`- wrote ${w}`, w, filePaths)
    for (const w of workers) lines.push(`- workers ${w}`)
  }
  if (commands.length) {
    lines.push('Commands:')
    for (const c of commands) addDetail(`- ${c}`, c, commandSummaries)
  }
  if (gitMutations.length) {
    lines.push('Git:')
    for (const g of gitMutations) lines.push(`- ${g}`)
  }
  if (checks.length) {
    lines.push('Checks:')
    for (const c of checks) lines.push(`- ${c}`)
  }
  if (searches.length || explores.length || symbols.length) {
    lines.push('Looked at:')
    for (const s of searches) lines.push(`- search: ${s}`)
    for (const e of explores) lines.push(`- explore: ${e}`)
    for (const s of symbols) lines.push(`- symbols: ${s}`)
  }
  if (fails.length) {
    lines.push('Unresolved failures:')
    for (const f of fails) lines.push(`- ${f}`)
  }

  if (!evidence.hadRepoAction) {
    lines.push('No repo changes this turn (read-only).')
  }

  const reply = (params.assistantReply ?? '').trim().replace(/\s+/g, ' ')
  if (reply && evidence.hadRepoAction) {
    const note = reply.length <= 320 ? reply : `…${reply.slice(-300)}`
    lines.push(`Agent note: ${note}`)
  }

  if (evidence.hadRepoAction) {
    lines.push('Continue from this state; do not redo completed edits unless asked.')
  }
  return {
    text: lines.join('\n').slice(0, CODING_TURN_SUMMARY_MAX_CHARS),
    filePaths,
    commandSummaries,
  }
}

/** User-visible one-line summary for coding turn evidence badge. */
export function formatCodingTurnEvidenceLabel(evidence: CodingTurnEvidence): string {
  if (!evidence.hadAnyToolEvents) {
    return 'No coding tools were called this turn.'
  }
  if (!evidence.hadRepoAction) {
    return 'Read-only this turn — 0 file changes, 0 commands, 0 git actions.'
  }
  const parts: string[] = []
  parts.push(`${evidence.filesChanged} file(s)`)
  parts.push(`${evidence.commandsRun} command(s)`)
  parts.push(`${evidence.gitMutations} git action(s)`)
  return parts.join(' · ')
}

export const CODING_PLAN_HANDOFF_MAX_CHARS = 6000
const PLAN_TOOL_TRAIL_MAX = 20

/** Compact one-line-per-event rendering of the agent round's raw tool log. */
function formatCodingTurnLogTrail(log: CodingTurnLog | undefined): string {
  if (!log || log.events.length === 0) return ''
  const rows: string[] = []
  for (const ev of log.events.slice(-PLAN_TOOL_TRAIL_MAX)) {
    const d = ev.detail.trim()
    if (!d) continue
    switch (ev.kind) {
      case 'search':
        rows.push(`search: "${d}"`)
        break
      case 'symbols':
        rows.push(`symbols: ${d}`)
        break
      case 'explore':
        rows.push(`explore: ${d}`)
        break
      case 'git':
        rows.push(`git: ${d}`)
        break
      case 'command':
        rows.push(`command: ${d}`)
        break
      case 'check':
        rows.push(`check: ${d}`)
        break
      case 'edit':
        rows.push(`edited: ${d}`)
        break
      case 'write':
        rows.push(`wrote: ${d}`)
        break
      case 'fail':
        rows.push(`fail: ${d}`)
        break
      default:
        rows.push(`${ev.kind}: ${d}`)
    }
  }
  return rows.join('\n')
}

/**
 * Compact block injected into a Plan turn after enter_plan_mode so exploration
 * from the aborted agent turn is not discarded. Empty when nothing useful.
 * `toolLog` is the raw agent-round CodingTurnLog — rendered as a concrete
 * "already done, do not repeat" trail so the Plan turn does not re-explore.
 */
export function buildPlanHandoffContextHint(
  memo: CodingContextMemo,
  opts?: { turnSummary?: string; toolLog?: CodingTurnLog },
): string {
  const summary = (opts?.turnSummary ?? memo.lastTurnSummary).trim()
  const digests = memo.recentFileDigests ?? []
  const files = memo.recentFiles ?? []
  const searches = memo.recentSearches ?? []
  const trail = formatCodingTurnLogTrail(opts?.toolLog)
  if (!summary && digests.length === 0 && files.length === 0 && searches.length === 0 && !trail) {
    return ''
  }

  const lines: string[] = [
    'HARD CONSTRAINT — Prior agent-mode exploration for this same user request is attached below.',
    'Do NOT call coding_explore, broad glob_files, full-tree list_directory, or re-read whole files already listed in digests / tool trail / recent files.',
    'Draft the plan immediately from this research. A single targeted find_symbols or range-read is allowed only if a concrete named gap blocks actionable steps.',
  ]
  if (summary) {
    lines.push('', summary)
  }
  if (trail) {
    lines.push('', 'Agent-round tool trail (already done — do NOT repeat these calls):')
    lines.push(trail)
  }
  if (digests.length > 0) {
    lines.push('', 'File digests:')
    for (const d of digests) {
      lines.push(`- ${d.path}: ${d.digest}`)
    }
  } else if (files.length > 0) {
    lines.push('', `Recent files: ${files.join(', ')}`)
  }
  if (searches.length > 0) {
    lines.push(`Recent searches: ${searches.join(' | ')}`)
  }
  return lines.join('\n').slice(0, CODING_PLAN_HANDOFF_MAX_CHARS)
}

/** Min free-text length to keep the agent reply as the handoff draft body (skip thin "entering plan" stubs). */
export const PLAN_HANDOFF_UI_MIN_REPLY_CHARS = 80
export const PLAN_HANDOFF_UI_MAX_CHARS = 2800

/**
 * User-visible draft body for enter_plan_mode handoff.
 * A real agent reply is shown as-is. Otherwise only a one-line notice is produced —
 * the raw research dump (file digests, turn summary, tool trail) is intentionally NOT
 * rendered in chat; it already reaches the planner via buildPlanHandoffContextHint().
 * Returns null when there is nothing useful to show (avoid empty badges).
 */
export function buildPlanHandoffUiDraftContent(params: {
  replyText?: string
  turnSummary?: string
  memo: CodingContextMemo
  toolLog?: CodingTurnLog
}): string | null {
  const reply = (params.replyText ?? '').trim()
  const summary = (params.turnSummary ?? params.memo.lastTurnSummary).trim()
  const digests = params.memo.recentFileDigests ?? []
  const files = params.memo.recentFiles ?? []
  const trail = formatCodingTurnLogTrail(params.toolLog)
  const hasResearch = digests.length > 0 || files.length > 0 || Boolean(trail) || Boolean(summary)
  const keepReply = reply.length >= PLAN_HANDOFF_UI_MIN_REPLY_CHARS

  if (!keepReply && !hasResearch) return null

  if (keepReply) return reply.slice(0, PLAN_HANDOFF_UI_MAX_CHARS)

  const fileCount = digests.length > 0 ? digests.length : files.filter(Boolean).length
  const bits: string[] = []
  if (fileCount > 0) bits.push(`${fileCount} file${fileCount === 1 ? '' : 's'}`)
  if (trail) bits.push('tool trail')
  const detail = bits.length > 0 ? ` (${bits.join(', ')})` : ''
  return `Plan mode — earlier agent-mode research${detail} carried over; the plan is built from it.`
}

export function emptyCodingContextMemo(projectPath = ''): CodingContextMemo {
  return {
    projectPath,
    lastDirectory: '',
    recentFiles: [],
    recentSearches: [],
    recentCommands: [],
    recentGitOps: [],
    recentFailures: [],
    lastTurnSummary: '',
    recentFileDigests: [],
  }
}

function dedupeNonEmpty(values: string[]): string[] {
  return Array.from(new Set(values.map((x) => x.trim()).filter(Boolean)))
}

function normalizeCommandEntry(raw: unknown): CodingCommandMemo | null {
  if (!raw || typeof raw !== 'object') {
    if (typeof raw === 'string' && raw.trim()) {
      return { command: oneLineCommand(raw), ok: true, snippet: '' }
    }
    return null
  }
  const o = raw as Partial<CodingCommandMemo>
  const command = typeof o.command === 'string' ? oneLineCommand(o.command) : ''
  if (!command) return null
  return {
    command,
    ok: o.ok === false ? false : true,
    snippet: typeof o.snippet === 'string' ? o.snippet.slice(0, COMMAND_SNIPPET_MAX) : '',
  }
}

function normalizeSummaryCoverage(raw: unknown): CodingTurnSummaryCoverage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { assistantMessageId, filePaths, commandSummaries } =
    raw as Partial<CodingTurnSummaryCoverage>
  if (typeof assistantMessageId !== 'string' || !assistantMessageId.trim()) return undefined
  if (!Array.isArray(filePaths) || !Array.isArray(commandSummaries)) return undefined
  return {
    assistantMessageId,
    filePaths: filePaths.filter((item) => typeof item === 'string').slice(0, 18),
    commandSummaries: commandSummaries
      .filter((item) => typeof item === 'string')
      .slice(0, EVIDENCE_MAX_COMMANDS),
  }
}

export function normalizeCodingContextMemo(raw: unknown, projectPath: string): CodingContextMemo {
  const base = emptyCodingContextMemo(projectPath)
  if (!raw || typeof raw !== 'object') return base
  const r = raw as Partial<CodingContextMemo>

  const commands: CodingCommandMemo[] = []
  if (Array.isArray(r.recentCommands)) {
    for (const item of r.recentCommands) {
      const entry = normalizeCommandEntry(item)
      if (entry) commands.push(entry)
    }
  }

  return {
    projectPath,
    lastDirectory: typeof r.lastDirectory === 'string' ? r.lastDirectory : '',
    recentFiles: Array.isArray(r.recentFiles)
      ? dedupeNonEmpty(r.recentFiles.filter((x): x is string => typeof x === 'string')).slice(0, 12)
      : [],
    recentSearches: Array.isArray(r.recentSearches)
      ? dedupeNonEmpty(r.recentSearches.filter((x): x is string => typeof x === 'string')).slice(
          0,
          8,
        )
      : [],
    recentCommands: commands.slice(0, 8),
    recentGitOps: Array.isArray(r.recentGitOps)
      ? dedupeNonEmpty(r.recentGitOps.filter((x): x is string => typeof x === 'string')).slice(0, 8)
      : [],
    recentFailures: Array.isArray(r.recentFailures)
      ? dedupeNonEmpty(r.recentFailures.filter((x): x is string => typeof x === 'string')).slice(
          0,
          8,
        )
      : [],
    lastTurnSummary:
      typeof r.lastTurnSummary === 'string'
        ? r.lastTurnSummary.trim().slice(0, CODING_TURN_SUMMARY_MAX_CHARS)
        : '',
    lastTurnSummaryCoverage:
      typeof r.lastTurnSummary === 'string' &&
      r.lastTurnSummary.length <= CODING_TURN_SUMMARY_MAX_CHARS &&
      r.lastTurnSummary.trim()
        ? normalizeSummaryCoverage(r.lastTurnSummaryCoverage)
        : undefined,
    recentFileDigests: Array.isArray(r.recentFileDigests)
      ? r.recentFileDigests
          .filter(
            (d): d is CodingFileDigestEntry =>
              !!d &&
              typeof d === 'object' &&
              typeof (d as CodingFileDigestEntry).path === 'string' &&
              typeof (d as CodingFileDigestEntry).digest === 'string',
          )
          .map((d) => ({
            path: d.path.trim(),
            digest: d.digest.trim().slice(0, CODING_FILE_DIGEST_MAX_CHARS),
          }))
          .filter((d) => d.path && d.digest)
          .slice(0, CODING_FILE_DIGEST_MAX_ENTRIES)
      : [],
  }
}

export function pushRecentUnique(values: string[], next: string, limit = 8): string[] {
  const trimmed = next.trim()
  if (!trimmed) return values
  const without = values.filter((v) => v !== trimmed)
  return [trimmed, ...without].slice(0, limit)
}

export function pushRecentCommand(
  values: CodingCommandMemo[],
  next: CodingCommandMemo,
  limit = 6,
): CodingCommandMemo[] {
  // One line: a heredoc script stored whole was re-sent with every later prompt.
  const command = oneLineCommand(next.command)
  if (!command) return values
  const entry: CodingCommandMemo = {
    command,
    ok: next.ok,
    snippet: next.snippet.slice(0, COMMAND_SNIPPET_MAX),
  }
  const without = values.filter((v) => v.command !== command)
  return [entry, ...without].slice(0, limit)
}

function oneLineCommand(command: string): string {
  return clipText(command.trim().replace(/\s+/g, ' '), COMMAND_DETAIL_CMD_MAX)
}

export function commandResultSnippet(result: string): string {
  const trimmed = result.trim()
  if (!trimmed) return ''
  const lines = trimmed.split(/\r?\n/)
  const raw = lines[0]?.startsWith('$ ') ? lines.slice(1).join('\n').trim() : trimmed
  // "→ OK" already says it succeeded; spend the tail budget on real output.
  const body = raw
    .replace(/\s*\[exit 0\]$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return headTail(body, COMMAND_SNIPPET_MAX, COMMAND_SNIPPET_HEAD)
}

function clipText(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/** Keep the start and the end of `s` within `max` chars. */
function headTail(s: string, max: number, head: number): string {
  if (s.length <= max) return s
  const sep = ' … '
  const tail = max - head - sep.length
  return `${s.slice(0, head).trimEnd()}${sep}${s.slice(-tail).trimStart()}`
}

/** Narrow failure detection for coding context memo (avoid matching arbitrary "not found" in file bodies). */
export function isCodingToolFailure(toolName: string, result: string): boolean {
  const r = result.trim()
  if (!r) return false

  if (r.startsWith('Error:')) return true

  if (toolName === 'execute_command') return !r.startsWith('$ ') || isFailedExecuteCommandStatus(r)
  if (toolName === 'write_file') return !r.startsWith('Saved ')
  if (toolName === 'edit_code') return !r.startsWith('Edited ')
  if (toolName === 'stop_process') return !r.startsWith('Stopped process ')
  if (toolName === 'git_restore') return !/^restored\b/i.test(r)
  if (toolName === 'git_stash') {
    // list may be empty; push/pop success messages vary — treat Error: as failure only below
    if (r.startsWith('Error:')) return true
    if (/^Invalid stash ref/i.test(r)) return true
    if (/failed \(exit/i.test(r)) return true
    return false
  }
  if (toolName === 'coding_explore') {
    return r.startsWith('Error:') || r.includes('\nError:')
  }

  if (r.endsWith(' failed.')) return true
  if (r.startsWith('Target snippet not found')) return true
  if (r.startsWith('find_text must not be empty.')) return true
  if (r.startsWith('File appears to be binary')) return true
  if (r.startsWith('File is too large to read')) return true
  if (r.includes('is available only in Electron desktop')) return true
  if (r.startsWith('Not a git repository.')) return true
  if (r.startsWith('Missing projectPath') || r.startsWith('Missing coding project')) return true
  if (r.startsWith('Path escapes project root')) return true
  if (r.startsWith('Git command timed out')) return true

  return false
}

/**
 * Store a finished turn's summary. Its "Unresolved failures" replace recentFailures:
 * failures from earlier turns were fixed since or are stale, and kept steering the
 * model away from things that work.
 */
export function applyTurnSummary(
  memo: CodingContextMemo,
  summary: string,
  coverage?: CodingTurnSummaryCoverage,
): CodingContextMemo {
  return {
    ...memo,
    lastTurnSummary: summary,
    lastTurnSummaryCoverage: coverage,
    recentFailures: [],
  }
}

/** Path part of a recentFiles entry such as "src/a.ts (edited lines 3-9)". */
export function memoEntryPath(entry: string): string {
  return entry.replace(/\s+\([^)]*\)$/, '').trim()
}

/** Every distinct path the memo carries a digest or a recent-file entry for. */
export function memoTrackedPaths(memo: CodingContextMemo): string[] {
  const paths = [
    ...(memo.recentFileDigests ?? []).map((d) => d.path),
    ...memo.recentFiles.map(memoEntryPath),
  ]
  return dedupeNonEmpty(paths)
}

/** Drop digests and recent-file entries for paths that no longer exist on disk. */
export function dropMemoPaths(
  memo: CodingContextMemo,
  gone: ReadonlySet<string>,
): CodingContextMemo {
  if (gone.size === 0) return memo
  return {
    ...memo,
    recentFileDigests: (memo.recentFileDigests ?? []).filter((d) => !gone.has(d.path)),
    recentFiles: memo.recentFiles.filter((f) => !gone.has(memoEntryPath(f))),
  }
}

/**
 * Tracked paths that no longer exist. `exists` errors count as "still there", so a
 * flaky check never drops a live digest.
 */
export async function findGoneMemoPaths(
  memo: CodingContextMemo,
  exists: (path: string) => Promise<boolean>,
): Promise<Set<string>> {
  const checked = await Promise.all(
    memoTrackedPaths(memo).map(async (p) => [p, await exists(p).catch(() => true)] as const),
  )
  return new Set(checked.filter(([, ok]) => !ok).map(([p]) => p))
}

export function buildCodingMemoHint(
  memo: CodingContextMemo,
  opts?: { buildWithResearch?: boolean },
): string {
  const summary = memo.lastTurnSummary.trim()
  // The last turn's summary already lists its commands; repeat only older ones.
  const commandLines = memo.recentCommands
    .filter((c) => !summary.includes(oneLineCommand(c.command)))
    .map((c) => {
      const status = c.ok ? 'OK' : 'FAIL'
      const tail = c.snippet ? `: ${c.snippet}` : ''
      return `${oneLineCommand(c.command)} → ${status}${tail}`
    })

  const reuseLine = opts?.buildWithResearch
    ? 'These files/searches/digests came from Plan mode — do not re-list the whole tree or run broad coding_explore unless research is missing. Prefer digests + targeted range-reads over re-reading whole files.'
    : 'Prefer reusing this context (digests and any in-turn working memory) before scanning the whole project or re-reading the same files again.'

  const lines: string[] = [
    'Coding context memory from this chat session:',
    `- Active project: ${memo.projectPath || '(not set)'}`,
  ]
  if (memo.lastTurnSummary.trim()) {
    lines.push('', memo.lastTurnSummary.trim(), '')
  }
  // Only digests survive the turn boundary, so these paths must be re-read before exact edits.
  // recentFiles only as fallback when digests empty.
  const coveredPaths =
    memo.recentFileDigests.length > 0
      ? memo.recentFileDigests.map((d) => d.path)
      : memo.recentFiles.filter(Boolean)
  if (coveredPaths.length > 0) {
    lines.push(
      'Files read in earlier turns (only the digests below were kept — read again before edit_code needs exact text):',
      ...coveredPaths.map((p) => `- ${p}`),
      '',
    )
  }
  if (memo.recentFileDigests.length > 0) {
    lines.push(
      'Recent file digests (reuse; prefer find_symbols / range-read only if you need exact text for edit_code):',
      ...memo.recentFileDigests.map((d) => `- ${d.path}: ${d.digest}`),
      '',
    )
  }
  lines.push(
    `- Last listed directory: ${memo.lastDirectory || '(none yet)'}`,
    `- Recently opened/edited files: ${memo.recentFiles.length ? memo.recentFiles.join(', ') : '(none yet)'}`,
    `- Recent searches: ${memo.recentSearches.length ? memo.recentSearches.join(' | ') : '(none yet)'}`,
    `- Recent commands: ${commandLines.length ? commandLines.join(' | ') : '(none yet)'}`,
    `- Recent git operations: ${memo.recentGitOps.length ? memo.recentGitOps.join(' | ') : '(none yet)'}`,
    `- Recent failures: ${memo.recentFailures.length ? memo.recentFailures.join(' | ') : '(none yet)'}`,
    reuseLine,
  )
  return lines.join('\n')
}

function projectMemoKey(projectPath: string): string {
  return projectPath.trim().toLowerCase()
}

function readProjectMemoStore(): Record<string, CodingProjectSnapshot> {
  try {
    const raw = localStorage.getItem(PROJECT_MEMO_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as Record<string, CodingProjectSnapshot>
  } catch {
    return {}
  }
}

export function loadProjectCodingMemo(projectPath: string): CodingContextMemo {
  const path = projectPath.trim()
  if (!path) return emptyCodingContextMemo()
  const store = readProjectMemoStore()
  const snap = store[projectMemoKey(path)]
  if (!snap) return emptyCodingContextMemo(path)
  const normalized = normalizeCodingContextMemo(snap, path)
  return {
    ...emptyCodingContextMemo(path),
    lastDirectory: normalized.lastDirectory,
    recentFiles: normalized.recentFiles,
    recentFailures: normalized.recentFailures,
    recentCommands: normalized.recentCommands,
  }
}

export function saveProjectCodingMemo(projectPath: string, memo: CodingContextMemo): void {
  const path = projectPath.trim()
  if (!path) return
  const normalized = normalizeCodingContextMemo(memo, path)
  const snapshot: CodingProjectSnapshot = {
    lastDirectory: normalized.lastDirectory,
    recentFiles: normalized.recentFiles,
    recentFailures: normalized.recentFailures,
    recentCommands: normalized.recentCommands,
  }
  const store = readProjectMemoStore()
  store[projectMemoKey(path)] = snapshot
  try {
    localStorage.setItem(PROJECT_MEMO_STORAGE_KEY, JSON.stringify(store))
  } catch {
    // ignore quota errors
  }
}

export function resolveMemoForSession(
  session: { codingContextMemo?: CodingContextMemo; codingProjectPath?: string } | undefined,
  projectPath: string,
): CodingContextMemo {
  const path = projectPath.trim()
  if (session?.codingContextMemo && (session.codingProjectPath ?? '').trim() === path && path) {
    return normalizeCodingContextMemo(session.codingContextMemo, path)
  }
  if (path) return loadProjectCodingMemo(path)
  return emptyCodingContextMemo()
}

export function resolveMemoForNewChat(projectPath: string): CodingContextMemo {
  return loadProjectCodingMemo(projectPath)
}

/**
 * Path bound to the session itself (no settings fallback).
 * Empty string = General chat (no project folder).
 * Optional fallback is only used when the session has no bound path (legacy callers).
 */
export function sessionCodingProjectPath(
  session: { codingProjectPath?: string; codingContextMemo?: { projectPath?: string } } | undefined,
  fallbackPath = '',
): string {
  const fromSession = (session?.codingProjectPath ?? '').trim()
  if (fromSession) return fromSession
  const fromMemo = (session?.codingContextMemo?.projectPath ?? '').trim()
  if (fromMemo) return fromMemo
  return fallbackPath.trim()
}

type SessionCodingPatch = {
  id: string
  updatedAt: number
  codingProjectPath?: string
  codingContextMemo?: CodingContextMemo
}

/**
 * Rebind one chat's coding folder, keeping the memo's own contents.
 *
 * The folder belongs to the chat, so binding a folder in chat B must leave chat A's
 * path (and its memo) exactly as it was.
 */
export function patchSessionCodingPath<T extends SessionCodingPatch>(
  sessions: T[],
  sessionId: string,
  projectPath: string,
): T[] {
  const idx = sessions.findIndex((s) => s.id === sessionId)
  if (idx < 0) return sessions
  const trimmed = projectPath.trim()
  const cur = sessions[idx]
  if ((cur.codingProjectPath ?? '') === trimmed) return sessions
  const next = [...sessions]
  next[idx] = {
    ...cur,
    updatedAt: Date.now(),
    codingProjectPath: trimmed || undefined,
    codingContextMemo: normalizeCodingContextMemo(
      cur.codingContextMemo ?? emptyCodingContextMemo(),
      trimmed,
    ),
  }
  return next
}

/** Persist current memo + path onto a session before switching away. */
export function patchSessionCodingState<T extends SessionCodingPatch>(
  sessions: T[],
  sessionId: string,
  projectPath: string,
  memo: CodingContextMemo,
): T[] {
  const idx = sessions.findIndex((s) => s.id === sessionId)
  if (idx < 0) return sessions
  const normalizedMemo = normalizeCodingContextMemo(memo, projectPath)
  const cur = sessions[idx]
  const pathField = projectPath || undefined
  const samePath = (cur.codingProjectPath ?? '') === (pathField ?? '')
  const sameMemo = JSON.stringify(cur.codingContextMemo ?? null) === JSON.stringify(normalizedMemo)
  if (samePath && sameMemo) return sessions
  const next = [...sessions]
  next[idx] = {
    ...cur,
    updatedAt: Date.now(),
    codingProjectPath: pathField,
    codingContextMemo: normalizedMemo,
  }
  return next
}
