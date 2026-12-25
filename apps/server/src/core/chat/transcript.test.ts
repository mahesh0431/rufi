import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  transcripts as openTranscripts,
  type ChatRow,
  type Transcripts,
} from "./transcript.ts";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { saveChanges } from "../record/save.ts";

const family = await readFile(
  new URL("../../../tests/fixtures/fictional-family.sql", import.meta.url),
  "utf8",
);
const NOW = "2026-10-04T04:30:00.000Z";

let store: Store;
let transcripts: Transcripts;
let chat: ChatRow;

beforeEach(async () => {
  const path = databasePath(await mkdtemp(join(tmpdir(), "rufi-transcript-")));
  store = openWritable(path);
  store.db.exec(family);
  transcripts = openTranscripts(store, () => NOW);
  chat = (await transcripts.chat("asha")) as ChatRow;
  await transcripts.startTurn(chat, "t-1", {
    id: "thread-1",
    model: "gpt-6.1-sol",
  });
  await transcripts.addMessage(chat, {
    id: "msg-1",
    kind: "message",
    text: "Started magnesium 400 mg at night.",
    agentTurnId: "t-1",
  });
});

it("keeps running replies and turns that ended before the AI out of new conversations", async () => {
  await transcripts.appendReply(chat, "t-1", "reply-1", "Saved.", true);
  const earlier = () => transcripts.lastMessages(chat, 10);
  expect(await earlier()).toEqual([]);

  await transcripts.endTurn(chat, "t-1", { status: "completed" });
  // An agent turn without a thread pointer still reached the AI.
  store.db.exec(
    "UPDATE turns SET thread_id = NULL WHERE agent_turn_id = 't-1'",
  );
  expect(await earlier()).toEqual([{ from: "ai", text: "Saved." }]);

  // Older turns that stopped while reading files have neither ID.
  store.db.exec(
    "UPDATE turns SET agent_turn_id = NULL WHERE agent_turn_id = 't-1'",
  );
  expect(await earlier()).toEqual([]);
});

describe("transcript structured receipts", () => {
  it("persists structured receipt data with sub-agent label and surfaces it on page and since", async () => {
    const beforePage = await transcripts.page(chat);
    const saved = await transcripts.saveWithReceipt(
      chat,
      {
        agent: "ag-sub-1",
        agentTurn: "sub-t-1",
        ref: "t-1",
        callId: "call-sub-1",
        tool: "save_changes",
        input: {},
        startedAt: NOW,
        label: "Lab helper",
      },
      (trx, at, refs, turnId) =>
        saveChanges(
          trx,
          {
            personId: chat.personId,
            chatId: chat.id,
            turnId,
            callId: "call-sub-1",
            by: "Lab helper",
            now: at,
            refs,
          },
          {
            changes: [
              {
                kind: "medicine_use",
                action: "add",
                fields: {
                  name: "Magnesium",
                  strength: "400 mg",
                  directions: "at night",
                  status: "current",
                },
              },
            ],
          },
        ),
      () => ({ ok: true, text: "{}" }),
    );
    expect(saved.fresh).toBe(true);
    expect(
      store.db
        .prepare("SELECT details FROM transcript_entries WHERE id=?")
        .get(saved.id),
    ).toEqual({ details: null });
    const medId = saved.changes[0]?.id ?? "";

    const page = await transcripts.page(chat);
    const entry = page.entries.find((e) => e.id === saved.id);
    expect(entry?.kind).toBe("receipt");
    expect(entry?.text).toContain("**Saved** · Lab helper");
    expect(entry?.receipt).toEqual({
      title: "Saved",
      by: "Lab helper",
      items: [
        {
          action: "add",
          category: "Medicine",
          label: "Magnesium 400 mg",
          detail: "directions at night · current",
          source: "Your message",
          path: `/record/medicine_use?open=${medId}`,
        },
      ],
    });

    const catchUp = await transcripts.since(chat, beforePage.revision);
    expect(catchUp?.kind).toBe("update");
    if (catchUp?.kind === "update") {
      const streamed = catchUp.entries.find((e) => e.id === saved.id);
      expect(streamed?.receipt).toEqual(entry?.receipt);
    }
  });

  it("leaves dismissals as text", async () => {
    // Non-structured receipt (like dismissItems, where receiptData is omitted).
    await transcripts.saveWithReceipt(
      chat,
      {
        agent: "ag-1",
        agentTurn: "t-1",
        ref: "t-1",
        callId: "call-dismiss",
        tool: "dismiss_items",
        input: {},
        startedAt: NOW,
      },
      () =>
        Promise.resolve({
          id: "rcpt-dismiss",
          receipt:
            "**Set aside** 1 item from labs.pdf: not saved\n\n- **TSH 2.1** · page 1",
          fresh: true,
        }),
      () => ({ ok: true, text: "{}" }),
    );

    const page = await transcripts.page(chat);
    for (const id of ["rcpt-dismiss"]) {
      const entry = page.entries.find((e) => e.id === id);
      expect(entry).toBeDefined();
      expect(entry?.receipt).toBeUndefined();
      expect(entry?.text).not.toBe("");
    }
  });
});

it.each(["end", "interrupt"] as const)(
  "keeps Activity after %s with an empty agent database",
  async (how) => {
    store.db
      .prepare("INSERT INTO agent_owners VALUES ('root','asha',?,1,?)")
      .run(chat.id, NOW);
    transcripts.readSteps({
      of: () =>
        new Map([
          [
            "t-1",
            [
              {
                id: "step",
                position: 1,
                type: "step",
                kind: "tool",
                title: "Reading",
                detail: null,
                status: "running",
                text: null,
                createdAt: NOW,
                updatedAt: NOW,
                agent: "child",
              },
            ],
          ],
        ]),
      details: () => undefined,
      hasAgent: () => true,
    });
    if (how === "end")
      await transcripts.endTurn(chat, "t-1", { status: "completed" });
    else await transcripts.interruptRunning();
    const empty = openTranscripts(store, () => NOW);
    empty.readSteps({
      of: () => new Map(),
      details: () => undefined,
      hasAgent: () => false,
    });
    const step = (await empty.page(chat)).entries.find(
      (e) => e.kind === "activity",
    );
    expect(step?.text).toBe("Reading");
    expect(step?.status).not.toBe("running");
    expect(step?.agent).toBeUndefined();
    expect(await empty.details(chat, step?.id ?? "")).toEqual({
      details: null,
    });
    expect(await empty.details(chat, `${step?.id ?? ""}other`)).toBeUndefined();
  },
);
