// Saving to the record (ADR 0005 / ADR 0006): atomic multi-record save +
// receipt + undo, rollback on error, replay idempotency, person scope,
// chat-only write boundary, clinical health safety rules, document-result
// immutability + single amendment, Settings profile audit trail, and medicine
// reminder timing guard.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  transcripts as openTranscripts,
  type ChatRow,
  type Transcripts,
} from "../chat/transcript.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../store/database.ts";
import { rufiCaller, forAgent } from "../tools/tools.ts";
import { turnScope } from "../../../tests/scope.ts";
import { saveChanges, type FormOrigin } from "./save.ts";

const TZ = process.env["TZ"];
process.env["TZ"] = "Asia/Kolkata";
afterAll(() => {
  if (TZ === undefined) delete process.env["TZ"];
  else process.env["TZ"] = TZ;
});

const family = await readFile(
  new URL("../../../tests/fixtures/fictional-family.sql", import.meta.url),
  "utf8",
);
const SUNDAY_10AM = "2026-10-04T04:30:00.000Z";

let store: Store;
let reader: Store;
let transcripts: Transcripts;
let chat: ChatRow;
let said = 0;

beforeEach(async () => {
  const path = databasePath(await mkdtemp(join(tmpdir(), "rufi-save-")));
  store = openWritable(path);
  store.db.exec(family);
  reader = openReadOnly(path) as Store;
  transcripts = openTranscripts(store, () => SUNDAY_10AM);
  chat = (await transcripts.chat("asha")) as ChatRow;
  said = 0;
  await transcripts.startTurn(chat, "t-1", {
    id: "thread-1",
    model: "gpt-6.1-sol",
  });
});

async function say(text: string, to = chat): Promise<string> {
  const id = `msg-${String(++said)}`;
  await transcripts.addMessage(to, {
    id,
    kind: "message",
    text,
    agentTurnId: "t-1",
  });
  return id;
}

async function save(changes: unknown[], callId = "call-1", to = chat) {
  const answer = await rufiCaller(
    reader,
    transcripts,
    () => undefined,
  )(turnScope(to, "t-1"))("save_changes", { changes }, callId);
  return {
    ok: answer.ok,
    body: JSON.parse(answer.text) as Record<string, unknown> & {
      result: {
        receipt: string;
        changes: { kind: string; id: string }[];
        note?: string;
      };
      issues: { path: string; fix: string }[];
    },
  };
}

async function enter(
  fields: Record<string, unknown>,
  {
    form = "settings",
    sending = "sending-1",
    person = "asha",
    id = "asha",
  }: { form?: FormOrigin; sending?: string; person?: string; id?: string } = {},
) {
  return store.query
    .transaction()
    .execute((trx) =>
      saveChanges(
        trx,
        { personId: person, form, callId: sending, now: SUNDAY_10AM },
        { changes: [{ kind: "profile", action: "change", id, fields }] },
      ),
    );
}

const row = (table: string, id: string) =>
  store.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<
    string,
    unknown
  >;
const rows = (sql: string) => store.db.prepare(sql).all();
const receipts = () =>
  rows(
    "SELECT text FROM transcript_entries WHERE kind = 'receipt' ORDER BY seq",
  );

const written = () => ({
  operations: rows("SELECT * FROM operations"),
  changes: rows("SELECT * FROM record_changes"),
  receipts: receipts(),
  medicines: rows("SELECT * FROM medicine_uses ORDER BY id"),
  symptoms: rows("SELECT * FROM symptoms"),
  sources: rows("SELECT * FROM record_sources ORDER BY rowid"),
  revision: row("chats", chat.id)["revision"],
});

describe("save_changes", () => {
  it("writes multi-record save, operation, record_changes, and receipt in one tx; reverse restores prior state", async () => {
    await say("I stopped creatine because of a stomach upset");
    const before = row("medicine_uses", "med-a2");
    const saved = await save([
      {
        kind: "medicine_use",
        action: "change",
        id: "med-a2",
        fields: { status: "stopped" },
      },
      { kind: "symptom", action: "add", fields: { name: "Stomach upset" } },
    ]);
    expect(saved.ok).toBe(true);
    const symptom = saved.body.result.changes[1]?.id ?? "";
    expect(row("medicine_uses", "med-a2")["status"]).toBe("stopped");
    expect(row("symptoms", symptom)["name"]).toBe("Stomach upset");
    expect(rows("SELECT * FROM operations")).toHaveLength(1);
    expect(rows("SELECT * FROM record_changes")).toHaveLength(2);
    expect(receipts()).toHaveLength(1);
    expect(receipts()[0]?.text).toContain("stopped");
    expect(receipts()[0]?.text).toContain("Stomach upset");

    await say("Yes, undo that");
    const undone = await save(
      [
        {
          kind: "medicine_use",
          action: "change",
          id: "med-a2",
          fields: { status: "current" },
        },
        { kind: "symptom", action: "remove", id: symptom },
      ],
      "call-2",
    );
    expect(undone.ok).toBe(true);
    expect(row("medicine_uses", "med-a2")).toEqual(before);
    expect(row("symptoms", symptom)["removed"]).toBe(1);
    expect(receipts()).toHaveLength(2);
  });

  it("rolls back the entire save when one change is invalid", async () => {
    await say("I have a headache and stop unknown medicine");
    const before = written();
    const refused = await save([
      { kind: "symptom", action: "add", fields: { name: "Headache" } },
      {
        kind: "medicine_use",
        action: "change",
        id: "no-such-med",
        fields: { status: "stopped" },
      },
    ]);
    expect(refused.ok).toBe(false);
    expect(written()).toEqual(before);
  });

  it("replays same call_id idempotently and refuses reused call_id with different changes", async () => {
    await say("I have a headache");
    const change = {
      kind: "symptom",
      action: "add",
      fields: { name: "Headache" },
    };
    const first = await save([change], "call-7");
    const again = await save([change], "call-7");
    expect(again.body.result).toEqual({
      ...first.body.result,
      note: "This call was already saved.",
    });
    expect(rows("SELECT * FROM symptoms")).toHaveLength(1);
    expect(receipts()).toHaveLength(1);

    const other = await save(
      [{ ...change, fields: { name: "Migraine" } }],
      "call-7",
    );
    expect(other.ok).toBe(false);
    expect(rows("SELECT * FROM symptoms")).toHaveLength(1);
  });

  it("enforces person scope across records, tests, and profiles, writing nothing", async () => {
    await say("Stop my atorvastatin and update profile");
    const before = written();
    const refused = await save([
      {
        kind: "medicine_use",
        action: "change",
        id: "med-r1",
        fields: { status: "stopped" },
      },
      { kind: "symptom", action: "add", fields: { name: "Toothache" } },
    ]);
    expect(refused.ok).toBe(false);
    expect(row("medicine_uses", "med-r1")["status"]).toBe("current");
    expect(written()).toEqual(before);

    // Cross-person test ref refused.
    expect(
      (
        await save(
          [
            {
              kind: "result",
              action: "add",
              fields: {
                category: "lab",
                test: "LDL",
                value: "120",
                in_test: "tst-ldl",
              },
            },
          ],
          "call-test",
        )
      ).ok,
    ).toBe(false);

    // Cross-person profile change (chat & form) refused.
    const ravi = (await transcripts.chat("ravi")) as ChatRow;
    await transcripts.startTurn(ravi, "t-1", {
      id: "thread-ravi",
      model: "gpt-6.1-sol",
    });
    await say("My blood group is A-", ravi);
    expect(
      (
        await save(
          [
            {
              kind: "profile",
              action: "change",
              id: "asha",
              fields: { blood_group: "A-" },
            },
          ],
          "call-ravi",
          ravi,
        )
      ).ok,
    ).toBe(false);
    await expect(
      enter(
        { blood_group: "A-" },
        { form: "profile", person: "ravi", id: "asha" },
      ),
    ).rejects.toThrow("Nothing was saved");
    expect(row("profiles", "asha")["blood_group"]).toBeNull();
  });

  it("cannot save outside Rufi's chat", async () => {
    const answer = await forAgent(
      () => ({ store: reader, personId: "asha", callId: "call-1" }),
      () => undefined,
    ).call(
      "save_changes",
      {
        changes: [{ kind: "symptom", action: "add", fields: { name: "X" } }],
      },
      "call-1",
    );
    expect(JSON.parse(answer.text)).toMatchObject({
      ok: false,
      error: "Changes can be saved only in Rufi's own chat.",
    });
  });

  it("enforces health safety: no known allergies cannot coexist with active allergy, and two uses of one medicine stop independently", async () => {
    await say("I have no allergies");
    const statement = await save([
      { kind: "none_known", action: "add", fields: { category: "allergies" } },
    ]);
    const statementId = statement.body.result.changes[0]?.id ?? "";

    await say("I'm allergic to penicillin");
    const allergy = {
      kind: "allergy",
      action: "add",
      fields: { substance: "Penicillin" },
    };
    expect((await save([allergy], "call-2")).ok).toBe(false);
    expect(rows("SELECT * FROM allergies WHERE person_id = 'asha'")).toEqual(
      [],
    );

    const both = await save(
      [allergy, { kind: "none_known", action: "remove", id: statementId }],
      "call-3",
    );
    expect(both.ok).toBe(true);
    expect(
      (
        await save(
          [{ kind: "none_known", action: "restore", id: statementId }],
          "call-4",
        )
      ).ok,
    ).toBe(false);

    // Two uses of Metformin stop independently.
    await say("I also take metformin 500 mg at night");
    const night = await save(
      [
        {
          kind: "medicine_use",
          action: "add",
          fields: {
            name: "Metformin",
            strength: "500 mg",
            directions: "at night",
            status: "current",
          },
        },
      ],
      "call-5",
    );
    const nightId = night.body.result.changes[0]?.id ?? "";
    await say("Stop the night metformin");
    await save(
      [
        {
          kind: "medicine_use",
          action: "change",
          id: nightId,
          fields: { status: "stopped" },
        },
      ],
      "call-6",
    );
    expect(row("medicine_uses", nightId)["status"]).toBe("stopped");
    expect(row("medicine_uses", "med-a1")["status"]).toBe("current");
  });

  it("changes a document-sourced result only by amendment, keeping printed original and at most one current amendment", async () => {
    await say("The lab corrected my HbA1c to 6.6");
    expect(
      (
        await save([
          {
            kind: "result",
            action: "change",
            id: "res-a1",
            fields: { value: "6.6" },
          },
        ])
      ).ok,
    ).toBe(false);

    const amend = (value: string) => ({
      kind: "result",
      action: "add",
      fields: { test: "HbA1c", value, unit: "%", replaces: "res-a1" },
    });
    // Two simultaneous amendments of the same result are refused.
    expect((await save([amend("6.6"), amend("6.5")], "call-two")).ok).toBe(
      false,
    );

    const amended = await save([amend("6.6")], "call-2");
    expect(amended.ok).toBe(true);
    expect(row("results", "res-a1")["value_text"]).toBe("6.8");
  });

  it("saves Settings profile idempotently and allows reversal in chat with full audit trail", async () => {
    const first = await enter({
      birth_date: { date: "1991-03", words: "March 1991" },
    });
    const again = await enter({
      birth_date: { date: "1991-03", words: "March 1991" },
    });
    expect(again).toMatchObject({ id: first.id, fresh: false });
    await expect(enter({ blood_group: "A+" })).rejects.toThrow(
      "already used for another save",
    );

    await say("Undo my last profile change");
    const undone = await save([
      {
        kind: "profile",
        action: "change",
        id: "asha",
        fields: { birth_date: { date: "1990-03", words: "March 1990" } },
      },
    ]);
    expect(undone.ok).toBe(true);
    expect(row("profiles", "asha")).toMatchObject({
      birth_date: "1990-03",
      birth_date_words: "March 1990",
    });
    expect(
      rows(
        "SELECT o.origin FROM record_changes c JOIN operations o ON o.id = c.operation_id WHERE c.record_id = 'asha' ORDER BY o.seq",
      ),
    ).toEqual([{ origin: "settings" }, { origin: "chat" }]);
  });

  it("refuses medicine reminders without times atomically", async () => {
    await say("Remind me about metformin");
    const before = written();
    expect(
      (
        await save([
          {
            kind: "medicine_use",
            action: "change",
            id: "med-a1",
            fields: { remind: true },
          },
        ])
      ).ok,
    ).toBe(false);
    expect(written()).toEqual(before);

    await say("I take it at 8 and 8 at night, remind me");
    expect(
      (
        await save(
          [
            {
              kind: "medicine_use",
              action: "change",
              id: "med-a1",
              fields: { times: ["20:00", "08:00"], remind: true },
            },
          ],
          "call-2",
        )
      ).ok,
    ).toBe(true);

    await say("Clear the times");
    const after = written();
    expect(
      (
        await save(
          [
            {
              kind: "medicine_use",
              action: "change",
              id: "med-a1",
              fields: { times: null },
            },
            { kind: "symptom", action: "add", fields: { name: "Headache" } },
          ],
          "call-3",
        )
      ).ok,
    ).toBe(false);
    expect(written()).toEqual(after);
  });
});
