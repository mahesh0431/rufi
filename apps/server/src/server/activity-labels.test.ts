import { describe, expect, it } from "vitest";
import { TOOLS } from "../core/tools/tools.ts";
import {
  ACTIVITY_SUMMARY_MAX_CHARS,
  extractActivitySummary,
  formatActivityLabel,
  isInternalPlumbingStep,
  sanitizeActivitySummary,
  TOOL_LABELS,
} from "./activity-labels.ts";

describe("activity-labels canonical tool coverage", () => {
  it("covers every registered Rufi tool with zero ghost tools and vendor-neutral wording", () => {
    expect(Object.keys(TOOL_LABELS).toSorted()).toEqual(
      TOOLS.map((tool) => tool.name).toSorted(),
    );
    expect(TOOL_LABELS["get_health_series"]).toBeUndefined();
    expect(TOOL_LABELS["search_records"]).toBeUndefined();
    expect(TOOL_LABELS["read_document"]).toBeUndefined();
    for (const phrases of Object.values(TOOL_LABELS)) {
      for (const label of Object.values(phrases)) {
        expect(label).not.toContain("Apple Health");
      }
    }
  });

  it("formats Rufi tools including query_health_data and vendor-neutral device labels", () => {
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "rufi.get_device_trends",
        detail: '{"metric":"sleep"}',
        status: "done",
      }),
    ).toBe("Checked health device trends");
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "mcp__rufi__query_health_data",
        detail: '{"sql":"SELECT 1"}',
        status: "running",
      }),
    ).toBe("Querying health data");
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "rufi.query_health_data",
        detail: '{"sql":"SELECT 1"}',
        status: "done",
      }),
    ).toBe("Queried health data");
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "rufi.query_health_data",
        detail: null,
        status: "failed",
      }),
    ).toBe("Couldn't query health data");
  });
});

describe("activity-labels AI summary overrides", () => {
  it("sanitizes multiline/control characters and caps summaries at 60 characters", () => {
    expect(
      sanitizeActivitySummary("  Checking\n2025\tcreatinine\u0007 trend  "),
    ).toBe("Checking 2025 creatinine trend");
    expect(sanitizeActivitySummary("   \n\t  ")).toBeUndefined();
    expect(sanitizeActivitySummary(42)).toBeUndefined();

    const long =
      "Checking 2025 creatinine, eGFR, and potassium trends across all reports";
    const sanitized = sanitizeActivitySummary(long);
    expect(sanitized).toBeDefined();
    expect((sanitized ?? "").length).toBeLessThanOrEqual(
      ACTIVITY_SUMMARY_MAX_CHARS,
    );
    expect(sanitized?.endsWith("…")).toBe(true);
  });

  it("uses AI-supplied summary on Rufi tools across running/done/failed/stopped states", () => {
    const detail = JSON.stringify({
      kind: "result",
      summary: "Checking 2025 creatinine trend",
    });
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "rufi.get_records",
        detail,
        status: "running",
      }),
    ).toBe("Checking 2025 creatinine trend");
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "rufi.get_records",
        detail,
        status: "done",
      }),
    ).toBe("Checking 2025 creatinine trend");
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "rufi.get_records",
        detail,
        status: "failed",
      }),
    ).toBe("Checking 2025 creatinine trend (failed)");
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "rufi.get_records",
        detail,
        status: "stopped",
      }),
    ).toBe("Stopped · Checking 2025 creatinine trend");
  });

  it("extracts summary from provider payloads when detail is absent", () => {
    expect(
      extractActivitySummary(null, {
        use: {
          name: "query_health_data",
          input: { summary: "Comparing HbA1c by quarter" },
        },
      }),
    ).toBe("Comparing HbA1c by quarter");
    expect(
      extractActivitySummary(null, {
        arguments: { summary: "Loading August lab results" },
      }),
    ).toBe("Loading August lab results");
  });

  it("ignores summary on non-Rufi tools", () => {
    expect(
      formatActivityLabel({
        kind: "tool",
        title: "other.save_changes",
        detail: '{"summary":"Fake label"}',
        status: "done",
      }),
    ).toBe("Save changes");
  });
});

describe("activity-labels server-side plumbing filter", () => {
  it("hides internal ToolSearch, Skill, bundled SKILL.md, and MCP schema JSON reads", () => {
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "ToolSearch",
        detail: "select:mcp__rufi__save_changes",
      }),
    ).toBe(true);
    expect(
      isInternalPlumbingStep({
        kind: null,
        title: "tool_search",
        detail: "save_changes",
      }),
    ).toBe(true);
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "Skill",
        detail: "visit-brief",
      }),
    ).toBe(true);
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "Read /Users/asha/.rufi/codex/skills/visit-brief/SKILL.md",
        detail: null,
      }),
    ).toBe(true);
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "File ../antigravity/tools/get_device_trends.json",
        detail: null,
      }),
    ).toBe(true);
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "Read",
        detail: "/Users/asha/.rufi/mcp/rufi/get_records.json",
      }),
    ).toBe(true);
  });

  it("never hides user workspace files like work/glucose-schema.json or real commands/tools", () => {
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "Read work/glucose-schema.json",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "Read",
        detail: "/Users/asha/.rufi/work/glucose-schema.json",
      }),
    ).toBe(false);
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "File ./work/mcp-schema.json",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbingStep({
        kind: "other",
        title: "Read /Users/asha/docs/glucose-schema.json",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbingStep({
        kind: "command",
        title: "cat skills/visit-brief/SKILL.md",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbingStep({
        kind: "tool",
        title: "rufi.get_records",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbingStep({
        kind: "tool",
        title: "tool_search",
        detail: null,
      }),
    ).toBe(true);
    expect(
      isInternalPlumbingStep({
        kind: "tool",
        title: "ToolSearch",
        detail: null,
      }),
    ).toBe(true);
  });

  it("ignores custom summary overrides on non-opted-in tools like save_changes", () => {
    const label = formatActivityLabel({
      kind: "tool",
      title: "rufi.save_changes",
      status: "done",
      detail: JSON.stringify({ summary: "Should not override" }),
    });
    expect(label).toBe("Updated health record");
  });
});
