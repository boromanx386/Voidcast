import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DiffLines } from '@/components/coding/FilePreview'
import { invokeCodingGit } from '@/lib/codingTools'
import {
  filterGitCommits,
  formatGitRelativeTime,
  parseGitCommitFilesText,
  parseGitLogText,
  type GitCommitEntry,
  type GitCommitFile,
  type GitCommitRef,
} from '@/lib/gitLogParse'
import { gitLetterTextClass } from '@/lib/gitStatusParse'

const PAGE_SIZE = 50

type Props = {
  projectPath: string
  /** Bumps when git state changes elsewhere (agent commit, watcher, panel commit). */
  refreshKey: string
}

/** `git show` prepends the commit message; the panel only wants the diff itself. */
function stripCommitHeader(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n')
  const diffAt = normalized.indexOf('\ndiff --git ')
  if (diffAt >= 0) return normalized.slice(diffAt + 1)
  if (normalized.startsWith('diff --git ')) return normalized
  return normalized
}

function refChipLabel(ref: GitCommitRef): string {
  if (ref.kind === 'head') return `HEAD → ${ref.label}`
  if (ref.kind === 'tag') return `tag: ${ref.label}`
  return ref.label
}

function refChipClass(kind: GitCommitRef['kind']): string {
  switch (kind) {
    case 'head':
      return 'coding-accent-border coding-accent-text'
    case 'tag':
      return 'border-yellow-500/50 text-yellow-300'
    case 'remote':
      return 'border-void-muted/60 text-void-dim'
    default:
      return 'border-void-dim/50 text-void-light'
  }
}

function fileStatsText(file: GitCommitFile): string {
  if (file.additions == null || file.deletions == null) return 'binary'
  return `+${file.additions} −${file.deletions}`
}

export function GitHistory({ projectPath, refreshKey }: Props) {
  const [commits, setCommits] = useState<GitCommitEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [query, setQuery] = useState('')
  const [expandedHash, setExpandedHash] = useState<string | null>(null)
  const [filesByHash, setFilesByHash] = useState<Record<string, GitCommitFile[]>>({})
  const [filesLoading, setFilesLoading] = useState<Record<string, boolean>>({})
  const [filesErrors, setFilesErrors] = useState<Record<string, string>>({})
  const [selectedFile, setSelectedFile] = useState<{ hash: string; path: string } | null>(null)
  const [diffText, setDiffText] = useState('')
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)
  const [copiedHash, setCopiedHash] = useState<string | null>(null)
  const requestRef = useRef(0)
  const prevProjectRef = useRef(projectPath)

  const loadHistory = useCallback(
    async (skip: number, append: boolean) => {
      if (!projectPath) return
      const token = ++requestRef.current
      if (append) setLoadingMore(true)
      else {
        setLoading(true)
        setError(null)
      }
      try {
        const res = await invokeCodingGit(projectPath, {
          mode: 'history',
          logMaxCount: PAGE_SIZE,
          logSkip: skip,
        })
        if (requestRef.current !== token) return
        if (!res.ok) {
          setError(res.text || 'Failed to load history.')
          setHasMore(false)
          if (!append) setCommits([])
          return
        }
        const page = parseGitLogText(res.text)
        setHasMore(page.length === PAGE_SIZE)
        setCommits((prev) => {
          if (!append) return page
          const seen = new Set(prev.map((c) => c.hash))
          return [...prev, ...page.filter((c) => !seen.has(c.hash))]
        })
      } catch {
        if (requestRef.current === token) setError('Failed to load history.')
      } finally {
        if (requestRef.current === token) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [projectPath],
  )

  useEffect(() => {
    if (prevProjectRef.current !== projectPath) {
      prevProjectRef.current = projectPath
      setFilesByHash({})
      setFilesLoading({})
      setFilesErrors({})
      setExpandedHash(null)
      setSelectedFile(null)
      setDiffText('')
      setDiffError(null)
      setQuery('')
    }
    void loadHistory(0, false)
  }, [loadHistory, projectPath, refreshKey])

  const loadFiles = useCallback(
    async (commit: GitCommitEntry) => {
      setFilesLoading((prev) => ({ ...prev, [commit.hash]: true }))
      setFilesErrors((prev) => {
        if (!prev[commit.hash]) return prev
        const next = { ...prev }
        delete next[commit.hash]
        return next
      })
      try {
        const res = await invokeCodingGit(projectPath, {
          mode: 'commitFiles',
          showRef: commit.hash,
        })
        if (!res.ok) {
          setFilesErrors((prev) => ({
            ...prev,
            [commit.hash]: res.text || 'Failed to load files.',
          }))
          return
        }
        setFilesByHash((prev) => ({ ...prev, [commit.hash]: parseGitCommitFilesText(res.text) }))
      } catch {
        setFilesErrors((prev) => ({ ...prev, [commit.hash]: 'Failed to load files.' }))
      } finally {
        setFilesLoading((prev) => ({ ...prev, [commit.hash]: false }))
      }
    },
    [projectPath],
  )

  const toggleCommit = useCallback(
    (commit: GitCommitEntry) => {
      if (expandedHash === commit.hash) {
        setExpandedHash(null)
        return
      }
      setExpandedHash(commit.hash)
      setSelectedFile(null)
      setDiffText('')
      setDiffError(null)
      if (!filesByHash[commit.hash]) void loadFiles(commit)
    },
    [expandedHash, filesByHash, loadFiles],
  )

  const openFileDiff = useCallback(
    async (commit: GitCommitEntry, file: GitCommitFile) => {
      setSelectedFile({ hash: commit.hash, path: file.path })
      setDiffLoading(true)
      setDiffError(null)
      setDiffText('')
      try {
        const res = await invokeCodingGit(projectPath, {
          mode: 'show',
          showRef: commit.hash,
          showPath: file.path,
        })
        if (!res.ok) {
          setDiffError(res.text || 'Failed to load diff.')
          return
        }
        setDiffText(stripCommitHeader(res.text))
      } catch {
        setDiffError('Failed to load diff.')
      } finally {
        setDiffLoading(false)
      }
    },
    [projectPath],
  )

  const copyHash = useCallback(async (commit: GitCommitEntry) => {
    try {
      await navigator.clipboard.writeText(commit.hash)
      setCopiedHash(commit.hash)
      window.setTimeout(() => {
        setCopiedHash((prev) => (prev === commit.hash ? null : prev))
      }, 1200)
    } catch {
      // Clipboard unavailable (e.g. no focus) — the full hash stays in the tooltip.
    }
  }, [])

  const visibleCommits = useMemo(() => filterGitCommits(commits, query), [commits, query])

  if (!projectPath) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center p-4 text-center text-xs text-void-dim">
        No project folder — select one in CODING mode to browse its history.
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden">
      <div className="flex shrink-0 gap-1.5">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter commits…"
          title="Filter loaded commits by message, author, hash or ref"
          className="cyber-input min-w-0 flex-1 px-2 py-1 text-xs"
        />
        <button
          type="button"
          className="cyber-btn shrink-0 px-2 py-1 text-xs disabled:opacity-50"
          disabled={loading || loadingMore}
          onClick={() => void loadHistory(0, false)}
          title="Reload history"
        >
          ⟳
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto pr-0.5">
        {error ? (
          <div className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-xs text-red-300">
            {error}
          </div>
        ) : loading && commits.length === 0 ? (
          <div className="px-1 py-2 text-xs text-void-dim">Loading history…</div>
        ) : commits.length === 0 ? (
          <div className="px-1 py-2 text-xs text-void-dim">No commits yet.</div>
        ) : visibleCommits.length === 0 ? (
          <div className="px-1 py-2 text-xs text-void-dim">No commits match “{query.trim()}”.</div>
        ) : (
          <ul className="flex flex-col">
            {visibleCommits.map((commit, index) => {
              const expanded = expandedHash === commit.hash
              const files = filesByHash[commit.hash]
              const filesError = filesErrors[commit.hash]
              const diffOpen = selectedFile?.hash === commit.hash
              return (
                <li key={commit.hash} className="relative flex gap-2">
                  {/* Single-column graph rail: dot on a vertical line (linear history). */}
                  <div className="relative flex w-4 shrink-0 justify-center" aria-hidden>
                    <span
                      className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-void-muted/40 ${
                        index === visibleCommits.length - 1 ? 'bottom-auto h-3' : ''
                      }`}
                    />
                    <span
                      className={`relative mt-2 h-2 w-2 shrink-0 rounded-full ${
                        commit.isHead
                          ? 'coding-accent-bg'
                          : 'border border-void-dim/70 bg-void-black'
                      }`}
                    />
                  </div>
                  <div className="min-w-0 flex-1 pb-2">
                    <div className="flex items-start gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleCommit(commit)}
                        aria-expanded={expanded}
                        title={`${commit.subject}\n${commit.author}${
                          commit.dateIso ? `\n${new Date(commit.dateIso).toLocaleString()}` : ''
                        }\nClick to ${expanded ? 'collapse' : 'expand'}`}
                        className="min-w-0 flex-1 rounded px-1 py-0.5 text-left transition-colors hover:bg-void-mid/40"
                      >
                        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="min-w-0 truncate text-xs text-void-light">
                            {commit.subject || '(no subject)'}
                          </span>
                          {commit.refs.map((ref) => (
                            <span
                              key={`${ref.kind}:${ref.label}`}
                              className={`shrink-0 rounded border px-1 font-mono text-[9px] leading-tight ${refChipClass(ref.kind)}`}
                            >
                              {refChipLabel(ref)}
                            </span>
                          ))}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[10px] text-void-dim">
                          {commit.author || 'unknown'} · {formatGitRelativeTime(commit.dateIso)}
                          {commit.parents.length > 1
                            ? ` · merge (${commit.parents.length} parents)`
                            : ''}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void copyHash(commit)}
                        title={`Copy full hash\n${commit.hash}`}
                        aria-label={`Copy commit hash ${commit.shortHash}`}
                        className="shrink-0 rounded px-1 py-0.5 font-mono text-[10px] text-void-dim transition-colors hover:bg-void-mid/40 hover:text-void-light"
                      >
                        {copiedHash === commit.hash ? 'copied' : commit.shortHash}
                      </button>
                    </div>

                    {expanded ? (
                      <div className="mt-1 rounded border border-void-muted/30 bg-void-black/25 p-1.5">
                        {filesError ? (
                          <div className="px-1 text-xs text-red-300">{filesError}</div>
                        ) : !files ? (
                          <div className="px-1 text-xs text-void-dim">
                            {filesLoading[commit.hash] ? 'Loading files…' : 'No files.'}
                          </div>
                        ) : files.length === 0 ? (
                          <div className="px-1 text-xs text-void-dim">No files changed.</div>
                        ) : (
                          <ul className="flex flex-col">
                            {files.map((file) => {
                              const active = diffOpen && selectedFile?.path === file.path
                              return (
                                <li key={`${file.status}:${file.path}:${file.previousPath ?? ''}`}>
                                  <button
                                    type="button"
                                    onClick={() => void openFileDiff(commit, file)}
                                    title={
                                      file.previousPath
                                        ? `${file.previousPath} → ${file.path}`
                                        : file.path
                                    }
                                    className={`flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left font-mono text-[11px] transition-colors hover:bg-void-mid/40 ${
                                      active ? 'bg-void-mid/50 text-void-light' : 'text-void-dim'
                                    }`}
                                  >
                                    <span
                                      className={`w-3 shrink-0 text-center font-semibold ${gitLetterTextClass(file.status)}`}
                                    >
                                      {file.status}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">
                                      {file.previousPath ? (
                                        <>
                                          <span className="text-void-dim/70 line-through">
                                            {file.previousPath}
                                          </span>{' '}
                                          → <span className="text-void-light">{file.path}</span>
                                        </>
                                      ) : (
                                        file.path
                                      )}
                                    </span>
                                    <span className="shrink-0 tabular-nums">
                                      {fileStatsText(file)}
                                    </span>
                                  </button>
                                </li>
                              )
                            })}
                          </ul>
                        )}

                        {diffOpen ? (
                          <div className="mt-1.5 overflow-hidden rounded border border-void-muted/40 bg-void-black/40">
                            <div className="flex items-center justify-between gap-2 border-b border-void-muted/30 px-2 py-1">
                              <span
                                className="min-w-0 truncate font-mono text-[10px] text-void-dim"
                                title={selectedFile.path}
                              >
                                {selectedFile.path}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedFile(null)
                                  setDiffText('')
                                  setDiffError(null)
                                }}
                                title="Close diff"
                                aria-label="Close diff"
                                className="shrink-0 rounded px-1 font-mono text-[10px] text-void-dim hover:bg-void-mid/40 hover:text-void-light"
                              >
                                ✕
                              </button>
                            </div>
                            {diffError ? (
                              <div className="px-2 py-1.5 text-xs text-red-300">{diffError}</div>
                            ) : diffLoading ? (
                              <div className="px-2 py-1.5 text-xs text-void-dim">Loading diff…</div>
                            ) : (
                              <div className="max-h-64 overflow-auto font-mono text-xs">
                                {diffText.trim() ? (
                                  <DiffLines content={diffText} />
                                ) : (
                                  <div className="px-2 py-1.5 text-void-dim">
                                    No textual diff for this file.
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {hasMore ? (
        <button
          type="button"
          className="cyber-btn shrink-0 px-2 py-1 text-xs disabled:opacity-50"
          disabled={loadingMore || loading}
          onClick={() => void loadHistory(commits.length, true)}
          title="Load older commits"
        >
          {loadingMore ? 'Loading…' : `Load older (${commits.length} loaded)`}
        </button>
      ) : null}
    </div>
  )
}
