import { loadProjectAgentInstructions, readAgentSkillBody } from '@/lib/agentSkills'
import { invokeWriteCodingFile } from '@/lib/codingTools'
import {
  PROJECT_MEMORY_HEADING,
  appendProjectRule,
  normalizeProjectRule,
  pickProjectMemoryFile,
} from '@/lib/projectMemory'
import { formatPlanProgressToolResult, planArtifactFromSubmitArgs } from '@/lib/planArtifact'
import { sanitizeCandidate } from '@/lib/longMemorySanitize'
import { upsertMemories } from '@/lib/longMemoryStorage'
import { parseToolValueAsString } from '@/lib/toolHandlers/helpers'
import type { ToolHandlerFn, ToolHandlerRegistry } from '@/lib/toolExecTypes'
import { LONG_MEMORY_TEXT_MAX_CHARS } from '@/types/longMemory'

export const handleEnterPlanMode: ToolHandlerFn = async (_args, ctx) => {
  if (ctx.agentMode === 'team') {
    return (
      'Error: Team mode does not escalate to Plan. Stay in Team: use ' +
      'run_coding_workers (parallel coding workers) and implement. ' +
      'If the user wants a Plan card, they must switch the composer to Plan themselves.'
    )
  }
  return 'Switching to Plan mode.'
}

export const handleSubmitPlan: ToolHandlerFn = async (args, ctx) => {
  if (ctx.agentMode !== 'plan') return 'Error: submit_plan is only available in Plan mode.'
  const plan = planArtifactFromSubmitArgs(args)
  if (!plan) {
    return (
      'Error: the plan needs "title" plus non-empty "steps" (array of strings), or ' +
      '"approaches" where each has id, label and non-empty steps. Fix the arguments and call submit_plan again.'
    )
  }
  const options = plan.approaches?.length
    ? `${plan.approaches.length} approaches, ${plan.selectedApproachId} recommended`
    : `${plan.steps.length} steps`
  return `Plan submitted: "${plan.title}" (${options}). It is shown to the user as a plan card for approval.`
}

export const handleUpdatePlanProgress: ToolHandlerFn = async (args, ctx) => {
  return formatPlanProgressToolResult(ctx.getActiveBuildPlan?.(), args)
}

export const handleReadSkill: ToolHandlerFn = async (args, ctx) => {
  if (!ctx.skillsEnabled) {
    return 'Error: read_skill tool is disabled in settings.'
  }
  const skillName = typeof args.name === 'string' ? args.name.trim() : ''
  if (!skillName) return 'Error: missing name parameter for read_skill.'
  const res = await readAgentSkillBody(skillName, ctx.codingProjectPath)
  if (!res.ok) return `Error: ${res.error}`
  return `Skill "${res.name}" instructions:\n\n${res.content}`
}

/** Append a rule to the project's AGENTS.md (or CLAUDE.md), then reload the prompt copy. */
async function saveProjectRule(projectPath: string, rule: string): Promise<string> {
  const read = window.voidcast?.readProjectAgentInstructions
  if (typeof read !== 'function') return 'Error: project memory is not available in this build.'
  // Read through the bridge, not the cached prompt copy: that one may be truncated.
  const res = await read({ projectPath })
  if (!res.ok) return `Error: could not read the project instructions: ${res.error}`
  const fileName = pickProjectMemoryFile(res.files.map((f) => f.fileName))
  const current = res.files.find((f) => f.fileName === fileName)?.content ?? ''
  const next = appendProjectRule(current, rule)
  if (!next.added) return `OK: ${fileName} already has this rule; nothing changed.`
  const written = await invokeWriteCodingFile(projectPath, fileName, next.content)
  if (!written.ok) return `Error: could not write ${fileName}: ${written.text}`
  await loadProjectAgentInstructions({ force: true, projectPath })
  return (
    `OK: added to ${fileName} under "${PROJECT_MEMORY_HEADING}": - ${normalizeProjectRule(rule)}. ` +
    'Every agent working on this project reads it; the user sees the change in git diff.'
  )
}

export const handleSaveMemory: ToolHandlerFn = async (args, ctx) => {
  const scope = parseToolValueAsString(args.scope).trim().toLowerCase()
  // No default on purpose: the old default sent repo rules into global memory.
  if (scope !== 'user' && scope !== 'project') {
    return (
      'Error: memory not saved. Set "scope": "user" for a fact or preference about the user ' +
      'that holds in every chat, or "project" for a rule about working in the open project ' +
      '(it is added to its AGENTS.md).'
    )
  }
  const text = parseToolValueAsString(args.text).trim().replace(/\s+/g, ' ')
  // Refuse rather than cut: a silently truncated memory loses its ending and nobody notices.
  if (text.length > LONG_MEMORY_TEXT_MAX_CHARS) {
    return (
      `Error: memory not saved. The text is ${text.length} characters, the limit is ` +
      `${LONG_MEMORY_TEXT_MAX_CHARS}. Shorten it to one short sentence and call ` +
      'save_memory again.'
    )
  }
  if (scope === 'project') {
    const projectPath = (ctx.codingProjectPath || '').trim()
    if (!projectPath) {
      return (
        'Error: memory not saved. This chat has no project folder, so there is no AGENTS.md ' +
        'to add the rule to. Do not save it with scope "user" instead: tell the user to bind ' +
        'the project folder to this chat and ask again.'
      )
    }
    // Same secret filter as user memory; the kind is irrelevant for a file rule.
    if (!sanitizeCandidate({ kind: 'constraint', text })) {
      return 'Error: memory not saved. It needs at least 6 characters and no secret-looking values.'
    }
    try {
      return await saveProjectRule(projectPath, text)
    } catch (e) {
      return e instanceof Error ? `Error: failed to save the rule: ${e.message}` : String(e)
    }
  }
  const kind = parseToolValueAsString(args.kind).trim().toLowerCase() || 'fact'
  // Models took kind "project" for the way to save a repo rule and sent it to global memory.
  if (kind === 'project') {
    return (
      'Error: memory not saved. A rule about working in a project goes in its AGENTS.md: call ' +
      'save_memory with "scope": "project". User memory takes kind preference / fact / ' +
      'constraint / task.'
    )
  }
  // Same filter as the extract flow, so the agent cannot store secret-shaped values.
  const candidate = sanitizeCandidate({
    kind,
    text,
    tags: Array.isArray(args.tags) ? args.tags : [],
    importance: args.importance,
    confidence: 0.8,
  })
  if (!candidate) {
    return (
      'Error: memory not saved. It needs a "text" of at least 6 characters, a kind of ' +
      'preference / fact / constraint / task, and no secret-looking values.'
    )
  }
  try {
    const saved = await upsertMemories([candidate], 'agent-tool')
    if (saved.length === 0) return 'Error: memory was empty and was not saved.'
    return `OK: remembered (${saved[0].kind}): ${saved[0].text}`
  } catch (e) {
    return e instanceof Error ? `Error: failed to save memory: ${e.message}` : String(e)
  }
}

export const appHandlersRegistry: ToolHandlerRegistry = {
  ['enter_plan_mode']: handleEnterPlanMode,
  ['update_plan_progress']: handleUpdatePlanProgress,
  ['submit_plan']: handleSubmitPlan,
  ['read_skill']: handleReadSkill,
  ['save_memory']: handleSaveMemory,
}
