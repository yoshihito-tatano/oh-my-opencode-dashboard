import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  InsightsSection,
  buildInsightsUrl,
  formatDurationMs,
  toInsightsPayload,
  type InsightsData,
} from "./insights-ui";

describe("buildInsightsUrl", () => {
  it("includes the window and optional sourceId", () => {
    expect(buildInsightsUrl(null, "24h")).toBe("/api/insights?window=24h");
    expect(buildInsightsUrl("src-a", "7d")).toBe("/api/insights?window=7d&sourceId=src-a");
  });
});

describe("formatDurationMs", () => {
  it("formats durations at second/minute/hour granularity", () => {
    expect(formatDurationMs(null)).toBe("-");
    expect(formatDurationMs(45_000)).toBe("45s");
    expect(formatDurationMs(90_000)).toBe("1m30s");
    expect(formatDurationMs(3_600_000)).toBe("1h");
    expect(formatDurationMs(5_460_000)).toBe("1h31m");
  });
});

describe("toInsightsPayload", () => {
  it("parses a valid payload and rejects malformed input", () => {
    expect(toInsightsPayload(null)).toBeNull();
    expect(toInsightsPayload({ ok: false })).toBeNull();

    const parsed = toInsightsPayload({
      ok: true,
      insights: {
        windowKey: "1h",
        windowMs: 3_600_000,
        serverNowMs: 42,
        subagentRoles: [{ role: "explore", runs: 2, avgDurationMs: 1000, totalDurationMs: 2000 }],
        mainRoles: [{ role: "sisyphus", messages: 3 }],
        skills: [{ name: "brainstorming", count: 1, lastUsedAtMs: 10 }],
        delegations: [{ agent: "oracle", count: 4 }],
        toolErrors: [{ tool: "read", count: 2 }],
        messageErrors: [{ name: "APIError", count: 1 }],
        totals: { subagentRuns: 2, mainMessages: 3, skillCalls: 1, delegations: 4, toolErrors: 2, messageErrors: 1 },
        truncated: false,
      },
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.windowKey).toBe("1h");
    expect(parsed?.subagentRoles).toEqual([
      { role: "explore", runs: 2, avgDurationMs: 1000, totalDurationMs: 2000 },
    ]);
    expect(parsed?.totals.delegations).toBe(4);
    expect(parsed?.toolErrors).toEqual([{ tool: "read", count: 2 }]);
    expect(parsed?.messageErrors).toEqual([{ name: "APIError", count: 1 }]);
    expect(parsed?.totals.toolErrors).toBe(2);
  });
});

describe("InsightsSection (SSR)", () => {
  const insights: InsightsData = {
    windowKey: "24h",
    windowMs: 86_400_000,
    serverNowMs: 0,
    subagentRoles: [
      { role: "explore", runs: 3, avgDurationMs: 60_000, totalDurationMs: 180_000 },
      { role: "oracle", runs: 1, avgDurationMs: null, totalDurationMs: 0 },
    ],
    mainRoles: [{ role: "sisyphus", messages: 12 }],
    skills: [{ name: "writing-plans", count: 2, lastUsedAtMs: null }],
    delegations: [{ agent: "explore", count: 3 }],
    toolErrors: [{ tool: "webfetch", count: 5 }],
    messageErrors: [{ name: "APIError", count: 2 }],
    totals: { subagentRuns: 4, mainMessages: 12, skillCalls: 2, delegations: 3, toolErrors: 5, messageErrors: 2 },
    truncated: false,
  };

  it("renders panels, window buttons and role bars", () => {
    const html = renderToStaticMarkup(
      <InsightsSection insights={insights} state="ok" windowKey="24h" onChangeWindow={() => {}} />
    );
    expect(html).toContain("OMO insights");
    expect(html).toContain("Subagent runs (4)");
    expect(html).toContain("Avg subagent duration");
    expect(html).toContain("Skill usage (2)");
    expect(html).toContain("writing-plans");
    expect(html).toContain("1m");
    // Role bars carry stable role-slot tones (sisyphus is always slot 1).
    expect(html).toContain("insightsBarFill--role1");
    // Error panels use the reserved error hue.
    expect(html).toContain("Tool errors (5)");
    expect(html).toContain("Session errors (2)");
    expect(html).toContain("APIError");
    expect(html).toContain("insightsBarFill--error");
  });

  it("renders empty states without insights data", () => {
    const html = renderToStaticMarkup(
      <InsightsSection insights={null} state="loading" windowKey="24h" onChangeWindow={() => {}} />
    );
    expect(html).toContain("No subagent runs in this window.");
    expect(html).toContain("loading...");
  });
});
