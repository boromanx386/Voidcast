/**
 * Project-scoped memory: save_memory with scope "project" appends a rule to the open
 * project's AGENTS.md (or CLAUDE.md) instead of global long-term memory, so a rule for
 * one repo is versioned with it, shows up in its diff and never leaks into other chats.
 */

export const PROJECT_MEMORY_HEADING = '## User preferences'

/** AGENTS.md wins over CLAUDE.md, matching the order the instructions are loaded in. */
export function pickProjectMemoryFile(existingFileNames: readonly string[]): string {
  if (existingFileNames.includes('AGENTS.md')) return 'AGENTS.md'
  if (existingFileNames.includes('CLAUDE.md')) return 'CLAUDE.md'
  return 'AGENTS.md'
}

export function normalizeProjectRule(rule: string): string {
  return rule
    .trim()
    .replace(/^[-*•]\s+/, '')
    .replace(/\s+/g, ' ')
}

/**
 * Add `rule` as a bullet under PROJECT_MEMORY_HEADING, creating the section at the end
 * when it is missing. Keeps the file's line endings. `added` is false when the same
 * bullet is already anywhere in the file.
 */
export function appendProjectRule(
  content: string,
  rawRule: string,
): { content: string; added: boolean } {
  const rule = normalizeProjectRule(rawRule)
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const bullet = `- ${rule}`
  const lines = content.split(/\r?\n/)

  const key = bullet.toLowerCase()
  if (lines.some((l) => l.trim().replace(/\s+/g, ' ').toLowerCase() === key)) {
    return { content, added: false }
  }

  const headingIdx = lines.findIndex((l) => l.trim() === PROJECT_MEMORY_HEADING)
  if (headingIdx >= 0) {
    let end = lines.length
    for (let i = headingIdx + 1; i < lines.length; i++) {
      if (/^#{1,2}\s/.test(lines[i]) || lines[i].trim() === '---') {
        end = i
        break
      }
    }
    // Insert right after the section's last non-blank line, so blank lines before the
    // next heading stay where they were.
    let insertAt = headingIdx + 1
    for (let i = end - 1; i > headingIdx; i--) {
      if (lines[i].trim()) {
        insertAt = i + 1
        break
      }
    }
    if (insertAt === headingIdx + 1) {
      const next = lines[insertAt]
      lines.splice(insertAt, 0, '', bullet, ...(next !== undefined && next.trim() ? [''] : []))
    } else {
      lines.splice(insertAt, 0, bullet)
    }
    return { content: lines.join(eol), added: true }
  }

  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  if (lines.length) lines.push('')
  lines.push(PROJECT_MEMORY_HEADING, '', bullet, '')
  return { content: lines.join(eol), added: true }
}
