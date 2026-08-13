import * as React from "react";
import { assignRoleSlots, roleLabel } from "./ingest/agent-roles";

export type InsightsWindowKey = "1h" | "24h" | "7d" | "all";

export type InsightsData = {
  windowKey: InsightsWindowKey;
  windowMs: number | null;
  serverNowMs: number;
  subagentRoles: Array<{ role: string; runs: number; avgDurationMs: number | null; totalDurationMs: number }>;
  mainRoles: Array<{ role: string; messages: number }>;
  skills: Array<{ name: string; count: number; lastUsedAtMs: number | null }>;
  delegations: Array<{ agent: string; count: number }>;
  toolErrors: Array<{ tool: string; count: number }>;
  messageErrors: Array<{ name: string; count: number }>;
  totals: {
    subagentRuns: number;
    mainMessages: number;
    skillCalls: number;
    delegations: number;
    toolErrors: number;
    messageErrors: number;
  };
  truncated: boolean;
};

const WINDOW_OPTIONS: Array<{ key: InsightsWindowKey; label: string }> = [
  { key: "1h", label: "1h" },
  { key: "24h", label: "24h" },
  { key: "7d", label: "7d" },
  { key: "all", label: "All" },
];

export function buildInsightsUrl(sourceId: string | null, windowKey: InsightsWindowKey): string {
  const params = new URLSearchParams({ window: windowKey });
  if (sourceId) params.set("sourceId", sourceId);
  return `/api/insights?${params.toString()}`;
}

function toCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
}

function toNullableCount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.floor(n));
}

function toName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function toInsightsPayload(raw: unknown): InsightsData | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.ok !== true) return null;
  const insights = rec.insights;
  if (!insights || typeof insights !== "object") return null;
  const i = insights as Record<string, unknown>;

  const windowKeyRaw = i.windowKey;
  const windowKey: InsightsWindowKey =
    windowKeyRaw === "1h" || windowKeyRaw === "24h" || windowKeyRaw === "7d" || windowKeyRaw === "all"
      ? windowKeyRaw
      : "24h";

  const subagentRoles = Array.isArray(i.subagentRoles)
    ? i.subagentRoles
        .map((row) => {
          if (!row || typeof row !== "object") return null;
          const r = row as Record<string, unknown>;
          const role = toName(r.role);
          if (!role) return null;
          return {
            role,
            runs: toCount(r.runs),
            avgDurationMs: toNullableCount(r.avgDurationMs),
            totalDurationMs: toCount(r.totalDurationMs),
          };
        })
        .filter((r): r is InsightsData["subagentRoles"][number] => r !== null)
    : [];

  const mainRoles = Array.isArray(i.mainRoles)
    ? i.mainRoles
        .map((row) => {
          if (!row || typeof row !== "object") return null;
          const r = row as Record<string, unknown>;
          const role = toName(r.role);
          if (!role) return null;
          return { role, messages: toCount(r.messages) };
        })
        .filter((r): r is InsightsData["mainRoles"][number] => r !== null)
    : [];

  const skills = Array.isArray(i.skills)
    ? i.skills
        .map((row) => {
          if (!row || typeof row !== "object") return null;
          const r = row as Record<string, unknown>;
          const name = toName(r.name);
          if (!name) return null;
          return { name, count: toCount(r.count), lastUsedAtMs: toNullableCount(r.lastUsedAtMs) };
        })
        .filter((r): r is InsightsData["skills"][number] => r !== null)
    : [];

  const delegations = Array.isArray(i.delegations)
    ? i.delegations
        .map((row) => {
          if (!row || typeof row !== "object") return null;
          const r = row as Record<string, unknown>;
          const agent = toName(r.agent);
          if (!agent) return null;
          return { agent, count: toCount(r.count) };
        })
        .filter((r): r is InsightsData["delegations"][number] => r !== null)
    : [];

  const toolErrors = Array.isArray(i.toolErrors)
    ? i.toolErrors
        .map((row) => {
          if (!row || typeof row !== "object") return null;
          const r = row as Record<string, unknown>;
          const tool = toName(r.tool);
          if (!tool) return null;
          return { tool, count: toCount(r.count) };
        })
        .filter((r): r is InsightsData["toolErrors"][number] => r !== null)
    : [];

  const messageErrors = Array.isArray(i.messageErrors)
    ? i.messageErrors
        .map((row) => {
          if (!row || typeof row !== "object") return null;
          const r = row as Record<string, unknown>;
          const name = toName(r.name);
          if (!name) return null;
          return { name, count: toCount(r.count) };
        })
        .filter((r): r is InsightsData["messageErrors"][number] => r !== null)
    : [];

  const totalsRaw = i.totals && typeof i.totals === "object" ? (i.totals as Record<string, unknown>) : {};

  return {
    windowKey,
    windowMs: toNullableCount(i.windowMs),
    serverNowMs: toCount(i.serverNowMs),
    subagentRoles,
    mainRoles,
    skills,
    delegations,
    toolErrors,
    messageErrors,
    totals: {
      subagentRuns: toCount(totalsRaw.subagentRuns),
      mainMessages: toCount(totalsRaw.mainMessages),
      skillCalls: toCount(totalsRaw.skillCalls),
      delegations: toCount(totalsRaw.delegations),
      toolErrors: toCount(totalsRaw.toolErrors),
      messageErrors: toCount(totalsRaw.messageErrors),
    },
    truncated: i.truncated === true,
  };
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "-";
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) return seconds > 0 ? `${totalMinutes}m${seconds}s` : `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
}

function BarList(props: {
  title: string;
  ariaLabel: string;
  rows: Array<{ key: string; label: string; value: number; valueLabel: string; tone: string }>;
  emptyText: string;
}) {
  const max = props.rows.reduce((acc, row) => Math.max(acc, row.value), 0);
  return (
    <div className="insightsPanel">
      <h3 className="insightsPanelTitle">{props.title}</h3>
      {props.rows.length === 0 ? (
        <div className="muted insightsEmpty">{props.emptyText}</div>
      ) : (
        <div className="insightsBars" role="list" aria-label={props.ariaLabel}>
          {props.rows.map((row) => (
            <div key={row.key} className="insightsBarRow" role="listitem">
              <div className="insightsBarLabel mono" title={row.label}>
                {row.label}
              </div>
              <div className="insightsBarTrack">
                <div
                  className={`insightsBarFill insightsBarFill--${row.tone}`}
                  style={{ width: max > 0 ? `${Math.max(2, (row.value / max) * 100)}%` : "0%" }}
                />
              </div>
              <div className="insightsBarValue mono">{row.valueLabel}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function InsightsSection(props: {
  insights: InsightsData | null;
  state: "idle" | "loading" | "ok" | "error";
  windowKey: InsightsWindowKey;
  onChangeWindow: (next: InsightsWindowKey) => void;
}) {
  const { insights, state, windowKey, onChangeWindow } = props;

  // Stable role -> tone assignment across every panel in this section.
  const roleTones = React.useMemo(() => {
    const roles = new Set<string>();
    for (const row of insights?.subagentRoles ?? []) roles.add(row.role);
    for (const row of insights?.mainRoles ?? []) roles.add(row.role);
    for (const row of insights?.delegations ?? []) roles.add(row.agent);
    const slots = assignRoleSlots(roles);
    const tones = new Map<string, string>();
    for (const [role, slot] of slots) {
      tones.set(role, slot > 0 ? `role${slot}` : "other");
    }
    return tones;
  }, [insights]);

  const toneFor = (role: string): string => roleTones.get(role) ?? "other";

  const subagentRows = (insights?.subagentRoles ?? []).map((row) => ({
    key: row.role,
    label: roleLabel(row.role),
    value: row.runs,
    valueLabel: `${row.runs}`,
    tone: toneFor(row.role),
  }));

  const durationRows = (insights?.subagentRoles ?? [])
    .filter((row) => row.avgDurationMs !== null)
    .sort((a, b) => (b.avgDurationMs ?? 0) - (a.avgDurationMs ?? 0))
    .map((row) => ({
      key: row.role,
      label: roleLabel(row.role),
      value: row.avgDurationMs ?? 0,
      valueLabel: formatDurationMs(row.avgDurationMs),
      tone: toneFor(row.role),
    }));

  const mainRoleRows = (insights?.mainRoles ?? []).map((row) => ({
    key: row.role,
    label: roleLabel(row.role),
    value: row.messages,
    valueLabel: `${row.messages}`,
    tone: toneFor(row.role),
  }));

  // Skills encode magnitude only, so they share a single hue.
  const skillRows = (insights?.skills ?? []).map((row) => ({
    key: row.name,
    label: row.name,
    value: row.count,
    valueLabel: `${row.count}`,
    tone: "skill",
  }));

  const delegationRows = (insights?.delegations ?? []).map((row) => ({
    key: row.agent,
    label: roleLabel(row.agent),
    value: row.count,
    valueLabel: `${row.count}`,
    tone: toneFor(row.agent),
  }));

  // Errors encode a status, so they use the reserved error hue, not role colors.
  const toolErrorRows = (insights?.toolErrors ?? []).map((row) => ({
    key: row.tool,
    label: row.tool,
    value: row.count,
    valueLabel: `${row.count}`,
    tone: "error",
  }));

  const messageErrorRows = (insights?.messageErrors ?? []).map((row) => ({
    key: row.name,
    label: row.name,
    value: row.count,
    valueLabel: `${row.count}`,
    tone: "error",
  }));

  return (
    <section className="card insights" data-testid="insights-section">
      <div className="cardHeader">
        <h2>OMO insights</h2>
        <div className="insightsHeaderRight">
          {insights?.truncated ? (
            <span className="muted mono" title="Some sessions were skipped to keep the scan bounded.">
              partial
            </span>
          ) : null}
          {state === "error" ? <span className="muted mono">unavailable</span> : null}
          {state === "loading" && !insights ? <span className="muted mono">loading...</span> : null}
          <div className="viewToggle" role="tablist" aria-label="Insights window">
            {WINDOW_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                className={`viewToggleButton ${windowKey === opt.key ? "isActive" : ""}`}
                type="button"
                role="tab"
                aria-selected={windowKey === opt.key}
                onClick={() => onChangeWindow(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="muted insightsSub">
        Project-wide usage of roles, subagents, and skills — for tuning your oh-my-openagent setup. Metadata only.
      </p>

      <div className="insightsGrid">
        <BarList
          title={`Subagent runs (${insights?.totals.subagentRuns ?? 0})`}
          ariaLabel="Subagent runs per role"
          rows={subagentRows}
          emptyText="No subagent runs in this window."
        />
        <BarList
          title="Avg subagent duration"
          ariaLabel="Average subagent duration per role"
          rows={durationRows}
          emptyText="No completed subagent runs in this window."
        />
        <BarList
          title={`Main agent messages (${insights?.totals.mainMessages ?? 0})`}
          ariaLabel="Assistant messages per main agent role"
          rows={mainRoleRows}
          emptyText="No main-session activity in this window."
        />
        <BarList
          title={`Skill usage (${insights?.totals.skillCalls ?? 0})`}
          ariaLabel="Skill invocations by name"
          rows={skillRows}
          emptyText="No skill invocations in this window."
        />
        <BarList
          title={`Delegations (${insights?.totals.delegations ?? 0})`}
          ariaLabel="Task delegations per subagent type"
          rows={delegationRows}
          emptyText="No task delegations in this window."
        />
        <BarList
          title={`Tool errors (${insights?.totals.toolErrors ?? 0})`}
          ariaLabel="Tool call errors per tool"
          rows={toolErrorRows}
          emptyText="No tool errors in this window."
        />
        <BarList
          title={`Session errors (${insights?.totals.messageErrors ?? 0})`}
          ariaLabel="Session errors per error type"
          rows={messageErrorRows}
          emptyText="No session errors in this window."
        />
      </div>
    </section>
  );
}
