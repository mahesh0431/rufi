// Question cards in Rufi's chat (ADR 0036): Rufi-AI-only privilege boundary,
// idempotent/atomic card writes, and chat/person-scoped single-answer guard.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../store/database.ts";
import { forAgent, rufiCaller, type TurnScope } from "../tools/tools.ts";
import { turnScope } from "../../../tests/scope.ts";
import { chatQueue, QueueRefusal, type ChatQueue } from "./queue.ts";
import {
  transcripts as openTranscripts,
  type ChatRow,
  type Transcripts,
} from "./transcript.ts";

const family = await readFile(
  new URL("../../../tests/fixtures/fictional-family.sql", import.meta.url),
  "utf8",
);

const CARD = {
  key: "Lipid panel, 12 Aug 2026",
  details: "- LDL 138 mg/dL\n- HDL 41 mg/dL",
  question: "Save these 2 results to your health record?",
  answers: [
    {
      label: "Save",
      description: "Adds them to your health record",
      recommended: true,
    },
    { label: "Not now" },
  ],
};

let store: Store;
let reader: Store;
let transcripts: Transcripts;
let queue: ChatQueue;
let chat: ChatRow;
let turns = 0;

beforeEach(async () => {
  const path = databasePath(await mkdtemp(join(tmpdir(), "rufi-question-")));
  store = openWritable(path);
  store.db.exec(family);
  reader = openReadOnly(path) as Store;
  transcripts = openTranscripts(store, () => "2026-11-10T09:00:00.000Z");
  queue = chatQueue(store, () => "2026-11-10T09:00:00.000Z");
  chat = (await transcripts.chat("asha")) as ChatRow;
  turns = 0;
  await nextTurn();
});

async function nextTurn(...inputs: string[]) {
  turns += 1;
  await transcripts.startTurn(
    chat,
    `t-${String(turns)}`,
    { id: "thread-1", model: "gpt-6.1-sol" },
    inputs,
  );
}

async function call(
  tool: string,
  input: unknown,
  callId: string,
  scope: TurnScope = turnScope(chat, `t-${String(turns)}`),
) {
  const answer = await rufiCaller(reader, transcripts, () => undefined)(scope)(
    tool,
    input,
    callId,
  );
  return {
    ok: answer.ok,
    body: JSON.parse(answer.text) as {
      result: Record<string, unknown>;
      error?: string;
    },
  };
}

const cards = () =>
  store.db
    .prepare(
      "SELECT id, card, answer FROM transcript_entries WHERE kind = 'question'",
    )
    .all()
    .map((row) => ({ ...row }));

describe("question cards", () => {
  it("ask is Rufi AI's alone: not offered to terminal AI and refused for sub-agents", async () => {
    const names = forAgent(
      () => ({ store: reader, personId: undefined }),
      () => undefined,
    ).specs.map((spec) => spec.name);
    expect(names).not.toContain("ask");

    const helper = {
      ...turnScope(chat, `t-${String(turns)}`),
      agent: "agent-2",
      label: "Lab reader",
    };
    const asked = await call("ask", CARD, "agent-2/1/call-ask", helper);
    expect(asked.ok).toBe(false);
    expect(cards()).toEqual([]);
  });

  it("replays idempotently by callId and rolls back atomically when tool_calls write fails", async () => {
    store.db.exec(
      "CREATE TEMP TRIGGER full BEFORE INSERT ON tool_calls WHEN NEW.tool = 'ask' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    const failed = await call("ask", CARD, "call-ask").catch(() => undefined);
    expect(failed?.ok).not.toBe(true);
    expect(cards()).toEqual([]);
    expect(store.db.prepare("SELECT id FROM tool_calls").all()).toEqual([]);

    store.db.exec("DROP TRIGGER full");
    const first = await call("ask", CARD, "call-ask");
    expect(first.ok).toBe(true);
    const again = await call(
      "ask",
      { ...CARD, question: "Different?" },
      "call-ask",
    );
    expect(again.body.result).toMatchObject({ id: first.body.result["id"] });
    expect(cards()).toHaveLength(1);
  });

  it("enforces chat/person scope, valid option bounds, and single-answer semantics", async () => {
    const asked = await call("ask", CARD, "call-ask");
    const id = asked.body.result["id"] as string;
    const ravi = (await transcripts.chat("ravi")) as ChatRow;

    for (const bad of [
      () => queue.accept(ravi, "m-ravi", "Save", [{ type: "question", id }]),
      () =>
        queue.accept(chat, "m-oob", "Save", [
          { type: "question", id, answer: 2 },
        ]),
      () =>
        queue.accept(chat, "m-bad", "Save", [{ type: "question", id: "nope" }]),
    ]) {
      await expect(bad()).rejects.toThrow(QueueRefusal);
    }

    await queue.accept(
      chat,
      "m-1",
      "Save",
      [{ type: "question", id, answer: 0 }],
      "queue",
    );
    await nextTurn("m-1");
    expect(cards()).toEqual([
      expect.objectContaining({
        id,
        answer: JSON.stringify({ message: "m-1", index: 0 }),
      }),
    ]);

    // A later answer leaves the first answer in place.
    await queue.accept(
      chat,
      "m-2",
      "Not now",
      [{ type: "question", id, answer: 1 }],
      "queue",
    );
    await nextTurn("m-2");
    expect(cards()).toEqual([
      expect.objectContaining({
        id,
        answer: JSON.stringify({ message: "m-1", index: 0 }),
      }),
    ]);
  });
});
