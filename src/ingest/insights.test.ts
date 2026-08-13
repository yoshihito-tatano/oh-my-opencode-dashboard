import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Database as BunDatabase } from "bun:sqlite"
import { describe, expect, it } from "vitest"
import {
  computeInsights,
  deriveInsightsFiles,
  deriveInsightsSqlite,
  parseInsightsWindowKey,
  subagentRoleFromSession,
} from "./insights"
import { getStorageRoots } from "./session"

function mkTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function mkSqliteDb(): string {
  const root = mkTmpDir("omo-dashboard-insights-")
  const sqlitePath = path.join(root, "opencode.db")
  const db = new BunDatabase(sqlitePath)
  db.run("CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER)")
  db.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)")
  db.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)")
  db.close()
  return sqlitePath
}

function insertSession(db: BunDatabase, opts: {
  id: string
  directory: string
  parentID?: string | null
  title?: string
  created?: number
  updated?: number
}): void {
  db.run(
    "INSERT INTO session (id, project_id, parent_id, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [opts.id, "proj", opts.parentID ?? null, opts.directory, opts.title ?? null, opts.created ?? 0, opts.updated ?? opts.created ?? 0],
  )
}

function insertMessage(db: BunDatabase, opts: {
  id: string
  sessionId: string
  created: number
  role?: "assistant" | "user"
  agent?: string
  error?: Record<string, unknown>
}): void {
  const data: Record<string, unknown> = {
    id: opts.id,
    sessionID: opts.sessionId,
    role: opts.role ?? "assistant",
    time: { created: opts.created },
  }
  if (opts.agent) data.agent = opts.agent
  if (opts.error) data.error = opts.error
  db.run(
    "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
    [opts.id, opts.sessionId, opts.created, opts.created, JSON.stringify(data)],
  )
}

function insertToolPart(db: BunDatabase, opts: {
  id: string
  messageId: string
  sessionId: string
  tool: string
  input?: Record<string, unknown>
  created?: number
  status?: "completed" | "error"
}): void {
  db.run(
    "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)",
    [
      opts.id,
      opts.messageId,
      opts.sessionId,
      opts.created ?? 0,
      opts.created ?? 0,
      JSON.stringify({
        id: opts.id,
        messageID: opts.messageId,
        sessionID: opts.sessionId,
        type: "tool",
        callID: `call_${opts.id}`,
        tool: opts.tool,
        state: { status: opts.status ?? "completed", input: opts.input ?? {} },
      }),
    ],
  )
}

describe("parseInsightsWindowKey", () => {
  it("accepts known keys and defaults to 24h", () => {
    expect(parseInsightsWindowKey("1h")).toBe("1h")
    expect(parseInsightsWindowKey("all")).toBe("all")
    expect(parseInsightsWindowKey("bogus")).toBe("24h")
    expect(parseInsightsWindowKey(undefined)).toBe("24h")
  })
})

describe("subagentRoleFromSession", () => {
  it("extracts role from '(@x subagent)' title suffix", () => {
    const meta = {
      id: "s",
      projectID: "p",
      directory: "/repo",
      title: "Investigate flaky test (@explore subagent)",
      time: { created: 0, updated: 0 },
    }
    expect(subagentRoleFromSession(meta)).toBe("explore")
  })

  it("falls back to first message agent, then unknown", () => {
    const meta = { id: "s", projectID: "p", directory: "/repo", title: "Task: x", time: { created: 0, updated: 0 } }
    expect(subagentRoleFromSession(meta, "Sisyphus-Junior")).toBe("sisyphus-junior")
    expect(subagentRoleFromSession(meta)).toBe("unknown")
  })
})

describe("computeInsights", () => {
  it("aggregates runs, durations, skills and delegations", () => {
    const payload = computeInsights({
      windowKey: "24h",
      nowMs: 100_000,
      inputs: {
        subagentRuns: [
          { role: "explore", durationMs: 1_000 },
          { role: "explore", durationMs: 3_000 },
          { role: "oracle", durationMs: null },
        ],
        mainRoleMessages: [
          { role: "sisyphus", messages: 5 },
          { role: "sisyphus", messages: 2 },
          { role: "atlas", messages: 3 },
        ],
        skillCalls: [
          { name: "writing-plans", atMs: 50 },
          { name: "writing-plans", atMs: 80 },
          { name: "brainstorming", atMs: 10 },
        ],
        delegationCalls: [{ agent: "explore" }, { agent: "oracle" }, { agent: "explore" }],
        toolErrors: [
          { tool: "read", count: 2 },
          { tool: "read", count: 1 },
          { tool: "webfetch", count: 1 },
        ],
        messageErrors: [
          { name: "APIError", count: 3 },
          { name: "MessageAbortedError", count: 1 },
        ],
        truncated: false,
      },
    })

    expect(payload.subagentRoles).toEqual([
      { role: "explore", runs: 2, avgDurationMs: 2_000, totalDurationMs: 4_000 },
      { role: "oracle", runs: 1, avgDurationMs: null, totalDurationMs: 0 },
    ])
    expect(payload.mainRoles).toEqual([
      { role: "sisyphus", messages: 7 },
      { role: "atlas", messages: 3 },
    ])
    expect(payload.skills).toEqual([
      { name: "writing-plans", count: 2, lastUsedAtMs: 80 },
      { name: "brainstorming", count: 1, lastUsedAtMs: 10 },
    ])
    expect(payload.delegations).toEqual([
      { agent: "explore", count: 2 },
      { agent: "oracle", count: 1 },
    ])
    expect(payload.toolErrors).toEqual([
      { tool: "read", count: 3 },
      { tool: "webfetch", count: 1 },
    ])
    expect(payload.messageErrors).toEqual([
      { name: "APIError", count: 3 },
      { name: "MessageAbortedError", count: 1 },
    ])
    expect(payload.totals).toEqual({
      subagentRuns: 3,
      mainMessages: 10,
      skillCalls: 3,
      delegations: 3,
      toolErrors: 4,
      messageErrors: 4,
    })
  })
})

describe("deriveInsightsSqlite", () => {
  it("derives project-scoped insights within the window", () => {
    const sqlitePath = mkSqliteDb()
    const projectRoot = mkTmpDir("omo-insights-project-")
    const db = new BunDatabase(sqlitePath)
    const nowMs = 10_000_000

    // Main session in the project + one unrelated session.
    insertSession(db, { id: "ses_main", directory: projectRoot, created: 1_000, updated: nowMs })
    insertSession(db, { id: "ses_other", directory: "/elsewhere", created: 1_000, updated: nowMs })

    // Child subagent sessions.
    insertSession(db, {
      id: "ses_child_a",
      directory: projectRoot,
      parentID: "ses_main",
      title: "Find usages (@explore subagent)",
      created: nowMs - 60_000,
      updated: nowMs - 30_000,
    })
    insertSession(db, {
      id: "ses_child_b",
      directory: projectRoot,
      parentID: "ses_main",
      title: "Review approach (@oracle subagent)",
      created: nowMs - 50_000,
      updated: nowMs - 45_000,
    })
    // Old child outside the 1h window.
    insertSession(db, {
      id: "ses_child_old",
      directory: projectRoot,
      parentID: "ses_main",
      title: "Old (@explore subagent)",
      created: nowMs - 7_200_000,
      updated: nowMs - 7_100_000,
    })
    // Child of the unrelated session must be excluded.
    insertSession(db, {
      id: "ses_child_foreign",
      directory: "/elsewhere",
      parentID: "ses_other",
      title: "Foreign (@explore subagent)",
      created: nowMs - 10_000,
      updated: nowMs - 5_000,
    })

    // Assistant messages per role in the main session.
    insertMessage(db, { id: "msg_1", sessionId: "ses_main", created: nowMs - 40_000, agent: "Sisyphus - ultraworker" })
    insertMessage(db, { id: "msg_2", sessionId: "ses_main", created: nowMs - 39_000, agent: "Sisyphus - ultraworker" })
    insertMessage(db, { id: "msg_3", sessionId: "ses_main", created: nowMs - 38_000, agent: "Atlas - Plan Executor" })
    insertMessage(db, { id: "msg_user", sessionId: "ses_main", created: nowMs - 37_000, role: "user" })
    insertMessage(db, { id: "msg_foreign", sessionId: "ses_other", created: nowMs - 36_000, agent: "Sisyphus" })

    // Skill + delegation tool parts.
    insertToolPart(db, {
      id: "part_skill_1",
      messageId: "msg_1",
      sessionId: "ses_main",
      tool: "skill",
      input: { name: "writing-plans", user_message: "SECRET" },
      created: nowMs - 40_000,
    })
    insertToolPart(db, {
      id: "part_skill_child",
      messageId: "msg_child",
      sessionId: "ses_child_a",
      tool: "skill",
      input: { name: "test-driven-development" },
      created: nowMs - 35_000,
    })
    insertToolPart(db, {
      id: "part_task_1",
      messageId: "msg_2",
      sessionId: "ses_main",
      tool: "task",
      input: { description: "x", subagent_type: "explore", run_in_background: true },
      created: nowMs - 34_000,
    })
    insertToolPart(db, {
      id: "part_skill_foreign",
      messageId: "msg_foreign",
      sessionId: "ses_other",
      tool: "skill",
      input: { name: "foreign-skill" },
      created: nowMs - 33_000,
    })

    // Errors: two failing reads in the project, one failing read elsewhere.
    insertToolPart(db, {
      id: "part_err_1",
      messageId: "msg_1",
      sessionId: "ses_main",
      tool: "read",
      status: "error",
      created: nowMs - 32_000,
    })
    insertToolPart(db, {
      id: "part_err_2",
      messageId: "msg_2",
      sessionId: "ses_main",
      tool: "read",
      status: "error",
      created: nowMs - 31_000,
    })
    insertToolPart(db, {
      id: "part_err_foreign",
      messageId: "msg_foreign",
      sessionId: "ses_other",
      tool: "read",
      status: "error",
      created: nowMs - 30_000,
    })
    insertMessage(db, {
      id: "msg_err",
      sessionId: "ses_main",
      created: nowMs - 29_000,
      error: { name: "APIError", message: "SECRET_ERROR_TEXT" },
    })
    db.close()

    const result = deriveInsightsSqlite({ sqlitePath, projectRoot, windowKey: "1h", nowMs })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const insights = result.value

    expect(insights.windowKey).toBe("1h")
    expect(insights.windowMs).toBe(3_600_000)
    expect(insights.subagentRoles).toEqual([
      { role: "explore", runs: 1, avgDurationMs: 30_000, totalDurationMs: 30_000 },
      { role: "oracle", runs: 1, avgDurationMs: 5_000, totalDurationMs: 5_000 },
    ])
    expect(insights.mainRoles).toEqual([
      { role: "sisyphus", messages: 2 },
      { role: "atlas", messages: 1 },
      // The errored assistant message has no agent -> "unknown".
      { role: "unknown", messages: 1 },
    ])
    expect(insights.skills).toEqual([
      { name: "test-driven-development", count: 1, lastUsedAtMs: nowMs - 35_000 },
      { name: "writing-plans", count: 1, lastUsedAtMs: nowMs - 40_000 },
    ])
    expect(insights.delegations).toEqual([{ agent: "explore", count: 1 }])
    expect(insights.toolErrors).toEqual([{ tool: "read", count: 2 }])
    expect(insights.messageErrors).toEqual([{ name: "APIError", count: 1 }])
    expect(insights.truncated).toBe(false)
    // Nothing from the payload should carry raw tool arguments or error text.
    expect(JSON.stringify(insights)).not.toContain("SECRET")
  })

  it("includes all history when window is 'all'", () => {
    const sqlitePath = mkSqliteDb()
    const projectRoot = mkTmpDir("omo-insights-project-")
    const db = new BunDatabase(sqlitePath)
    insertSession(db, { id: "ses_main", directory: projectRoot, created: 0, updated: 1_000 })
    insertSession(db, {
      id: "ses_child",
      directory: projectRoot,
      parentID: "ses_main",
      title: "Ancient (@librarian subagent)",
      created: 1_000,
      updated: 2_000,
    })
    db.close()

    const result = deriveInsightsSqlite({ sqlitePath, projectRoot, windowKey: "all", nowMs: 10_000_000_000 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.subagentRoles).toEqual([
      { role: "librarian", runs: 1, avgDurationMs: 1_000, totalDurationMs: 1_000 },
    ])
  })
})

describe("deriveInsightsFiles", () => {
  it("derives insights from legacy file storage", () => {
    const storageRoot = mkTmpDir("omo-insights-files-")
    fs.mkdirSync(path.join(storageRoot, "session", "proj"), { recursive: true })
    fs.mkdirSync(path.join(storageRoot, "message"), { recursive: true })
    fs.mkdirSync(path.join(storageRoot, "part"), { recursive: true })
    const storage = getStorageRoots(storageRoot)
    const projectRoot = mkTmpDir("omo-insights-files-project-")
    const nowMs = 10_000_000

    fs.writeFileSync(
      path.join(storageRoot, "session", "proj", "ses_main.json"),
      JSON.stringify({
        id: "ses_main",
        projectID: "proj",
        directory: projectRoot,
        time: { created: 1_000, updated: nowMs },
      }),
    )
    fs.writeFileSync(
      path.join(storageRoot, "session", "proj", "ses_child.json"),
      JSON.stringify({
        id: "ses_child",
        projectID: "proj",
        directory: projectRoot,
        parentID: "ses_main",
        title: "Do thing (@explore subagent)",
        time: { created: nowMs - 20_000, updated: nowMs - 10_000 },
      }),
    )

    const mainMessages = path.join(storageRoot, "message", "ses_main")
    fs.mkdirSync(mainMessages, { recursive: true })
    fs.writeFileSync(
      path.join(mainMessages, "msg_1.json"),
      JSON.stringify({
        id: "msg_1",
        sessionID: "ses_main",
        role: "assistant",
        agent: "Sisyphus - ultraworker",
        time: { created: nowMs - 5_000 },
      }),
    )
    const partDir = path.join(storageRoot, "part", "msg_1")
    fs.mkdirSync(partDir, { recursive: true })
    fs.writeFileSync(
      path.join(partDir, "part_1.json"),
      JSON.stringify({
        id: "part_1",
        messageID: "msg_1",
        sessionID: "ses_main",
        type: "tool",
        callID: "call_1",
        tool: "skill",
        state: { status: "completed", input: { name: "brainstorming" } },
      }),
    )

    const insights = deriveInsightsFiles({ storage, projectRoot, windowKey: "1h", nowMs })
    expect(insights.subagentRoles).toEqual([
      { role: "explore", runs: 1, avgDurationMs: 10_000, totalDurationMs: 10_000 },
    ])
    expect(insights.mainRoles).toEqual([{ role: "sisyphus", messages: 1 }])
    expect(insights.skills).toEqual([{ name: "brainstorming", count: 1, lastUsedAtMs: nowMs - 5_000 }])
  })
})
