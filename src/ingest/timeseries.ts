import * as fs from "node:fs"
import * as path from "node:path"
import type { OpenCodeStorageRoots, StoredMessageMeta } from "./session"
import { getMessageDir } from "./session"
import { readAllSessionMetas } from "./background-tasks"
import { assignRoleSlots, canonicalizeRoleSlug, roleLabel, OTHER_ROLE_SLUG } from "./agent-roles"

export type TimeSeriesTone = string

export type TimeSeriesSeries = {
  id: string
  label: string
  tone: TimeSeriesTone
  values: number[]
}

export type TimeSeriesPayload = {
  windowMs: number
  bucketMs: number
  buckets: number
  anchorMs: number
  serverNowMs: number
  series: TimeSeriesSeries[]
}

function zeroBuckets(size: number): number[] {
  return Array.from({ length: size }, () => 0)
}

/**
 * Assemble dynamic per-role series from bucketed counts.
 *
 * Roles are mapped to stable chart slots (known oh-my-openagent roles keep
 * reserved slots so their color never changes); roles that don't fit a slot
 * are folded into a single "other" series.
 */
export function buildRoleSeries(perRole: Map<string, number[]>, buckets: number): TimeSeriesSeries[] {
  const slots = assignRoleSlots(perRole.keys())
  const entries: Array<{ slot: number; slug: string; values: number[] }> = []
  let otherValues: number[] | null = null

  for (const [slug, values] of perRole) {
    const slot = slots.get(slug) ?? 0
    if (slot === 0) {
      if (!otherValues) otherValues = zeroBuckets(buckets)
      for (let i = 0; i < buckets; i++) otherValues[i] += values[i] ?? 0
      continue
    }
    entries.push({ slot, slug, values })
  }

  entries.sort((a, b) => a.slot - b.slot)
  const series: TimeSeriesSeries[] = entries.map((entry) => ({
    id: `agent:${entry.slug}`,
    label: roleLabel(entry.slug),
    tone: `role${entry.slot}`,
    values: entry.values,
  }))
  if (otherValues) {
    series.push({
      id: `agent:${OTHER_ROLE_SLUG}`,
      label: roleLabel(OTHER_ROLE_SLUG),
      tone: OTHER_ROLE_SLUG,
      values: otherValues,
    })
  }
  return series
}

function listJsonFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json"))
  } catch {
    return []
  }
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    const content = fs.readFileSync(filePath, "utf8")
    return JSON.parse(content) as T
  } catch {
    return null
  }
}

function readRecentMessageMetas(messageDir: string, maxMessages: number): StoredMessageMeta[] {
  if (!messageDir || !fs.existsSync(messageDir)) return []
  const ranked = listJsonFiles(messageDir)
    .map((f) => ({
      f,
      mtime: (() => {
        try {
          return fs.statSync(path.join(messageDir, f)).mtimeMs
        } catch {
          return 0
        }
      })(),
    }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, maxMessages)

  const metas: StoredMessageMeta[] = []
  for (const item of ranked) {
    const meta = readJsonFile<StoredMessageMeta>(path.join(messageDir, item.f))
    if (meta && typeof meta.id === "string") metas.push(meta)
  }
  return metas
}

function countToolParts(partStorage: string, messageId: string): number {
  const partDir = path.join(partStorage, messageId)
  if (!fs.existsSync(partDir)) return 0

  let count = 0
  const files = listJsonFiles(partDir).sort()
  for (const file of files) {
    const part = readJsonFile<{ type?: string }>(path.join(partDir, file))
    if (part && part.type === "tool") count += 1
  }
  return count
}

function addToBucket(values: number[], bucketIndex: number, count: number): void {
  if (bucketIndex < 0 || bucketIndex >= values.length) return
  values[bucketIndex] += count
}

function getCreated(meta: StoredMessageMeta): number {
  const created = meta.time?.created
  return typeof created === "number" ? created : -Infinity
}

function bucketMessageTools(opts: {
  storage: OpenCodeStorageRoots
  messageDir: string
  startMs: number
  anchorMs: number
  bucketMs: number
  buckets: number
  overall: number[]
  perRole?: Map<string, number[]>
}): void {
  const metas = readRecentMessageMetas(opts.messageDir, 200)
  const ordered = [...metas].sort((a, b) => {
    const at = getCreated(a)
    const bt = getCreated(b)
    if (bt !== at) return bt - at
    return String(a.id).localeCompare(String(b.id))
  })

  for (const meta of ordered) {
    const created = getCreated(meta)
    if (created < opts.startMs) break
    if (created >= opts.anchorMs) continue

    const bucketIndex = Math.floor((created - opts.startMs) / opts.bucketMs)
    const toolCount = countToolParts(opts.storage.part, meta.id)
    if (toolCount <= 0) continue

    addToBucket(opts.overall, bucketIndex, toolCount)
    const perRole = opts.perRole
    if (perRole) {
      const slug = canonicalizeRoleSlug(meta.agent)
      if (slug) {
        let values = perRole.get(slug)
        if (!values) {
          values = zeroBuckets(opts.buckets)
          perRole.set(slug, values)
        }
        addToBucket(values, bucketIndex, toolCount)
      }
    }
  }
}

function bucketBackgroundTools(opts: {
  storage: OpenCodeStorageRoots
  sessionIds: string[]
  startMs: number
  anchorMs: number
  bucketMs: number
  output: number[]
  overall: number[]
}): void {
  for (const sessionId of opts.sessionIds) {
    const messageDir = getMessageDir(opts.storage.message, sessionId)
    const metas = readRecentMessageMetas(messageDir, 200)
    const ordered = [...metas].sort((a, b) => {
      const at = getCreated(a)
      const bt = getCreated(b)
      if (bt !== at) return bt - at
      return String(a.id).localeCompare(String(b.id))
    })

    for (const meta of ordered) {
      const created = getCreated(meta)
      if (created < opts.startMs) break
      if (created >= opts.anchorMs) continue

      const bucketIndex = Math.floor((created - opts.startMs) / opts.bucketMs)
      const toolCount = countToolParts(opts.storage.part, meta.id)
      if (toolCount <= 0) continue
      addToBucket(opts.output, bucketIndex, toolCount)
      addToBucket(opts.overall, bucketIndex, toolCount)
    }
  }
}

export function deriveTimeSeriesActivity(opts: {
  storage: OpenCodeStorageRoots
  mainSessionId: string | null
  nowMs?: number
  windowMs?: number
  bucketMs?: number
}): TimeSeriesPayload {
  const windowMs = opts.windowMs ?? 300_000
  const bucketMs = opts.bucketMs ?? 2_000
  const buckets = Math.floor(windowMs / bucketMs)
  const nowMs = opts.nowMs ?? Date.now()
  const anchorMs = Math.floor(nowMs / bucketMs) * bucketMs
  const startMs = anchorMs - windowMs

  const overall = zeroBuckets(buckets)
  const background = zeroBuckets(buckets)
  const perRole = new Map<string, number[]>()

  const mainSessionId = opts.mainSessionId
  if (mainSessionId) {
    const messageDir = getMessageDir(opts.storage.message, mainSessionId)
    if (messageDir) {
      bucketMessageTools({
        storage: opts.storage,
        messageDir,
        startMs,
        anchorMs,
        bucketMs,
        buckets,
        overall,
        perRole,
      })
    }

    const childSessions = readAllSessionMetas(opts.storage.session)
      .filter((meta) => meta.parentID === mainSessionId)
      .sort((a, b) => {
        const at = a.time?.updated ?? 0
        const bt = b.time?.updated ?? 0
        if (bt !== at) return bt - at
        return String(a.id).localeCompare(String(b.id))
      })
      .slice(0, 25)
      .map((meta) => meta.id)

    if (childSessions.length > 0) {
      // Background sessions count toward overall + background only; per-role
      // series reflect main-session activity (see Insights for subagent stats).
      bucketBackgroundTools({
        storage: opts.storage,
        sessionIds: childSessions,
        startMs,
        anchorMs,
        bucketMs,
        output: background,
        overall,
      })
    }
  }

  return {
    windowMs,
    bucketMs,
    buckets,
    anchorMs,
    serverNowMs: nowMs,
    series: [
      { id: "overall-main", label: "Overall", tone: "muted", values: overall },
      ...buildRoleSeries(perRole, buckets),
      { id: "background-total", label: "Background tasks (total)", tone: "muted", values: background },
    ],
  }
}
