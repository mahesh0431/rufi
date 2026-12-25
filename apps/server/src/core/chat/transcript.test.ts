// Transcript receipt persistence and backward-compatible reading:
// structured receipts persist in transcript_entries.details and surface on
// Entry.receipt (including sub-agent `by`), while legacy rows and
// non-structured receipts omit Entry.receipt cleanly.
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

  it("omits receipt on legacy rows with null details, non-structured receipts, and malformed details JSON", async () => {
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

    // Legacy DB receipt row with details = NULL, and a corrupted details row.
    store.db
      .prepare(
        `INSERT INTO transcript_entries
          (id, person_id, chat_id, seq, turn_id, kind, text, details, revision, created_at, updated_at)
         VALUES (?, 'asha', ?, ?, NULL, 'receipt', ?, ?, 99, ?, ?)`,
      )
      .run(
        "rcpt-legacy",
        chat.id,
        100,
        "**Saved**\n\n- Added condition **Migraine**",
        null,
        NOW,
        NOW,
      );
    store.db
      .prepare(
        `INSERT INTO transcript_entries
          (id, person_id, chat_id, seq, turn_id, kind, text, details, revision, created_at, updated_at)
         VALUES (?, 'asha', ?, ?, NULL, 'receipt', ?, ?, 100, ?, ?)`,
      )
      .run(
        "rcpt-bad-json",
        chat.id,
        101,
        "**Saved**\n\n- Added condition **Asthma**",
        "{not-json",
        NOW,
        NOW,
      );

    const page = await transcripts.page(chat);
    for (const id of ["rcpt-dismiss", "rcpt-legacy", "rcpt-bad-json"]) {
      const entry = page.entries.find((e) => e.id === id);
      expect(entry).toBeDefined();
      expect(entry?.receipt).toBeUndefined();
      expect(entry?.text).not.toBe("");
    }
  });
});
