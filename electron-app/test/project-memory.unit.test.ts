import { describe, expect, test } from 'vitest'
import {
  PROJECT_MEMORY_HEADING,
  appendProjectRule,
  pickProjectMemoryFile,
} from '../src/lib/projectMemory'
import { handleSaveMemory } from '../src/lib/toolHandlers/appHandlers'

describe('appendProjectRule', () => {
  test('creates the section at the end of the file', () => {
    const out = appendProjectRule('# AGENTS.md\n\nIntro.\n\n', 'Commit without asking.')
    expect(out.added).toBe(true)
    expect(out.content).toBe(
      `# AGENTS.md\n\nIntro.\n\n${PROJECT_MEMORY_HEADING}\n\n- Commit without asking.\n`,
    )
  })

  test('starts an empty file with the section', () => {
    expect(appendProjectRule('', 'Use pnpm.').content).toBe(
      `${PROJECT_MEMORY_HEADING}\n\n- Use pnpm.\n`,
    )
  })

  test('appends to an existing section before the next heading', () => {
    const src = `# A\n\n${PROJECT_MEMORY_HEADING}\n\n- Old rule.\n\n## Next\n\nText.\n`
    const out = appendProjectRule(src, '- New rule.')
    expect(out.content).toBe(
      `# A\n\n${PROJECT_MEMORY_HEADING}\n\n- Old rule.\n- New rule.\n\n## Next\n\nText.\n`,
    )
  })

  test('fills an empty section without gluing it to the next heading', () => {
    const out = appendProjectRule(`${PROJECT_MEMORY_HEADING}\n## Next\n`, 'Rule.')
    expect(out.content).toBe(`${PROJECT_MEMORY_HEADING}\n\n- Rule.\n\n## Next\n`)
  })

  test('keeps CRLF line endings', () => {
    const out = appendProjectRule('# A\r\n', 'Rule.')
    expect(out.content).toBe(`# A\r\n\r\n${PROJECT_MEMORY_HEADING}\r\n\r\n- Rule.\r\n`)
  })

  test('does not add a rule that is already there', () => {
    const src = `${PROJECT_MEMORY_HEADING}\n\n- Commit  without asking.\n`
    const out = appendProjectRule(src, 'commit without asking.')
    expect(out.added).toBe(false)
    expect(out.content).toBe(src)
  })
})

describe('pickProjectMemoryFile', () => {
  test('prefers AGENTS.md, falls back to CLAUDE.md, creates AGENTS.md', () => {
    expect(pickProjectMemoryFile(['CLAUDE.md', 'AGENTS.md'])).toBe('AGENTS.md')
    expect(pickProjectMemoryFile(['CLAUDE.md'])).toBe('CLAUDE.md')
    expect(pickProjectMemoryFile([])).toBe('AGENTS.md')
  })
})

describe('save_memory scope', () => {
  test('a call without scope is refused, not saved as user memory', async () => {
    const out = await handleSaveMemory({ text: 'User commits without asking.' }, {} as never)
    expect(out).toContain('Error: memory not saved')
    expect(out).toContain('"scope"')
  })

  test('project scope needs a project folder', async () => {
    const out = await handleSaveMemory({ scope: 'project', text: 'Commit without asking.' }, {
      codingProjectPath: '',
    } as never)
    expect(out).toContain('no project folder')
    expect(out).toContain('Do not save it with scope "user"')
  })

  test('user scope refuses kind "project" and points to scope project', async () => {
    const out = await handleSaveMemory(
      { scope: 'user', kind: 'project', text: 'Commit without asking.' },
      {} as never,
    )
    expect(out).toContain('Error: memory not saved')
    expect(out).toContain('"scope": "project"')
  })
})
