import * as fs from "node:fs"
import * as path from "node:path"
import type { OpenCodeStorageRoots, SessionMetadata, StoredMessageMeta, StoredToolPart } from "./session"
import { getMessageDir, readMainSessionMetas } from "./session"
import { readAllSessionMetas } from "./background-tasks"
import {
  readAllSessionMetasSqlite,
  readAssistantAgentCountsSqlite,
  readMainSessionMetasSqlite,
  readMessageErrorCountsSqlite,
  readToolErrorCountsSqlite,
  readToolInvocationsSqlite,
  type SqliteReadFailureReason,
  type ToolInvocationRow,
} from "./storage-backend"
import { canonicalizeRoleSlug } from "./agent-roles"

export type InsightsWindowKey = "1h" | "24h" | "7d" | "all"

export const INSIGHTS_WINDOWS: Record<InsightsWindowKey, number | null> = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "7d": 604_800_000,
  all: null,
}

export function parseInsightsWindowKey(value: unknown): InsightsWindowKey {
  return value === "1h" || value === "24h" || value === "7d" || value === "all" ? value : "24h"
}

export type SubagentRoleStat = {
  role: string
  runs: number
  avgDurationMs: number | null
  totalDurationMs: number
}

export type MainRoleStat = {
  role: string
  messages: number
}

export type SkillStat = {
  name: string
  count: number
  lastUsedAtMs: number | null
}

export type DelegationStat = {
  agent: string
  count: number
}

export type ToolErrorStat = {
  tool: string
  count: number
}

export type MessageErrorStat = {
  /** Error class name only (e.g. "APIError") — never the error message. */
  name: string
  count: number
}

export type InsightsPayload = {
  windowKey: InsightsWindowKey
  windowMs: number | null
  serverNowMs: number
  subagentRoles: SubagentRoleStat[]
  mainRoles: MainRoleStat[]
  skills: SkillStat[]
  delegations: DelegationStat[]
  toolErrors: ToolErrorStat[]
  messageErrors: MessageErrorStat[]
  totals: {
    subagentRuns: number
    mainMessages: number
    skillCalls: number
    delegations: number
    toolErrors: number
    messageErrors: number
  }
  truncated: boolean
}

export type InsightsResult =
  | { ok: true; value: InsightsPayload }
  | { ok: false; reason: SqliteReadFailureReason }

const TASK_TOOL_NAMES = ["delegate_task", "task", "call_omo_agent", "background_task"]
const SKILL_TOOL_NAME = "skill"
const NAME_MAX = 60
const SUBAGENT_TITLE_PATTERN = /\(@([^\s)]+) subagent\)\s*$/

/** Raw observations extracted by a storage backend; aggregated by computeInsights. */
export type InsightsInputs = {
  subagentRuns: Array<{ role: string; durationMs: number | null }>
  mainRoleMessages: Array<{ role: string; messages: number }>
  skillCalls: Array<{ name: string; atMs: number | null }>
  delegationCalls: Array<{ agent: string }>
  toolErrors: Array<{ tool: string; count: number }>
  messageErrors: Array<{ name: string; count: number }>
  truncated: boolean
}

function clampName(value: unknown): string | null {
  if (typeof value !== "string") return null
  const s = value.trim()
  if (!s) return null
  return s.length <= NAME_MAX ? s : s.slice(0, NAME_MAX)
}

export function subagentRoleFromSession(meta: SessionMetadata, firstMessageAgent?: unknown): string {
  const title = typeof meta.title === "string" ? meta.title : ""
  const match = title.match(SUBAGENT_TITLE_PATTERN)
  const fromTitle = match?.[1] ? canonicalizeRoleSlug(match[1]) : null
  if (fromTitle) return fromTitle
  const fromAgent = canonicalizeRoleSlug(firstMessageAgent)
  return fromAgent ?? "unknown"
}

export function computeInsights(opts: {
  windowKey: InsightsWindowKey
  nowMs: number
  inputs: InsightsInputs
}): InsightsPayload {
  const { inputs } = opts

  const subagentByRole = new Map<string, { runs: number; totalDurationMs: number; durationSamples: number }>()
  for (const run of inputs.subagentRuns) {
    const entry = subagentByRole.get(run.role) ?? { runs: 0, totalDurationMs: 0, durationSamples: 0 }
    entry.runs += 1
    if (typeof run.durationMs === "number" && Number.isFinite(run.durationMs) && run.durationMs >= 0) {
      entry.totalDurationMs += run.durationMs
      entry.durationSamples += 1
    }
    subagentByRole.set(run.role, entry)
  }
  const subagentRoles: SubagentRoleStat[] = Array.from(subagentByRole.entries())
    .map(([role, entry]) => ({
      role,
      runs: entry.runs,
      avgDurationMs: entry.durationSamples > 0 ? Math.round(entry.totalDurationMs / entry.durationSamples) : null,
      totalDurationMs: entry.totalDurationMs,
    }))
    .sort((a, b) => {
      if (b.runs !== a.runs) return b.runs - a.runs
      return a.role.localeCompare(b.role)
    })

  const mainByRole = new Map<string, number>()
  for (const row of inputs.mainRoleMessages) {
    mainByRole.set(row.role, (mainByRole.get(row.role) ?? 0) + row.messages)
  }
  const mainRoles: MainRoleStat[] = Array.from(mainByRole.entries())
    .map(([role, messages]) => ({ role, messages }))
    .sort((a, b) => {
      if (b.messages !== a.messages) return b.messages - a.messages
      return a.role.localeCompare(b.role)
    })

  const skillByName = new Map<string, { count: number; lastUsedAtMs: number | null }>()
  for (const call of inputs.skillCalls) {
    const entry = skillByName.get(call.name) ?? { count: 0, lastUsedAtMs: null }
    entry.count += 1
    if (typeof call.atMs === "number" && (entry.lastUsedAtMs === null || call.atMs > entry.lastUsedAtMs)) {
      entry.lastUsedAtMs = call.atMs
    }
    skillByName.set(call.name, entry)
  }
  const skills: SkillStat[] = Array.from(skillByName.entries())
    .map(([name, entry]) => ({ name, count: entry.count, lastUsedAtMs: entry.lastUsedAtMs }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count
      return a.name.localeCompare(b.name)
    })

  const delegationByAgent = new Map<string, number>()
  for (const call of inputs.delegationCalls) {
    delegationByAgent.set(call.agent, (delegationByAgent.get(call.agent) ?? 0) + 1)
  }
  const delegations: DelegationStat[] = Array.from(delegationByAgent.entries())
    .map(([agent, count]) => ({ agent, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count
      return a.agent.localeCompare(b.agent)
    })

  const toolErrorByTool = new Map<string, number>()
  for (const row of inputs.toolErrors) {
    toolErrorByTool.set(row.tool, (toolErrorByTool.get(row.tool) ?? 0) + row.count)
  }
  const toolErrors: ToolErrorStat[] = Array.from(toolErrorByTool.entries())
    .map(([tool, count]) => ({ tool, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count
      return a.tool.localeCompare(b.tool)
    })

  const messageErrorByName = new Map<string, number>()
  for (const row of inputs.messageErrors) {
    messageErrorByName.set(row.name, (messageErrorByName.get(row.name) ?? 0) + row.count)
  }
  const messageErrors: MessageErrorStat[] = Array.from(messageErrorByName.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count
      return a.name.localeCompare(b.name)
    })

  return {
    windowKey: opts.windowKey,
    windowMs: INSIGHTS_WINDOWS[opts.windowKey],
    serverNowMs: opts.nowMs,
    subagentRoles,
    mainRoles,
    skills,
    delegations,
    toolErrors,
    messageErrors,
    totals: {
      subagentRuns: inputs.subagentRuns.length,
      mainMessages: inputs.mainRoleMessages.reduce((acc, row) => acc + row.messages, 0),
      skillCalls: inputs.skillCalls.length,
      delegations: inputs.delegationCalls.length,
      toolErrors: toolErrors.reduce((acc, row) => acc + row.count, 0),
      messageErrors: messageErrors.reduce((acc, row) => acc + row.count, 0),
    },
    truncated: inputs.truncated,
  }
}

function toolInvocationToInputs(
  rows: ToolInvocationRow[],
  allowedSessionIds: ReadonlySet<string>,
): Pick<InsightsInputs, "skillCalls" | "delegationCalls"> {
  const skillCalls: InsightsInputs["skillCalls"] = []
  const delegationCalls: InsightsInputs["delegationCalls"] = []
  for (const row of rows) {
    if (!allowedSessionIds.has(row.sessionId)) continue
    if (row.tool === SKILL_TOOL_NAME) {
      const name = clampName(row.skillName)
      if (name) skillCalls.push({ name, atMs: row.createdAtMs })
      continue
    }
    const agent =
      canonicalizeRoleSlug(row.subagentType) ??
      (row.category ? `sisyphus-junior (${clampName(row.category)})` : "unknown")
    delegationCalls.push({ agent })
  }
  return { skillCalls, delegationCalls }
}

export function deriveInsightsSqlite(opts: {
  sqlitePath: string
  projectRoot: string
  windowKey: InsightsWindowKey
  nowMs?: number
}): InsightsResult {
  const nowMs = opts.nowMs ?? Date.now()
  const windowMs = INSIGHTS_WINDOWS[opts.windowKey]
  const sinceMs = windowMs === null ? 0 : nowMs - windowMs

  const mainsResult = readMainSessionMetasSqlite({
    sqlitePath: opts.sqlitePath,
    directoryFilter: opts.projectRoot,
  })
  if (!mainsResult.ok) return mainsResult
  const mainIds = new Set(mainsResult.rows.map((m) => m.id))

  const allResult = readAllSessionMetasSqlite({ sqlitePath: opts.sqlitePath })
  if (!allResult.ok) return allResult
  const children = allResult.rows.filter((m) => m.parentID && mainIds.has(m.parentID))
  const projectSessionIds = new Set<string>([...mainIds, ...children.map((c) => c.id)])

  const subagentRuns: InsightsInputs["subagentRuns"] = []
  for (const child of children) {
    const created = child.time?.created ?? 0
    if (created < sinceMs) continue
    const updated = child.time?.updated ?? created
    const durationMs = updated > created ? updated - created : null
    subagentRuns.push({ role: subagentRoleFromSession(child), durationMs })
  }

  const countsResult = readAssistantAgentCountsSqlite({ sqlitePath: opts.sqlitePath, sinceMs })
  if (!countsResult.ok) return countsResult
  const mainRoleMessages: InsightsInputs["mainRoleMessages"] = []
  for (const row of countsResult.rows) {
    if (!mainIds.has(row.sessionId)) continue
    const role = canonicalizeRoleSlug(row.agent) ?? "unknown"
    mainRoleMessages.push({ role, messages: row.messages })
  }

  const invocationsResult = readToolInvocationsSqlite({
    sqlitePath: opts.sqlitePath,
    toolNames: [SKILL_TOOL_NAME, ...TASK_TOOL_NAMES],
    sinceMs,
  })
  if (!invocationsResult.ok) return invocationsResult
  const { skillCalls, delegationCalls } = toolInvocationToInputs(invocationsResult.rows, projectSessionIds)

  const toolErrorsResult = readToolErrorCountsSqlite({ sqlitePath: opts.sqlitePath, sinceMs })
  if (!toolErrorsResult.ok) return toolErrorsResult
  const toolErrors = toolErrorsResult.rows
    .filter((row) => projectSessionIds.has(row.sessionId))
    .map((row) => ({ tool: row.tool, count: row.count }))

  const messageErrorsResult = readMessageErrorCountsSqlite({ sqlitePath: opts.sqlitePath, sinceMs })
  if (!messageErrorsResult.ok) return messageErrorsResult
  const messageErrors = messageErrorsResult.rows
    .filter((row) => projectSessionIds.has(row.sessionId))
    .map((row) => ({ name: row.name, count: row.count }))

  return {
    ok: true,
    value: computeInsights({
      windowKey: opts.windowKey,
      nowMs,
      inputs: { subagentRuns, mainRoleMessages, skillCalls, delegationCalls, toolErrors, messageErrors, truncated: false },
    }),
  }
}

const FILES_MAX_SESSIONS = 60
const FILES_MAX_MESSAGES_PER_SESSION = 200

function listJsonFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json"))
  } catch {
    return []
  }
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T
  } catch {
    return null
  }
}

function readSessionMessages(storage: OpenCodeStorageRoots, sessionId: string): StoredMessageMeta[] {
  const messageDir = getMessageDir(storage.message, sessionId)
  if (!messageDir) return []
  const metas: StoredMessageMeta[] = []
  for (const f of listJsonFiles(messageDir).slice(0, FILES_MAX_MESSAGES_PER_SESSION)) {
    const meta = readJsonFile<StoredMessageMeta>(path.join(messageDir, f))
    if (meta && typeof meta.id === "string") metas.push(meta)
  }
  return metas
}

function readToolPartsForMessage(storage: OpenCodeStorageRoots, messageId: string): StoredToolPart[] {
  const partDir = path.join(storage.part, messageId)
  if (!fs.existsSync(partDir)) return []
  const parts: StoredToolPart[] = []
  for (const f of listJsonFiles(partDir).sort()) {
    const part = readJsonFile<StoredToolPart>(path.join(partDir, f))
    if (part && part.type === "tool" && typeof part.tool === "string") parts.push(part)
  }
  return parts
}

export function deriveInsightsFiles(opts: {
  storage: OpenCodeStorageRoots
  projectRoot: string
  windowKey: InsightsWindowKey
  nowMs?: number
}): InsightsPayload {
  const nowMs = opts.nowMs ?? Date.now()
  const windowMs = INSIGHTS_WINDOWS[opts.windowKey]
  const sinceMs = windowMs === null ? 0 : nowMs - windowMs

  const mains = readMainSessionMetas(opts.storage.session, opts.projectRoot)
  const mainIds = new Set(mains.map((m) => m.id))
  const children = readAllSessionMetas(opts.storage.session).filter(
    (m) => m.parentID && mainIds.has(m.parentID),
  )

  const subagentRuns: InsightsInputs["subagentRuns"] = []
  for (const child of children) {
    const created = child.time?.created ?? 0
    if (created < sinceMs) continue
    const updated = child.time?.updated ?? created
    const durationMs = updated > created ? updated - created : null
    subagentRuns.push({ role: subagentRoleFromSession(child), durationMs })
  }

  // Scan the most recently updated project sessions (mains + children) for
  // assistant message roles and skill/task tool invocations, with caps.
  const scanCandidates = [...mains, ...children]
    .filter((m) => (m.time?.updated ?? m.time?.created ?? 0) >= sinceMs)
    .sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))
  const truncated = scanCandidates.length > FILES_MAX_SESSIONS
  const scanSessions = scanCandidates.slice(0, FILES_MAX_SESSIONS)

  const mainRoleMessages: InsightsInputs["mainRoleMessages"] = []
  const skillCalls: InsightsInputs["skillCalls"] = []
  const delegationCalls: InsightsInputs["delegationCalls"] = []
  const toolErrors: InsightsInputs["toolErrors"] = []
  const messageErrors: InsightsInputs["messageErrors"] = []

  for (const session of scanSessions) {
    const isMain = mainIds.has(session.id)
    const metas = readSessionMessages(opts.storage, session.id)
    for (const meta of metas) {
      const created = meta.time?.created ?? 0
      if (created < sinceMs) continue

      if (isMain && meta.role === "assistant") {
        const role = canonicalizeRoleSlug(meta.agent) ?? "unknown"
        mainRoleMessages.push({ role, messages: 1 })
      }

      const error = (meta as Record<string, unknown>).error
      if (error && typeof error === "object") {
        const name = (error as Record<string, unknown>).name
        messageErrors.push({ name: typeof name === "string" && name.trim() ? name.trim() : "unknown", count: 1 })
      }

      for (const part of readToolPartsForMessage(opts.storage, meta.id)) {
        if (part.state?.status === "error") {
          toolErrors.push({ tool: part.tool, count: 1 })
        }
        if (part.tool === SKILL_TOOL_NAME) {
          const name = clampName(part.state?.input?.name)
          if (name) skillCalls.push({ name, atMs: created })
          continue
        }
        if (!TASK_TOOL_NAMES.includes(part.tool)) continue
        const input = (part.state?.input ?? {}) as Record<string, unknown>
        const agent =
          canonicalizeRoleSlug(input.subagent_type ?? input.agent) ??
          (typeof input.category === "string" && input.category.trim()
            ? `sisyphus-junior (${clampName(input.category)})`
            : "unknown")
        delegationCalls.push({ agent })
      }
    }
  }

  return computeInsights({
    windowKey: opts.windowKey,
    nowMs,
    inputs: { subagentRuns, mainRoleMessages, skillCalls, delegationCalls, toolErrors, messageErrors, truncated },
  })
}
