import {
  LONG_MEMORY_TEXT_MAX_CHARS,
  type LongMemoryCandidate,
  type LongMemoryKind,
} from '@/types/longMemory'

const allowedKinds = new Set<LongMemoryKind>([
  'preference',
  'project',
  'fact',
  'constraint',
  'task',
])
// Match secret-shaped values, not the words: "token" or "password" alone also hit
// harmless memories ("builds a tokenizer", "uses a password manager") and those were
// dropped silently.
const secretValuePatterns = [
  // Known key prefixes, as a whole word so "task-list" doesn't hit "sk-".
  /\b(?:sk|pk|rk)-[a-z0-9_-]{16,}/i,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abpr]|hf|AIza)_?[a-z0-9_-]{16,}/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bbearer\s+[a-z0-9\-_.=]{16,}/i,
  // A credential word followed by an actual value: "password: hunter2", "api_key=abc…".
  /\b(?:api[_-]?key|token|secret|password|passwd|pwd|lozinka)\s*[:=]\s*\S{6,}/i,
  // Long unbroken string mixing letters and digits. No hyphens, so long kebab-case
  // names like "voidcast-tools-server-linux-x64" don't count.
  /\b(?=\w*\d)(?=\w*[a-z])\w{32,}\b/i,
]

export function sanitizeCandidate(raw: unknown): LongMemoryCandidate | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kind = typeof r.kind === 'string' ? (r.kind.trim().toLowerCase() as LongMemoryKind) : 'fact'
  if (!allowedKinds.has(kind)) return null
  const text = typeof r.text === 'string' ? r.text.trim().replace(/\s+/g, ' ') : ''
  if (!text || text.length < 6) return null
  for (const re of secretValuePatterns) {
    if (re.test(text)) return null
  }
  const tags = Array.isArray(r.tags)
    ? r.tags
        .map((x) => String(x).trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 12)
    : []
  const importance = Number.isFinite(Number(r.importance)) ? Number(r.importance) : 0.5
  const confidence = Number.isFinite(Number(r.confidence)) ? Number(r.confidence) : 0.7
  if (confidence < 0.35) return null
  return {
    kind,
    text: text.slice(0, LONG_MEMORY_TEXT_MAX_CHARS),
    tags,
    importance: Math.max(0, Math.min(1, importance)),
    confidence: Math.max(0, Math.min(1, confidence)),
  }
}
