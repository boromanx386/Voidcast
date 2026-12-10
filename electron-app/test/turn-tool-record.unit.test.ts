import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAgentTurnContext } from '../src/lib/buildAgentTurnContext'
import {
  applyTurnSummary,
  buildCodingTurnSummaryDetails,
  emptyCodingContextMemo,
  summarizeCodingTurnEvidence,
} from '../src/lib/codingContextMemo'
import { defaults } from '../src/lib/settings'
import type { UiMessage } from '../src/types/chat'
import { formatTurnToolRecord, recordTurnToolUse } from '../src/lib/turnToolRecord'

const noRepo = {
  filesChanged: 0,
  commandsRun: 0,
  gitMutations: 0,
  hadRepoAction: false,
  hadAnyToolEvents: false,
}

describe('recordTurnToolUse', () => {
  it('counts calls and failures in first-call order', () => {
    let list = recordTurnToolUse([], 'read_file', 'ok')
    list = recordTurnToolUse(list, 'edit_code', 'Error: no match')
    list = recordTurnToolUse(list, 'read_file', 'ok')
    expect(list).toEqual([
      { name: 'read_file', calls: 2, failed: 0 },
      { name: 'edit_code', calls: 1, failed: 1 },
    ])
  })

  it('counts a non-zero shell exit as a failure', () => {
    let list = recordTurnToolUse([], 'execute_command', '$ ls x\nls: x: No such file\n[exit 2]')
    list = recordTurnToolUse(list, 'execute_command', '$ echo ok\nok\n[exit 0]')
    expect(list).toEqual([{ name: 'execute_command', calls: 2, failed: 1 }])
  })

  it('keeps what web-type calls read, skipping failures and repeats', () => {
    let list = recordTurnToolUse([], 'web_search', 'results', { query: 'electron  updater' })
    list = recordTurnToolUse(list, 'scrape_url', 'Error: 404', { url: 'https://a.test/x' })
    list = recordTurnToolUse(list, 'scrape_url', 'page', { url: 'https://a.test/y' })
    list = recordTurnToolUse(list, 'web_search', 'results', { query: 'electron updater' })
    list = recordTurnToolUse(list, 'read_file', 'ok', { path: 'src/a.ts' })
    expect(list).toEqual([
      { name: 'web_search', calls: 2, failed: 0, sources: ['electron updater'] },
      { name: 'scrape_url', calls: 2, failed: 1, sources: ['https://a.test/y'] },
      { name: 'read_file', calls: 1, failed: 0 },
    ])
  })

  it('caps sources per tool and their length', () => {
    let list: ReturnType<typeof recordTurnToolUse> = []
    for (let i = 0; i < 8; i++)
      list = recordTurnToolUse(list, 'web_search', 'r', { query: `q${i}` })
    list = recordTurnToolUse(list, 'scrape_url', 'r', { url: 'x'.repeat(300) })
    expect(list[0].sources).toHaveLength(5)
    expect(list[1].sources?.[0]).toHaveLength(120)
  })
})

describe('formatTurnToolRecord', () => {
  it('is empty for messages without a record', () => {
    expect(formatTurnToolRecord({})).toBe('')
  })

  it('marks a turn that called no tools', () => {
    expect(formatTurnToolRecord({ turnTools: [] })).toBe(
      "<tool_record>Previous assistant turn, from the app's tool log: No tools were called in this turn.</tool_record>",
    )
  })

  it('lists tools with counts and failures', () => {
    expect(
      formatTurnToolRecord({
        turnTools: [
          { name: 'web_search', calls: 1, failed: 0 },
          { name: 'generate_image', calls: 2, failed: 1 },
        ],
      }),
    ).toBe(
      "<tool_record>Previous assistant turn, from the app's tool log: Tools called: web_search, generate_image ×2 (1 failed).</tool_record>",
    )
  })

  it('names the sources next to the tool', () => {
    expect(
      formatTurnToolRecord({
        turnTools: [
          { name: 'web_search', calls: 2, failed: 0, sources: ['electron updater', 'appimage'] },
          { name: 'scrape_url', calls: 1, failed: 0, sources: ['https://a.test/y'] },
        ],
      }),
    ).toBe(
      `<tool_record>Previous assistant turn, from the app's tool log: Tools called: web_search ×2 ["electron updater", "appimage"], scrape_url ["https://a.test/y"].</tool_record>`,
    )
  })

  it('adds project changes for coding turns', () => {
    expect(
      formatTurnToolRecord({
        turnTools: [{ name: 'edit_code', calls: 2, failed: 0 }],
        codingTurnEvidence: {
          ...noRepo,
          filesChanged: 1,
          filePaths: ['src/a.ts'],
          commandsRun: 1,
          commandSummaries: ['npm test'],
          hadRepoAction: true,
          hadAnyToolEvents: true,
        },
      }),
    ).toBe(
      "<tool_record>Previous assistant turn, from the app's tool log: Tools called: edit_code ×2. Project: files changed: src/a.ts; commands run: npm test.</tool_record>",
    )
  })

  it('does not call a web-only coding turn tool-free', () => {
    expect(
      formatTurnToolRecord({
        turnTools: [{ name: 'web_search', calls: 1, failed: 0 }],
        codingTurnEvidence: noRepo,
      }),
    ).toBe(
      "<tool_record>Previous assistant turn, from the app's tool log: Tools called: web_search. Nothing in the project changed.</tool_record>",
    )
  })

  it('older coding messages only claim what the coding log knows', () => {
    expect(formatTurnToolRecord({ codingTurnEvidence: noRepo })).toBe(
      "<tool_record>Previous assistant turn, from the app's tool log: No coding tools were called; nothing in the project changed.</tool_record>",
    )
  })
})

describe('tool record in the next model request', () => {
  beforeEach(() => vi.stubGlobal('window', {}))
  afterEach(() => vi.unstubAllGlobals())

  const project = '/project'
  const edit = 'src/a.ts (lines 3-4)'
  const command = 'npm test → OK: 15 passed'
  const log = {
    events: [
      { kind: 'edit', detail: edit },
      { kind: 'command', detail: command },
      { kind: 'git', detail: 'git_restore src/b.ts' },
    ],
  } as const
  const turnLog = { events: [...log.events] }
  const { text, ...coverage } = buildCodingTurnSummaryDetails({ userGoal: 'test', log: turnLog })
  const memo = applyTurnSummary(emptyCodingContextMemo(project), text, {
    assistantMessageId: 'coding',
    ...coverage,
  })
  const assistant: UiMessage = {
    id: 'coding',
    role: 'assistant',
    content: 'Done',
    codingTurnEvidence: summarizeCodingTurnEvidence(turnLog),
    turnTools: [
      { name: 'edit_code', calls: 1, failed: 0 },
      { name: 'execute_command', calls: 2, failed: 1 },
      { name: 'web_search', calls: 1, failed: 0, sources: ['Electron docs'] },
    ],
  }

  async function request(previous: UiMessage, codingContextMemo = memo, coding = true) {
    const { history } = await buildAgentTurnContext({
      settings: {
        ...defaults,
        skillsEnabled: false,
        mcpEnabled: false,
        toolsEnabled: { ...defaults.toolsEnabled, coding },
      },
      activeHistory: [{ id: 'user', role: 'user', content: 'Test' }, previous],
      text: 'Continue',
      queued: [],
      queuedFiles: [],
      hiddenContextSummary: '',
      contextCompressedThroughIndex: 0,
      imageVisionCache: {},
      codingContextMemo,
      activeSessionUseLongMemory: false,
      codingProjectPath: project,
    })
    const current = history.at(-1)
    if (current?.role !== 'user') throw new Error('Expected the current user message')
    return current.content
  }

  it('sends same-turn edits and outcomes once, retaining counts and unique tool details', async () => {
    const content = await request(assistant)
    expect(content.split(edit)).toHaveLength(2)
    expect(content.split(command)).toHaveLength(2)
    const record = content.match(/<tool_record>.*?<\/tool_record>/)?.[0]
    expect(record).toContain(
      'edit_code, execute_command ×2 (1 failed), web_search ["Electron docs"]',
    )
    expect(record).toContain('git: git_restore src/b.ts')
    expect(record).not.toContain(edit)
    expect(record).not.toContain(command)
  })

  it('keeps the record for another turn or when summary metadata is absent or not sent', async () => {
    const legacy = applyTurnSummary(memo, text)
    for (const content of [
      await request({ ...assistant, id: 'different' }),
      await request(assistant, legacy),
      await request(assistant, memo, false),
    ]) {
      expect(content.match(/<tool_record>.*?<\/tool_record>/)?.[0]).toContain(
        `commands run: ${command}`,
      )
    }
  })

  it('still reports a previous turn with no tools while showing an older coding summary', async () => {
    const content = await request({
      ...assistant,
      id: 'no-tools',
      turnTools: [],
      codingTurnEvidence: noRepo,
    })
    expect(content).toContain('Last coding turn:')
    expect(content).toContain('No tools were called in this turn. Nothing in the project changed.')
  })
})
