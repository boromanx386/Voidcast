import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CODING_TRIM_HEAD_CHARS,
  CODING_TRIM_TAIL_CHARS,
  CODING_TRIM_THRESHOLD,
  CODING_TRIM_TOOLS,
  clampExploreMaxRounds,
  isCodingExploreAllowedTool,
  parseCodingExploreAction,
  shouldTrimCodingResult,
  trimNoisyCodingResult,
} from '../src/lib/codingSubAgent'
import { buildToolsList, isPlanModeBlockedTool } from '../src/lib/toolDefinitions'

describe('shouldTrimCodingResult', () => {
  it('returns false when coding context management disabled', () => {
    const raw = 'x'.repeat(CODING_TRIM_THRESHOLD + 10)
    expect(shouldTrimCodingResult('execute_command', raw, false)).toBe(false)
  })

  it('returns false at/below threshold', () => {
    const raw = 'x'.repeat(CODING_TRIM_THRESHOLD)
    expect(shouldTrimCodingResult('execute_command', raw, true)).toBe(false)
  })

  it('returns true above threshold for noisy tools', () => {
    const raw = 'x'.repeat(CODING_TRIM_THRESHOLD + 1)
    for (const name of CODING_TRIM_TOOLS) {
      expect(shouldTrimCodingResult(name, raw, true)).toBe(true)
    }
  })

  it('returns false for tools whose raw output the main agent needs', () => {
    const raw = 'x'.repeat(CODING_TRIM_THRESHOLD + 100)
    expect(shouldTrimCodingResult('edit_code', raw, true)).toBe(false)
    expect(shouldTrimCodingResult('write_file', raw, true)).toBe(false)
    expect(shouldTrimCodingResult('web_search', raw, true)).toBe(false)
    expect(shouldTrimCodingResult('read_file', raw, true)).toBe(false)
    expect(shouldTrimCodingResult('list_directory', raw, true)).toBe(false)
    expect(shouldTrimCodingResult('git_diff', raw, true)).toBe(false)
    expect(shouldTrimCodingResult('git_show', raw, true)).toBe(false)
  })
})

describe('trimNoisyCodingResult', () => {
  it('passthrough when at/below threshold', () => {
    const raw = 'a'.repeat(CODING_TRIM_THRESHOLD)
    expect(trimNoisyCodingResult(raw)).toBe(raw)
  })

  it('keeps head and tail with omitted marker', () => {
    const raw = `HEAD${'m'.repeat(CODING_TRIM_THRESHOLD * 2)}TAIL`
    const out = trimNoisyCodingResult(raw)
    expect(out.startsWith(raw.slice(0, CODING_TRIM_HEAD_CHARS))).toBe(true)
    expect(out.endsWith(raw.slice(-CODING_TRIM_TAIL_CHARS))).toBe(true)
    expect(out).toContain('chars omitted')
    expect(out.length).toBeLessThan(raw.length)
  })

  it('preserves errors at the end of command output', () => {
    const raw = `${'log line\n'.repeat(2000)}ERROR: build failed at src/x.ts:12`
    const out = trimNoisyCodingResult(raw)
    expect(out).toContain('ERROR: build failed at src/x.ts:12')
  })
})

describe('coding explore allowlist / parse', () => {
  it('allows only read-only coding tools', () => {
    expect(isCodingExploreAllowedTool('search_files')).toBe(true)
    expect(isCodingExploreAllowedTool('read_file')).toBe(true)
    expect(isCodingExploreAllowedTool('check_types')).toBe(true)
    expect(isCodingExploreAllowedTool('list_processes')).toBe(true)
    expect(isCodingExploreAllowedTool('read_process_output')).toBe(true)
    expect(isCodingExploreAllowedTool('find_symbols')).toBe(true)
    expect(isCodingExploreAllowedTool('write_file')).toBe(false)
    expect(isCodingExploreAllowedTool('edit_code')).toBe(false)
    expect(isCodingExploreAllowedTool('execute_command')).toBe(false)
    expect(isCodingExploreAllowedTool('stop_process')).toBe(false)
    expect(isCodingExploreAllowedTool('coding_explore')).toBe(false)
  })

  it('clamps max rounds', () => {
    expect(clampExploreMaxRounds(undefined)).toBe(8)
    expect(clampExploreMaxRounds(3)).toBe(3)
    expect(clampExploreMaxRounds(99)).toBe(12)
    expect(clampExploreMaxRounds(0)).toBe(1)
  })

  it('parses tool JSON', () => {
    const a = parseCodingExploreAction(
      '{"tool":"search_files","args":{"query":"foo","path_prefix":"src"}}',
    )
    expect(a.kind).toBe('tool')
    if (a.kind === 'tool') {
      expect(a.call.tool).toBe('search_files')
      expect(a.call.args.query).toBe('foo')
    }
  })

  it('prefers tool over digest when both present', () => {
    const a = parseCodingExploreAction(
      '{"tool":"read_file","args":{"path":"a.ts"},"digest":"should ignore"}',
    )
    expect(a.kind).toBe('tool')
    if (a.kind === 'tool') expect(a.call.tool).toBe('read_file')
  })

  it('parses done digest', () => {
    const a = parseCodingExploreAction('{"done":true,"digest":"Found X in src/a.ts"}')
    expect(a.kind).toBe('done')
    if (a.kind === 'done') expect(a.digest).toContain('Found X')
  })

  it('rejects write tool names via allowlist even if parsed', () => {
    const a = parseCodingExploreAction('{"tool":"write_file","args":{"path":"x"}}')
    expect(a.kind).toBe('tool')
    if (a.kind === 'tool') {
      expect(isCodingExploreAllowedTool(a.call.tool)).toBe(false)
    }
  })
})

describe('buildToolsList coding_explore', () => {
  const codingEnabled = {
    webSearch: false,
    youtube: false,
    scrape: false,
    pdf: false,
    runwareImage: false,
    runwareMusic: false,
    tts: false,
    coding: true,
    enterPlan: false,
  }

  describe('execute_command shell note', () => {
    afterEach(() => vi.unstubAllGlobals())
    const execDescription = () =>
      buildToolsList(codingEnabled as never, false).find(
        (t) => t.function.name === 'execute_command',
      )?.function.description ?? ''

    it('tells the model it is on cmd.exe on a Windows host', () => {
      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron',
      })
      const d = execDescription()
      expect(d).toContain('Shell: cmd.exe (Windows), not bash.')
    })

    it('adds nothing on Linux or macOS', () => {
      vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Electron' })
      expect(execDescription()).not.toContain('Shell:')
    })

    // Last: the kind main reports is cached for the session.
    it('names Git Bash when main found it', () => {
      vi.stubGlobal('navigator', {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron',
      })
      vi.stubGlobal('window', { voidcast: { codingShellKind: () => 'bash' } })
      const d = execDescription()
      expect(d).toContain('Shell: Git Bash on Windows')
      expect(d).not.toContain('cmd.exe')
    })
  })

  it('omits coding_explore when subAgentCodingEnabled is false', () => {
    const tools = buildToolsList(codingEnabled as never, false, {
      subAgentCodingEnabled: false,
    })
    expect(tools.some((t) => t.function.name === 'coding_explore')).toBe(false)
  })

  it('includes coding_explore when subAgentCodingEnabled is true', () => {
    const tools = buildToolsList(codingEnabled as never, false, {
      subAgentCodingEnabled: true,
    })
    const explore = tools.find((t) => t.function.name === 'coding_explore')
    expect(explore).toBeTruthy()
    expect(explore?.function.parameters.required).toContain('goal')
  })

  it('keeps coding_explore in plan mode', () => {
    const tools = buildToolsList(codingEnabled as never, false, {
      agentMode: 'plan',
      subAgentCodingEnabled: true,
    })
    expect(tools.some((t) => t.function.name === 'coding_explore')).toBe(true)
    expect(tools.some((t) => t.function.name === 'list_processes')).toBe(true)
    expect(tools.some((t) => t.function.name === 'read_process_output')).toBe(true)
    expect(tools.some((t) => t.function.name === 'execute_command')).toBe(false)
    expect(tools.some((t) => t.function.name === 'stop_process')).toBe(false)
    expect(tools.some((t) => t.function.name === 'write_file')).toBe(false)
  })

  it('exposes process tools outside plan mode', () => {
    const tools = buildToolsList(codingEnabled as never, false)
    expect(tools.some((t) => t.function.name === 'list_processes')).toBe(true)
    expect(tools.some((t) => t.function.name === 'read_process_output')).toBe(true)
    expect(tools.some((t) => t.function.name === 'stop_process')).toBe(true)
  })

  it('drops coding tools when the chat has no project folder (General chat)', () => {
    const tools = buildToolsList(codingEnabled as never, false, { codingProjectPath: '' })
    const names = tools.map((t) => t.function.name)
    expect(names).not.toContain('read_file')
    expect(names).not.toContain('edit_code')
    expect(names).not.toContain('execute_command')
    expect(names).not.toContain('git_status')
    // Non-coding tools stay available in a folder-less chat.
    expect(names).toContain('image_recall')
  })

  it('drops run_coding_workers and coding_explore when there is no project folder', () => {
    const tools = buildToolsList(codingEnabled as never, false, {
      agentMode: 'team',
      subAgentCodingEnabled: true,
      codingProjectPath: '',
    })
    const names = tools.map((t) => t.function.name)
    expect(names).not.toContain('run_coding_workers')
    expect(names).not.toContain('coding_explore')
  })

  it('keeps coding tools when a project folder is bound', () => {
    const tools = buildToolsList(codingEnabled as never, false, {
      codingProjectPath: 'Q:\\some\\project',
    })
    expect(tools.some((t) => t.function.name === 'read_file')).toBe(true)
    expect(tools.some((t) => t.function.name === 'execute_command')).toBe(true)
  })

  it('keeps coding tools when the caller does not state a folder (workers/tests)', () => {
    const tools = buildToolsList(codingEnabled as never, false)
    expect(tools.some((t) => t.function.name === 'read_file')).toBe(true)
  })
})

describe('buildToolsList image_recall vs runware', () => {
  const noImageTools = {
    webSearch: false,
    youtube: false,
    scrape: false,
    pdf: false,
    runwareImage: false,
    runwareMusic: false,
    tts: false,
    coding: false,
    enterPlan: false,
  }

  it('exposes image_recall when Runware image tool is disabled', () => {
    const tools = buildToolsList(noImageTools as never, false)
    expect(tools.some((t) => t.function.name === 'image_recall')).toBe(true)
    expect(tools.some((t) => t.function.name === 'generate_image')).toBe(false)
    expect(tools.some((t) => t.function.name === 'edit_image_runware')).toBe(false)
  })

  it('exposes generate/edit with image_recall when Runware is enabled', () => {
    const tools = buildToolsList({ ...noImageTools, runwareImage: true } as never, false)
    expect(tools.some((t) => t.function.name === 'image_recall')).toBe(true)
    expect(tools.some((t) => t.function.name === 'generate_image')).toBe(true)
    expect(tools.some((t) => t.function.name === 'edit_image_runware')).toBe(true)
  })

  it('keeps image_recall in plan mode without generate/edit', () => {
    const tools = buildToolsList({ ...noImageTools, runwareImage: true } as never, false, {
      agentMode: 'plan',
    })
    expect(tools.some((t) => t.function.name === 'image_recall')).toBe(true)
    expect(tools.some((t) => t.function.name === 'generate_image')).toBe(false)
    expect(tools.some((t) => t.function.name === 'edit_image_runware')).toBe(false)
  })
})

describe('buildToolsList generate_tts', () => {
  const base = {
    webSearch: false,
    youtube: false,
    scrape: false,
    pdf: false,
    runwareImage: false,
    runwareMusic: false,
    tts: true,
    coding: false,
    enterPlan: false,
  }

  it('exposes generate_tts when enabled', () => {
    const tools = buildToolsList(base as never, false)
    expect(tools.some((t) => t.function.name === 'generate_tts')).toBe(true)
  })

  it('blocks generate_tts in plan and ask modes', () => {
    for (const agentMode of ['plan', 'ask'] as const) {
      const tools = buildToolsList(base as never, false, { agentMode })
      expect(tools.some((t) => t.function.name === 'generate_tts')).toBe(false)
      expect(isPlanModeBlockedTool('generate_tts')).toBe(true)
    }
  })
})
