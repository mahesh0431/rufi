import { describe, expect, it } from "vitest";
import { friendlyStep, isInternalPlumbing } from "./step-words.ts";

describe("step-words friendlyStep", () => {
  it("maps Rufi MCP tools and statuses to plain English", () => {
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "rufi.get_records",
        detail: '{"kind":"result"}',
        status: "done",
      }),
    ).toBe("Checked health record");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "rufi.get_overview",
        detail: null,
        status: "running",
      }),
    ).toBe("Checking health record");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "mcp__rufi__query_health_data",
        detail: null,
        status: "done",
      }),
    ).toBe("Queried health data");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "rufi.save_changes",
        detail: null,
        status: "running",
      }),
    ).toBe("Updating health record");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "rufi.save_changes",
        detail: null,
        status: "done",
      }),
    ).toBe("Updated health record");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "mcp__rufi__save_changes",
        detail: null,
        status: "failed",
      }),
    ).toBe("Couldn't update health record");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "rufi.get_device_trends",
        detail: null,
        status: "done",
      }),
    ).toBe("Checked health device trends");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "Checking 2025 creatinine trend",
        detail: '{"kind":"result","summary":"Checking 2025 creatinine trend"}',
        status: "running",
      }),
    ).toBe("Checking 2025 creatinine trend");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "web_search",
        text: "Searched: HbA1c reference range",
        detail: null,
        status: "done",
      }),
    ).toBe("Searched: HbA1c reference range");
  });

  it("never matches lookalike tools or commands to Rufi record writes", () => {
    expect(
      friendlyStep({
        kind: "activity",
        activity: "tool",
        text: "other.save_changes",
        detail: null,
        status: "done",
      }),
    ).not.toBe("Updated health record");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "command",
        text: "cat ./tools/save_changes.ts",
        detail: "exit 0",
        status: "done",
      }),
    ).toBe("Ran analysis");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "command",
        text: "python3 -c 'print(1)'",
        detail: null,
        status: "running",
      }),
    ).toBe("Running analysis");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "command",
        text: "python3 -c 'exit(1)'",
        detail: "exit 1",
        status: "failed",
      }),
    ).toBe("Analysis failed");
  });

  it("maps standard activity kinds and preserves notes and folded replies as plain text", () => {
    expect(
      friendlyStep({
        kind: "activity",
        activity: "web_search",
        text: "HbA1c reference range",
        detail: null,
        status: "done",
      }),
    ).toBe("Searched: HbA1c reference range");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "file_change",
        text: "chart.png",
        detail: null,
        status: "done",
      }),
    ).toBe("Updated files");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "sub_agent",
        text: "Reader",
        detail: null,
        status: "running",
      }),
    ).toBe("Running helper");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "picture",
        text: "Diagram",
        detail: null,
        status: "done",
      }),
    ).toBe("Created image");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "note",
        text: "Checking your fasting glucose next.",
        detail: null,
        status: "done",
      }),
    ).toBe("Checking your fasting glucose next.");
    expect(
      friendlyStep({
        kind: "reply",
        activity: null,
        text: "Read 7/10 of your notes; checking the rest.",
        detail: null,
        status: "done",
      }),
    ).toBe("Read 7/10 of your notes; checking the rest.");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "other",
        text: "ToolSearch",
        detail: "select:mcp__rufi__save_changes",
        status: "running",
      }),
    ).toBe("Checking tools");
    expect(
      friendlyStep({
        kind: "activity",
        activity: "other",
        text: "tool_search",
        detail: "save_changes",
        status: "done",
      }),
    ).toBe("Checked tools");
  });
});

describe("step-words isInternalPlumbing", () => {
  it("identifies internal MCP schema and skill reads while keeping real steps visible", () => {
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "other",
        text: "File ../antigravity/tools/get_device_trends.json",
        detail: null,
      }),
    ).toBe(true);
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: null,
        text: "Read",
        detail: "/Users/asha/.rufi/mcp/rufi/get_records.json",
      }),
    ).toBe(true);
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "other",
        text: "Read /app/skills/reading-the-record/SKILL.md",
        detail: null,
      }),
    ).toBe(true);
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "other",
        text: "Skill",
        detail: "reading-the-record",
      }),
    ).toBe(true);
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "other",
        text: "ToolSearch",
        detail: "select:mcp__rufi__save_changes",
      }),
    ).toBe(true);
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: null,
        text: "tool_search",
        detail: "save_changes",
      }),
    ).toBe(true);

    // Non-plumbing reads, including user files named `*-schema.json`, stay visible.
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "other",
        text: "Read work/glucose-schema.json",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "other",
        text: "Read",
        detail: "/Users/asha/.rufi/work/glucose-schema.json",
      }),
    ).toBe(false);
    expect(
      friendlyStep({
        kind: "activity",
        activity: "other",
        text: "Read work/glucose-schema.json",
        detail: null,
        status: "done",
      }),
    ).toBe("Read file");
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "other",
        text: "Read /work/notes.txt",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "tool",
        text: "rufi.get_records",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbing({
        kind: "activity",
        activity: "command",
        text: "cat skills/reading-the-record/SKILL.md",
        detail: null,
      }),
    ).toBe(false);
    expect(
      isInternalPlumbing({
        kind: "reply",
        activity: null,
        text: "Read skills/SKILL.md",
        detail: null,
      }),
    ).toBe(false);
  });
});
