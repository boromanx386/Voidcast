/**
 * Parsers for the GIT panel's structured `git log` output.
 *
 * Main runs `git log --format=%H%x1f%P%x1f%an%x1f%aI%x1f%D%x1f%s%x1e` (unit
 * separator between fields, record separator between commits) so subjects and
 * author names never break parsing. Commit details come from
 * `git show --raw --numstat --format=`, whose raw lines carry the status and
 * paths and whose numstat lines (same order) carry +adds/-dels.
 */

/** One ref pointing at a commit, from `%D` decorations. */
export type GitCommitRef = {
  kind: 'head' | 'detached' | 'branch' | 'remote' | 'tag'
  label: string
}

/** One commit in the GIT history list. */
export type GitCommitEntry = {
  hash: string
  shortHash: string
  parents: string[]
  author: string
  /** ISO-8601 author date (`%aI`), or null when git sent something unparseable. */
  dateIso: string | null
  subject: string
  refs: GitCommitRef[]
  isHead: boolean
}

/** One file touched by a commit (`git show --raw --numstat`). */
export type GitCommitFile = {
  /** Display letter: M, A, D, R, C, T, … */
  status: string
  path: string
  /** Old path for renames/copies. */
  previousPath?: string
  /** null for binary files (numstat reports `-`). */
  additions: number | null
  deletions: number | null
}

const FIELD_SEP = '\x1f'
const RECORD_SEP = '\x1e'

/**
 * Parse a `%D` decoration string (`HEAD -> main, tag: v1.0, origin/main`).
 * Ref names cannot contain spaces, so splitting on `, ` is safe.
 */
export function parseGitDecorations(decorations: string): GitCommitRef[] {
  const refs: GitCommitRef[] = []
  for (const raw of decorations.split(', ')) {
    const token = raw.trim()
    if (!token) continue
    if (token.startsWith('HEAD -> ')) {
      refs.push({ kind: 'head', label: token.slice('HEAD -> '.length).trim() })
    } else if (token === 'HEAD') {
      refs.push({ kind: 'detached', label: 'HEAD' })
    } else if (token.startsWith('tag: ')) {
      refs.push({ kind: 'tag', label: token.slice('tag: '.length).trim() })
    } else if (token.includes('/')) {
      refs.push({ kind: 'remote', label: token })
    } else {
      refs.push({ kind: 'branch', label: token })
    }
  }
  return refs
}

/** Parse the structured history text from main (`history` git mode). */
export function parseGitLogText(text: string): GitCommitEntry[] {
  if (!text || text.trim() === '(no commits)') return []
  const commits: GitCommitEntry[] = []
  for (const rawRecord of text.split(RECORD_SEP)) {
    // git puts a newline after each formatted commit; strip that separator.
    const record = rawRecord.replace(/^\r?\n/, '')
    if (!record.trim()) continue
    const fields = record.split(FIELD_SEP)
    if (fields.length < 6) continue
    const hash = (fields[0] ?? '').trim()
    if (!hash) continue
    const parents = (fields[1] ?? '').split(' ').filter(Boolean)
    const author = (fields[2] ?? '').trim()
    const dateRaw = (fields[3] ?? '').trim()
    const dateIso = dateRaw && Number.isFinite(Date.parse(dateRaw)) ? dateRaw : null
    const refs = parseGitDecorations(fields[4] ?? '')
    // A subject containing the field separator is impossible in practice, but
    // joining the tail keeps it intact if one ever slips through.
    const subject = fields.slice(5).join(FIELD_SEP).trim()
    commits.push({
      hash,
      shortHash: hash.slice(0, 7),
      parents,
      author,
      dateIso,
      subject,
      refs,
      isHead: refs.some((r) => r.kind === 'head' || r.kind === 'detached'),
    })
  }
  return commits
}

/** `2026-12-10T16:00:00+01:00` → `2m ago`, `3h ago`, `2d ago`, `4w ago`, else the date. */
export function formatGitRelativeTime(dateIso: string | null, now: Date = new Date()): string {
  if (!dateIso) return '—'
  const then = Date.parse(dateIso)
  if (!Number.isFinite(then)) return '—'
  const diffMs = now.getTime() - then
  if (diffMs < 45_000) return 'just now'
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  const weeks = Math.floor(days / 7)
  if (weeks < 52) return `${weeks}w ago`
  return dateIso.slice(0, 10)
}

/** Case-insensitive filter over subject, author, hash and ref labels. */
export function filterGitCommits(commits: GitCommitEntry[], query: string): GitCommitEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return commits
  return commits.filter(
    (c) =>
      c.subject.toLowerCase().includes(q) ||
      c.author.toLowerCase().includes(q) ||
      c.hash.toLowerCase().includes(q) ||
      c.refs.some((r) => r.label.toLowerCase().includes(q)),
  )
}

/** Expand numstat's `{old => new}` rename shorthand to the new path. */
function expandNumstatRenamePath(rawPath: string): string {
  const m = rawPath.match(/^(.*)\{([^}]*?) => ([^}]*?)\}(.*)$/)
  if (!m) return rawPath
  return `${m[1] ?? ''}${m[3] ?? ''}${m[4] ?? ''}`
}

/**
 * Parse `git show --root --raw --numstat --format=` output.
 *
 * Raw lines (`:100644 100644 abc def R074<TAB>old<TAB>new`) carry status and
 * paths; numstat lines (`4<TAB>4<TAB>path`) carry the counts, in the same
 * order. The two blocks are collected separately and zipped by index.
 */
export function parseGitCommitFilesText(text: string): GitCommitFile[] {
  const raws: Array<{ status: string; path: string; previousPath?: string }> = []
  const stats: Array<{ additions: number | null; deletions: number | null; rawPath: string }> = []

  for (const line of text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')) {
    if (line.startsWith(':')) {
      const parts = line.split('\t')
      const meta = (parts[0] ?? '').replace(/^:/, '').trim().split(/\s+/)
      const statusToken = meta[meta.length - 1] ?? ''
      const letter = (statusToken[0] ?? 'M').toUpperCase()
      const paths = parts
        .slice(1)
        .map((p) => p.trim())
        .filter(Boolean)
      if ((letter === 'R' || letter === 'C') && paths.length >= 2) {
        raws.push({ status: letter, path: paths[1]!, previousPath: paths[0]! })
      } else if (paths.length >= 1) {
        raws.push({ status: letter, path: paths[0]! })
      }
      continue
    }
    const m = line.match(/^(\d+|-)\t(\d+|-)\t(.*)$/)
    if (m) {
      stats.push({
        additions: m[1] === '-' ? null : Number(m[1]),
        deletions: m[2] === '-' ? null : Number(m[2]),
        rawPath: m[3] ?? '',
      })
    }
  }

  if (raws.length === 0) {
    // Fallback when only numstat is present: the path may use rename shorthand.
    return stats.map((s) => ({
      status: 'M',
      path: expandNumstatRenamePath(s.rawPath),
      additions: s.additions,
      deletions: s.deletions,
    }))
  }

  return raws.map((raw, i) => {
    const stat = stats[i]
    return {
      ...raw,
      additions: stat ? stat.additions : null,
      deletions: stat ? stat.deletions : null,
    }
  })
}
