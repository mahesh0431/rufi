import { describe, expect, it } from "vitest";
import { addOlder, apply, emptyTranscript } from "./transcript-state.ts";

const chat = { model: "gpt-6-astra", effort: "medium" as const, context: null };

function entry(id: string, seq: number, text: string) {
  return {
    id,
    seq,
    turnId: "t-1",
    kind: "reply" as const,
    text,
    activity: null,
    detail: null,
    status: "running" as const,
    createdAt: "2026-10-01T09:00:00Z",
    updatedAt: "2026-10-01T09:00:00Z",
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
