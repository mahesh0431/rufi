import { describe, expect, it } from "vitest";
import type { Entry, Turn } from "@rufi/contracts";
import {
  activityIds,
  activitySegmentIndex,
  activityTurnId,
  addOlder,
  apply,
  emptyTranscript,
  foldedReplies,
  isActivitySegmentRunning,
  isSegmentedTurn,
  lines,
  streamingTailLabel,
} from "./transcript-state.ts";

const chat = { model: "gpt-6-astra", effort: "medium" as const, context: null };

function entry(
  id: string,
  seq: number,
  text: string,
  overrides: Partial<Entry> = {},
): Entry {
  return {
    id,
    seq,
    turnId: "t-1",
    kind: "reply",
    text,
    activity: null,
    detail: null,
    status: "running",
    createdAt: "2026-10-01T09:00:00Z",
    updatedAt: "2026-10-01T09:00:00Z",
    ...overrides,
  };
}

function turn(id: string, overrides: Partial<Turn> = {}): Turn {
  return {
    id,
    model: "gpt-6-astra",
    effort: "medium",
    before: null,
    status: "running",
    endReason: null,
    endText: null,
    resetsAt: null,
    startedAt: "2026-10-01T09:00:00Z",
    endedAt: null,
    newThread: false,
    ...overrides,
  };
}

describe("transcript-state streamRevision cursor", () => {
  it("does not advance streamRevision when an older page arrives with a newer DB revision", () => {
    const opened = apply(emptyTranscript, {
      type: "snapshot",
      revision: 20,
      chat,
      entries: [entry("e-2", 2, "Hello")],
      turns: [],
      before: 2,
    });
    expect(opened.streamRevision).toBe(20);

    // Older history page read while a live rev-21 write committed on the server.
    const withOlder = addOlder(
      opened,
      {
        revision: 21,
        chat,
        entries: [entry("e-1", 1, "Earlier")],
        turns: [],
        before: null,
      },
      opened.window,
    );
    expect(withOlder.streamRevision).toBe(20);
    expect(withOlder.entries["e-1"]?.text).toBe("Earlier");

    // Live rev-21 delta still applies cleanly and advances streamRevision.
    const afterDelta = apply(withOlder, {
      type: "delta",
      revision: 21,
      entryId: "e-2",
      text: " world",
      updatedAt: "2026-10-01T09:00:01Z",
      status: "done",
    });
    expect(afterDelta.streamRevision).toBe(21);
    expect(afterDelta.entries["e-2"]?.text).toBe("Hello world");
    expect(afterDelta.entries["e-2"]?.status).toBe("done");
  });
});

describe("transcript-state lines Activity placement", () => {
  it("keeps Activity permanently above the reply while running and after completion", () => {
    const running = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Check my labs", { kind: "message", status: "done" }),
        entry("e-step", 2, "read_labs", {
          kind: "activity",
          activity: "tool",
          status: "done",
        }),
        entry("e-reply", 3, "Your TSH is 4.6.", {
          kind: "reply",
          status: "running",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(lines(running)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply",
    ]);

    const completed = apply(running, {
      type: "update",
      revision: 2,
      entries: [
        entry("e-reply", 3, "Your TSH is 4.6.", {
          kind: "reply",
          status: "done",
        }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:05Z",
        }),
      ],
    });
    expect(lines(completed)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply",
    ]);
  });

  it("folds intermediate pre-final replies into Activity in chronological order and leaves only the final reply outside", () => {
    const state = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Check my labs", { kind: "message", status: "done" }),
        entry("e-reply-1", 2, "Let me check your lab results.", {
          kind: "reply",
          status: "done",
        }),
        entry("e-step", 3, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "done",
        }),
        entry("e-reply-2", 4, "Your TSH is 4.6 mIU/L.", {
          kind: "reply",
          status: "done",
        }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:05Z",
        }),
      ],
      before: null,
    });
    expect(lines(state)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply-2",
    ]);
    expect(activityIds(state, "t-1")).toEqual(["e-reply-1", "e-step"]);
  });

  it("folds a reply into Activity as soon as a later step or reply arrives in the same turn", () => {
    const midTurn = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Hello", { kind: "message", status: "done" }),
        entry("e-reply", 2, "Checking now.", { kind: "reply", status: "done" }),
        entry("e-step", 3, "ls", {
          kind: "activity",
          activity: "command",
          status: "done",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(lines(midTurn)).toEqual(["d:e-msg", "e:e-msg", "s:t-1"]);
    expect(activityIds(midTurn, "t-1")).toEqual(["e-reply", "e-step"]);

    const twoReplies = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Hello", { kind: "message", status: "done" }),
        entry("e-reply-1", 2, "Working on it.", {
          kind: "reply",
          status: "done",
        }),
        entry("e-reply-2", 3, "All done.", { kind: "reply", status: "done" }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:05Z",
        }),
      ],
      before: null,
    });
    expect(lines(twoReplies)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply-2",
    ]);
    expect(activityIds(twoReplies, "t-1")).toEqual(["e-reply-1"]);
  });

  it("places Activity above the reply when stepsGone is true and no steps remain", () => {
    const state = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Hello", { kind: "message", status: "done" }),
        entry("e-reply", 2, "Done", { kind: "reply", status: "done" }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:05Z",
          stepsGone: true,
        }),
      ],
      before: null,
    });
    expect(lines(state)).toEqual(["d:e-msg", "e:e-msg", "s:t-1", "e:e-reply"]);
  });

  it("emits no Activity row when a turn finishes without steps and without stepsGone", () => {
    const state = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Hello", { kind: "message", status: "done" }),
        entry("e-reply", 2, "Hi", { kind: "reply", status: "done" }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:05Z",
        }),
      ],
      before: null,
    });
    expect(lines(state)).toEqual(["d:e-msg", "e:e-msg", "e:e-reply"]);
  });

  it("hides internal schema and skill plumbing reads and omits empty Activity once finished", () => {
    const onlyPlumbingDone = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Hi", { kind: "message", status: "done" }),
        entry("e-schema", 2, "File ../antigravity/tools/get_records.json", {
          kind: "activity",
          activity: "other",
          status: "done",
        }),
        entry("e-skill", 3, "Read /app/skills/reading-the-record/SKILL.md", {
          kind: "activity",
          activity: "other",
          status: "done",
        }),
        entry("e-reply", 4, "Hello!", { kind: "reply", status: "done" }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:05Z",
        }),
      ],
      before: null,
    });
    expect(activityIds(onlyPlumbingDone, "t-1")).toEqual([]);
    expect(lines(onlyPlumbingDone)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "e:e-reply",
    ]);

    const mixedWithTool = apply(onlyPlumbingDone, {
      type: "update",
      revision: 2,
      entries: [
        entry("e-tool", 3.5, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "done",
        }),
      ],
      turns: [],
    });
    expect(activityIds(mixedWithTool, "t-1")).toEqual(["e-tool"]);
    expect(lines(mixedWithTool)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply",
    ]);
  });

  it("places a running turn's Activity after the message before steps arrive, or where the turn started when empty", () => {
    const beforeSteps = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Hello", { kind: "message", status: "done" }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(lines(beforeSteps)).toEqual(["d:e-msg", "e:e-msg", "s:t-1"]);

    const noEntriesYet = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-prev", 1, "Earlier", {
          turnId: null,
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T08:59:00Z",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(lines(noEntriesYet)).toEqual(["d:e-prev", "e:e-prev", "s:t-1"]);
  });

  it("preserves promoted replies before a question, handles fractional step seqs chronologically, and ignores trailing hidden steps", () => {
    // 1) Reply immediately before a question stays visible even when a later reply follows in the same turn.
    const withQuestion = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Book a visit", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-note", 2, "Checking your record first.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-q", 3, "Which clinic suits you?", {
          kind: "question",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
        entry("e-after", 4, "ok: saved", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:03Z",
        }),
      ],
      turns: [
        turn("t-1", { status: "completed", endedAt: "2026-10-01T09:00:04Z" }),
      ],
      before: null,
    });
    expect([...foldedReplies(withQuestion)]).toEqual([]);
    expect(lines(withQuestion)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "e:e-note",
      "e:e-q",
      "e:e-after",
    ]);

    // 2) Server fractional step seq (1.000003) created AFTER intro reply (seq 2) folds intro both while running and completed, in chronological order.
    const fractionalRunning = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Compare sleep", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-step", 1.000003, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "running",
          createdAt: "2026-10-01T09:00:02Z",
        }),
        entry("e-intro", 2, "Let me check your sleep first.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect([...foldedReplies(fractionalRunning)]).toEqual(["e-intro"]);
    expect(activityIds(fractionalRunning, "t-1")).toEqual([
      "e-intro",
      "e-step",
    ]);
    expect(lines(fractionalRunning)).toEqual(["d:e-msg", "e:e-msg", "s:t-1"]);

    const fractionalDone = apply(fractionalRunning, {
      type: "update",
      revision: 2,
      entries: [
        entry("e-step", 1.000003, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
        entry("e-final", 3, "Your average sleep is 7h 20m.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:05Z",
        }),
      ],
      turns: [
        turn("t-1", { status: "completed", endedAt: "2026-10-01T09:00:05Z" }),
      ],
    });
    expect([...foldedReplies(fractionalDone)]).toEqual(["e-intro"]);
    expect(activityIds(fractionalDone, "t-1")).toEqual(["e-intro", "e-step"]);
    expect(lines(fractionalDone)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-final",
    ]);

    // 3) Trailing hidden plumbing step or blank reasoning AFTER the only reply never folds the answer.
    const trailingHidden = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Hi", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-reply", 2, "Hello!", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-skill", 3, "Read /skills/health/SKILL.md", {
          kind: "activity",
          activity: "other",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
        entry("e-blank", 4, "   ", {
          kind: "reasoning",
          status: "done",
          createdAt: "2026-10-01T09:00:03Z",
        }),
      ],
      turns: [
        turn("t-1", { status: "completed", endedAt: "2026-10-01T09:00:04Z" }),
      ],
      before: null,
    });
    expect([...foldedReplies(trailingHidden)]).toEqual([]);
    expect(lines(trailingHidden)).toEqual(["d:e-msg", "e:e-msg", "e:e-reply"]);
  });
});

describe("transcript-state streamingTailLabel", () => {
  it("returns null before any visible reply renders, in whole mode while streaming, and once finished", () => {
    const onlyActivity = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Check my labs", { kind: "message", status: "done" }),
        entry("e-step", 2, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "running",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(streamingTailLabel(onlyActivity, "paragraphs")).toBeNull();

    // First unfinished paragraph is not yet visible in paragraph mode.
    const firstParagraphOnly = apply(onlyActivity, {
      type: "update",
      revision: 2,
      entries: [
        entry("e-step", 2, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "done",
        }),
        entry("e-reply", 3, "Your TSH is 4.6 mIU/L.", {
          kind: "reply",
          status: "running",
        }),
      ],
      turns: [],
    });
    expect(streamingTailLabel(firstParagraphOnly, "paragraphs")).toBeNull();
    // In word-by-word mode, whole words already render visibly.
    expect(streamingTailLabel(firstParagraphOnly, "words")).toBe("Writing…");
    // In whole mode, nothing shows while streaming.
    expect(streamingTailLabel(firstParagraphOnly, "whole")).toBeNull();

    // Once paragraph 1 finishes (second block starts), paragraph mode shows "Writing…".
    const streamingTwoBlocks = apply(firstParagraphOnly, {
      type: "delta",
      revision: 3,
      entryId: "e-reply",
      text: "\n\nNext paragraph still buffering",
      updatedAt: "2026-10-01T09:00:02Z",
      status: "running",
    });
    expect(streamingTailLabel(streamingTwoBlocks, "paragraphs")).toBe(
      "Writing…",
    );
    expect(streamingTailLabel(streamingTwoBlocks, "whole")).toBeNull();

    // Vanishes immediately on turn completion.
    const completed = apply(streamingTwoBlocks, {
      type: "update",
      revision: 4,
      entries: [
        entry(
          "e-reply",
          3,
          "Your TSH is 4.6 mIU/L.\n\nNext paragraph still buffering",
          { kind: "reply", status: "done" },
        ),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:05Z",
        }),
      ],
    });
    expect(streamingTailLabel(completed, "paragraphs")).toBeNull();
  });

  it("switches to Working · <step> when a running or post-reply step is active alongside a visible reply", () => {
    // Promoted reply before a question stays visible while a follow-up tool runs.
    const runningStepAfterVisibleReply = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Review meds", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-intro", 2, "I found two recent prescriptions.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-q", 3, "Include older refills?", {
          kind: "question",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
        entry("e-tool", 4, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "running",
          createdAt: "2026-10-01T09:00:03Z",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(streamingTailLabel(runningStepAfterVisibleReply, "paragraphs")).toBe(
      "Working · Checking health record",
    );

    // A reasoning step running alongside a visible streaming reply uses its heading.
    const runningReasoning = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Summarize labs", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-reason", 2, "**Comparing thyroid trends**\nLooking at 2025.", {
          kind: "reasoning",
          status: "running",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-reply", 3, "First paragraph.\n\nSecond paragraph", {
          kind: "reply",
          status: "running",
          createdAt: "2026-10-01T09:00:02Z",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(streamingTailLabel(runningReasoning, "paragraphs")).toBe(
      "Working · Comparing thyroid trends",
    );

    // Once that reasoning step finishes and is before the reply, tail returns to "Writing…".
    const reasoningDone = apply(runningReasoning, {
      type: "update",
      revision: 2,
      entries: [
        entry("e-reason", 2, "**Comparing thyroid trends**\nLooking at 2025.", {
          kind: "reasoning",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
      ],
      turns: [],
    });
    expect(streamingTailLabel(reasoningDone, "paragraphs")).toBe("Writing…");

    // A reply folded into Activity (followed directly by a step with no question) leaves no visible reply -> null.
    const foldedMidTurn = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Check labs", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-reply", 2, "Let me check.\n\nHold on.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-step", 3, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "running",
          createdAt: "2026-10-01T09:00:02Z",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(streamingTailLabel(foldedMidTurn, "paragraphs")).toBeNull();

    // A reply starting with an open rufi-visual fence renders a loading card in paragraphs mode,
    // so it counts as visible for the tail while staying hidden in whole mode.
    const visualFirst = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Chart my sleep", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-reply", 2, "```rufi-visual\n<div>building", {
          kind: "reply",
          status: "running",
          createdAt: "2026-10-01T09:00:01Z",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(streamingTailLabel(visualFirst, "paragraphs")).toBe("Writing…");
    expect(streamingTailLabel(visualFirst, "whole")).toBeNull();
  });
});

describe("transcript-state mid-turn steer boundary and Activity segmentation", () => {
  it("keeps pre-steer replies outside Activity and splits post-steer steps below the steer bubble even with fractional seqs", () => {
    // Running turn after a mid-turn steer (before post-steer steps arrive):
    // segment 0 settles above pre-steer reply; segment 1 starts running below steer.
    const steeredBeforeWork = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Add vitamin D", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-step-1", 1.000001, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-reply-1", 2, "Should I save Vitamin D as daily?", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
        entry("e-steer", 3, "Yes, save as daily", {
          kind: "steer",
          status: "done",
          createdAt: "2026-10-01T09:00:03Z",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect([...foldedReplies(steeredBeforeWork)]).toEqual([]);
    expect(lines(steeredBeforeWork)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply-1",
      "e:e-steer",
      "s:t-1#1",
    ]);
    expect(activityIds(steeredBeforeWork, "t-1")).toEqual(["e-step-1"]);
    expect(activityIds(steeredBeforeWork, "t-1#1")).toEqual([]);
    expect(isActivitySegmentRunning(steeredBeforeWork, "t-1")).toBe(false);
    expect(isActivitySegmentRunning(steeredBeforeWork, "t-1#1")).toBe(true);
    expect(isSegmentedTurn(steeredBeforeWork, "t-1")).toBe(true);
    expect(activityTurnId("t-1#1")).toBe("t-1");
    expect(activitySegmentIndex("t-1")).toBe(0);
    expect(activitySegmentIndex("t-1#1")).toBe(1);
    // No visible reply in segment 1 yet -> tail stays hidden so it never duplicates s:t-1#1.
    expect(streamingTailLabel(steeredBeforeWork, "paragraphs")).toBeNull();

    // Post-steer thinking + tool steps arrive with server fractional seq anchored to opening seq 1!
    // Pre-steer reply MUST NOT fold, and post-steer steps MUST stay below e-steer in s:t-1#1.
    const withPostSteerSteps = apply(steeredBeforeWork, {
      type: "update",
      revision: 2,
      entries: [
        entry(
          "e-think-2",
          1.000002,
          "**User confirmation received**\nSaving daily dose.",
          {
            kind: "reasoning",
            status: "done",
            createdAt: "2026-10-01T09:00:04Z",
          },
        ),
        entry("e-step-2", 1.000003, "rufi.save_records", {
          kind: "activity",
          activity: "tool",
          status: "running",
          createdAt: "2026-10-01T09:00:05Z",
        }),
      ],
      turns: [],
    });
    expect([...foldedReplies(withPostSteerSteps)]).toEqual([]);
    expect(lines(withPostSteerSteps)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply-1",
      "e:e-steer",
      "s:t-1#1",
    ]);
    expect(activityIds(withPostSteerSteps, "t-1")).toEqual(["e-step-1"]);
    expect(activityIds(withPostSteerSteps, "t-1#1")).toEqual([
      "e-think-2",
      "e-step-2",
    ]);
    expect(isActivitySegmentRunning(withPostSteerSteps, "t-1")).toBe(false);
    expect(isActivitySegmentRunning(withPostSteerSteps, "t-1#1")).toBe(true);
    expect(streamingTailLabel(withPostSteerSteps, "paragraphs")).toBeNull();

    // Segment 1 starts streaming a visible reply -> tail activates for segment 1.
    const streamingPostSteerReply = apply(withPostSteerSteps, {
      type: "update",
      revision: 3,
      entries: [
        entry("e-step-2", 1.000003, "rufi.save_records", {
          kind: "activity",
          activity: "tool",
          status: "done",
          createdAt: "2026-10-01T09:00:05Z",
        }),
        entry("e-reply-2", 4, "Saved Vitamin D daily.\n\nNext note", {
          kind: "reply",
          status: "running",
          createdAt: "2026-10-01T09:00:06Z",
        }),
      ],
      turns: [],
    });
    expect(lines(streamingPostSteerReply)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply-1",
      "e:e-steer",
      "s:t-1#1",
      "e:e-reply-2",
    ]);
    expect(streamingTailLabel(streamingPostSteerReply, "paragraphs")).toBe(
      "Writing…",
    );

    // Turn finishes: both segments settle cleanly in chronological order.
    const completed = apply(streamingPostSteerReply, {
      type: "update",
      revision: 4,
      entries: [
        entry("e-reply-2", 4, "Saved Vitamin D daily.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:06Z",
        }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:07Z",
        }),
      ],
    });
    expect([...foldedReplies(completed)]).toEqual([]);
    expect(lines(completed)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply-1",
      "e:e-steer",
      "s:t-1#1",
      "e:e-reply-2",
    ]);
    expect(isActivitySegmentRunning(completed, "t-1")).toBe(false);
    expect(isActivitySegmentRunning(completed, "t-1#1")).toBe(false);
    expect(streamingTailLabel(completed, "paragraphs")).toBeNull();
  });

  it("never duplicates stepsGone onto post-steer segments and keeps single-segment turns unchanged", () => {
    const prunedSteered = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Check labs", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-reply-1", 2, "Found two labs. Include thyroid?", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-steer", 3, "Yes please", {
          kind: "steer",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
        entry("e-reply-2", 4, "Your TSH is 4.6 mIU/L.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:03Z",
        }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:04Z",
          stepsGone: true,
        }),
      ],
      before: null,
    });
    // Segment 0 shows stepsGone; segment 1 has no steps so it emits no duplicate Activity row.
    expect(lines(prunedSteered)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-reply-1",
      "e:e-steer",
      "e:e-reply-2",
    ]);

    // Normal unsteered turn remains a single segment with bare turnId key.
    const normal = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Hi", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-step", 2, "rufi.get_records", {
          kind: "activity",
          activity: "tool",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-reply", 3, "Hello!", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
      ],
      turns: [turn("t-1", { status: "running" })],
      before: null,
    });
    expect(isSegmentedTurn(normal, "t-1")).toBe(false);
    expect(isActivitySegmentRunning(normal, "t-1")).toBe(true);
    expect(lines(normal)).toEqual(["d:e-msg", "e:e-msg", "s:t-1", "e:e-reply"]);

    // Early steer before any reply with stepsGone=true still shows one pruned Activity notice.
    const earlySteerPruned = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg", 1, "Check labs", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-steer", 2, "Include last year too", {
          kind: "steer",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-reply", 3, "Here are both years.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:03Z",
          stepsGone: true,
        }),
      ],
      before: null,
    });
    expect(lines(earlySteerPruned)).toEqual([
      "d:e-msg",
      "e:e-msg",
      "s:t-1",
      "e:e-steer",
      "e:e-reply",
    ]);

    // Multiple consecutive opening messages stay in segment 0 (not split as a steer).
    const multiOpening = apply(emptyTranscript, {
      type: "snapshot",
      revision: 1,
      chat,
      entries: [
        entry("e-msg-1", 1, "First note", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:00Z",
        }),
        entry("e-msg-2", 2, "Second note", {
          kind: "message",
          status: "done",
          createdAt: "2026-10-01T09:00:01Z",
        }),
        entry("e-reason", 3, "**Checking both**", {
          kind: "reasoning",
          status: "done",
          createdAt: "2026-10-01T09:00:02Z",
        }),
        entry("e-reply", 4, "Got both notes.", {
          kind: "reply",
          status: "done",
          createdAt: "2026-10-01T09:00:03Z",
        }),
      ],
      turns: [
        turn("t-1", {
          status: "completed",
          endedAt: "2026-10-01T09:00:04Z",
        }),
      ],
      before: null,
    });
    expect(isSegmentedTurn(multiOpening, "t-1")).toBe(false);
    expect(lines(multiOpening)).toEqual([
      "d:e-msg-1",
      "e:e-msg-1",
      "e:e-msg-2",
      "s:t-1",
      "e:e-reply",
    ]);
  });
});
