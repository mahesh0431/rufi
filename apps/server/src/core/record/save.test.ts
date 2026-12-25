import { recentSaves } from "./read.ts";
import { threadViews } from "./threads.ts";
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
import { reminderPlan } from "../reminders/plan.ts";
import { dosesOn, timingOf } from "../timing/doses.ts";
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
  it("accepts spacing and case variants of mmHg without changing the printed reading", async () => {
    store.db.exec(`UPDATE tests SET unit='mm HG' WHERE id='tst-bp';
      UPDATE results SET unit='mm Hg',test_number=128,test_second_number=84 WHERE id='res-a9'`);
    await say("Link my blood pressure readings");
    const result = await save([
      {
        action: "change",
        kind: "test",
        id: "tst-bp",
        fields: { canonical_key: "blood_pressure" },
      },
    ]);
    expect(result.ok).toBe(true);
    expect(row("tests", "tst-bp")).toMatchObject({
      unit: "mmHg",
      canonical_key: "blood_pressure",
    });
    expect(row("results", "res-a9")).toMatchObject({
      unit: "mm Hg",
      test_number: 128,
      test_second_number: 84,
    });
  });

  it("refuses to turn a recorded 168 lb into 168 kg by assigning the weight key", async () => {
    store.db.exec(`UPDATE tests SET unit='lb' WHERE id='tst-weight';
      UPDATE results SET unit='lb',value_text='168',value_number=168,test_number=168 WHERE test_id='tst-weight'`);
    await say("Link my weight to the scale");
    const result = await save([
      {
        action: "change",
        kind: "test",
        id: "tst-weight",
        fields: { canonical_key: "weight" },
      },
    ]);
    expect(result.ok).toBe(false);
    expect(result.body.issues[0]?.fix).toMatch(/lb.*kg/);
    expect(row("tests", "tst-weight")).toMatchObject({
      unit: "lb",
      canonical_key: null,
    });
    expect(
      rows(
        "SELECT value FROM unified_measurements WHERE person_id='asha' AND metric='weight'",
      ),
    ).toEqual([]);
  });

  it("names the test holding the key and rolls back both changes", async () => {
    await say("Use Weight for my scale");
    const key = { canonical_key: "weight" };
    const result = await save([
      { kind: "test", action: "change", id: "tst-weight", fields: key },
      {
        kind: "test",
        action: "add",
        fields: {
          name: "Home weight",
          category: "measurement",
          unit: "kg",
          ...key,
        },
      },
    ]);
    expect(result.ok).toBe(false);
    expect(result.body.issues[0]?.fix).toContain("Weight (tst-weight)");
    expect(row("tests", "tst-weight").canonical_key).toBeNull();
    expect(rows("SELECT id FROM tests WHERE name='Home weight'")).toEqual([]);
  });

  it("removing a source cannot mark an unrelated extract saved", async () => {
    store.db.exec(
      `INSERT INTO document_extracts (id,person_id,document_id,page,seq,copy_version,kind,fields,original,created_at) VALUES ('pending','asha','doc-asha-aug',2,1,1,'visit','{}','{}','${SUNDAY_10AM}')`,
    );
    await say("Take the first page off this result");
    const result = await save([
      {
        kind: "result",
        action: "remove_source",
        id: "res-a1",
        from: [
          {
            document: "doc-asha-aug",
            page: 1,
            extract: { id: "pending", version: 1 },
          },
        ],
      },
    ]);
    expect(result.ok).toBe(true);
    expect(row("document_extracts", "pending")).toMatchObject({
      status: "pending",
      operation_id: null,
      record_id: null,
    });
  });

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

  it("refuses unsupported or malformed medicine days rules and plans reminders for valid ones", async () => {
    await say("I take Vitamin D 60,000 IU every Sunday for 8 weeks at 9am");
    const before = written();
    for (const [n, badDays] of [
      "FREQ=WEEKLY;BYDAY=SU;COUNT=8",
      "FREQ=WEEKLY;BYDAY=SU;UNTIL=20261220",
      "every Sunday",
      "FREQ=DAILY;INTERVAL=0",
      "FREQ=DAILY;BYHOUR=9",
    ].entries()) {
      const refused = await save(
        [
          {
            kind: "medicine_use",
            action: "add",
            fields: {
              name: "Vitamin D3",
              strength: "60,000 IU",
              times: ["09:00"],
              days: badDays,
              status: "current",
              remind: true,
            },
          },
        ],
        `call-bad-${String(n)}`,
      );
      expect(refused.ok).toBe(false);
    }
    expect(written()).toEqual(before);

    // Also refused even when remind is false (Today still schedules doses from days).
    const refusedNoRemind = await save(
      [
        {
          kind: "medicine_use",
          action: "add",
          fields: {
            name: "Vitamin D3",
            times: ["09:00"],
            days: "FREQ=WEEKLY;BYDAY=SU;COUNT=8",
            status: "current",
            remind: false,
          },
        },
      ],
      "call-bad-noremind",
    );
    expect(refusedNoRemind.ok).toBe(false);
    expect(written()).toEqual(before);

    // Valid rule with WKST + until saves cleanly and produces real doses & reminder plan.
    const saved = await save(
      [
        {
          kind: "medicine_use",
          action: "add",
          fields: {
            name: "Vitamin D3",
            strength: "60,000 IU",
            times: ["09:00"],
            days: "FREQ=WEEKLY;BYDAY=SU;WKST=MO",
            started: { date: "2026-11-01", words: "1 Nov 2026" },
            until: { date: "2026-12-20", words: "20 Dec 2026" },
            status: "current",
            remind: true,
          },
        },
      ],
      "call-good-vitd",
    );
    expect(saved.ok).toBe(true);
    const medId = saved.body.result.changes[0]?.id ?? "";
    const row = rows(
      `SELECT * FROM medicine_uses WHERE id = '${medId}'`,
    )[0] as Record<string, unknown>;
    expect(dosesOn(timingOf(row), new Date(2026, 10, 1))).toHaveLength(1);
    expect(dosesOn(timingOf(row), new Date(2026, 10, 2))).toHaveLength(0);

    const plan = await reminderPlan(reader.query, "asha", "2026-11-01", 14);
    const vitDAt = plan.doses
      .filter((d) => d.medicines.some((m) => m.id === medId))
      .map((d) => d.at);
    expect(vitDAt).toEqual([
      "2026-11-01T09:00",
      "2026-11-08T09:00",
      "2026-11-15T09:00",
    ]);

    // Legacy row with an invalid days rule still cannot have reminders turned on.
    store.db
      .prepare("UPDATE medicine_uses SET days = ? WHERE id = ?")
      .run("FREQ=WEEKLY;BYDAY=SU;COUNT=8", "med-a1");
    const legacyRefused = await save(
      [
        {
          kind: "medicine_use",
          action: "change",
          id: "med-a1",
          fields: { times: ["09:00"], remind: true },
        },
      ],
      "call-legacy-bad",
    );
    expect(legacyRefused.ok).toBe(false);

    // Removing a legacy row that already has remind=1 and an invalid days rule still works.
    store.db
      .prepare("UPDATE medicine_uses SET remind = 1, times = ? WHERE id = ?")
      .run('["09:00"]', "med-a1");
    const legacyRemoved = await save(
      [
        {
          kind: "medicine_use",
          action: "remove",
          id: "med-a1",
        },
      ],
      "call-legacy-remove",
    );
    expect(legacyRemoved.ok).toBe(true);

    // Impossible February-only 31st schedule is rejected even with remind: false.
    const feb31 = await save(
      [
        {
          kind: "medicine_use",
          action: "add",
          fields: {
            name: "Monthly Shot",
            times: ["09:00"],
            days: "DTSTART;VALUE=DATE:20260201\nRRULE:FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31",
            status: "current",
            remind: false,
          },
        },
      ],
      "call-feb31",
    );
    expect(feb31.ok).toBe(false);
  });

  it("says a symptom on its receipt card in plain words, its date once", async () => {
    await say("Calf tightness since the walk");
    await save(
      [
        {
          kind: "symptom",
          action: "add",
          fields: {
            name: "Calf tightness",
            status: "ongoing",
            onset: { date: "2026-10-02", words: "since the walk" },
            severity: "Mild",
            location: "Right calf",
            intermittent: true,
          },
        },
      ],
      "call-structured-symptom",
    );
    const symptom = (await transcripts.page(chat)).entries
      .filter((entry) => entry.kind === "receipt")
      .at(-1);
    expect(symptom?.receipt?.items[0]?.detail).toBe(
      "ongoing · since 2 Oct 2026 · Mild · Right calf · comes and goes",
    );
  });

  it("builds structured receipt payloads across actions and record kinds alongside backward-compatible Markdown", async () => {
    await say("Log everything from today's check-in");
    const added = await save(
      [
        {
          kind: "medicine_use",
          action: "add",
          fields: {
            name: "Vitamin D3_Plus*",
            strength: "10,000 IU",
            directions: "daily",
            status: "current",
            started: { date: "2026-10-03", words: "yesterday" },
          },
        },
        {
          kind: "result",
          action: "add",
          fields: {
            test: "HbA1c",
            value: "6.4",
            unit: "%",
            in_test: "tst-hba1c",
            measured: { date: "2026-10-03", words: "yesterday" },
          },
        },
        {
          kind: "result",
          action: "add",
          fields: {
            test: "Weight",
            value: "61.2",
            unit: "kg",
            in_test: "tst-weight",
            measured: { date: "2026-10-04", words: "today" },
          },
        },
        {
          kind: "test",
          action: "add",
          fields: {
            category: "lab",
            name: "Ferritin",
            section: "Iron",
            unit: "ng/mL",
          },
        },
        {
          kind: "visit",
          action: "add",
          fields: {
            setting: "clinic",
            doctor: "Dr. Rao",
            place: "City Clinic",
            as_written: "Routine check-in.",
          },
        },
        {
          kind: "follow_up",
          action: "add",
          fields: { title: "Recheck Vitamin D", status: "open" },
        },
        {
          kind: "none_known",
          action: "add",
          fields: { category: "allergies" },
        },
        {
          kind: "profile",
          action: "change",
          id: "asha",
          fields: { blood_group: "O+" },
        },
        {
          kind: "medicine_use",
          action: "change",
          id: "med-a2",
          fields: { status: "paused" },
        },
      ],
      "call-structured-1",
    );
    expect(added.ok).toBe(true);
    const ids = added.body.result.changes.map((c) => c.id);
    const [medId, labId, measId, testId, visitId, followId] = ids;

    // Transcript entry keeps Markdown text AND structured receipt payload.
    const page1 = await transcripts.page(chat);
    const receipt1 = page1.entries.find((e) => e.kind === "receipt");
    expect(receipt1?.text).toContain("**Saved**");
    expect(receipt1?.text).toContain("Vitamin D3\\_Plus\\*");
    expect(receipt1?.receipt).toEqual({
      title: "Saved",
      items: [
        {
          action: "add",
          category: "Lab result",
          label: "HbA1c 6.4 %",
          name: "HbA1c",
          value: "6.4 %",
          date: "2026-10-03",
          detail: "3 Oct 2026",
          source: "Your message",
          path: `/tests/tst-hba1c?open=${String(labId)}`,
        },
        {
          action: "add",
          category: "Measurement",
          label: "Weight 61.2 kg",
          name: "Weight",
          value: "61.2 kg",
          date: "2026-10-04",
          detail: "4 Oct 2026",
          source: "Your message",
          path: `/record/measurement?open=${String(measId)}`,
        },
        {
          action: "add",
          category: "Medicine",
          label: "Vitamin D3_Plus* 10,000 IU",
          detail: "daily · current · since 3 Oct 2026",
          source: "Your message",
          path: `/record/medicine_use?open=${String(medId)}`,
        },
        {
          action: "change",
          category: "Medicine",
          label: "Creatine 5 g",
          detail: "status current → paused",
          source: "Your message",
          path: "/record/medicine_use?open=med-a2",
        },
        {
          action: "add",
          category: "Visit",
          label: "Dr. Rao · City Clinic",
          detail: "completed · clinic · Routine check-in.",
          source: "Your message",
          path: `/visits/${String(visitId)}`,
        },
        {
          action: "add",
          category: "Follow-up",
          label: "Recheck Vitamin D",
          detail: "open",
          source: "Your message",
          path: `/follow-ups?open=${String(followId)}`,
        },
        {
          action: "add",
          category: "Allergies",
          label: "No known allergies (as of 4 Oct 2026)",
          source: "Your message",
          path: "/record/allergy",
        },
        {
          action: "change",
          category: "Profile",
          label: "Your profile",
          detail: "blood group Not set → O+",
          source: "Your message",
          path: "/settings/profile",
        },
        {
          action: "add",
          category: "Test",
          label: "Ferritin",
          detail: "lab · Iron · ng/mL",
          source: "Your message",
          path: `/tests/${String(testId)}`,
        },
      ],
    });

    // remove omits path; restore restores path; link and unlink record source detail.
    await say("Update sources and toggle medicine");
    const removed = await save(
      [
        { kind: "medicine_use", action: "remove", id: medId },
        {
          kind: "result",
          action: "link",
          id: "res-a7",
          from: [{ document: "doc-asha-aug", page: 2 }],
        },
      ],
      "call-structured-2",
    );
    expect(removed.ok).toBe(true);

    const restored = await save(
      [
        { kind: "medicine_use", action: "restore", id: medId },
        {
          kind: "result",
          action: "remove_source",
          id: "res-a7",
          from: [{ document: "doc-asha-aug", page: 2 }],
        },
      ],
      "call-structured-3",
    );
    expect(restored.ok).toBe(true);

    const page2 = await transcripts.page(chat);
    const allReceipts = page2.entries.filter((e) => e.kind === "receipt");
    expect(allReceipts[1]?.receipt).toEqual({
      title: "Saved",
      items: [
        {
          action: "link",
          category: "Lab result",
          label: "Vitamin D 22 ng/mL",
          name: "Vitamin D",
          value: "22 ng/mL",
          date: "2026-05",
          flag: "Low",
          detail: "Source: Sunrise Labs August.pdf, p. 2",
          path: "/tests/tst-vitd?open=res-a7",
        },
        {
          action: "remove",
          category: "Medicine",
          label: "Vitamin D3_Plus* 10,000 IU",
        },
      ],
    });
    expect(allReceipts[2]?.receipt).toEqual({
      title: "Saved",
      items: [
        {
          action: "unlink",
          category: "Lab result",
          label: "Vitamin D 22 ng/mL",
          name: "Vitamin D",
          value: "22 ng/mL",
          date: "2026-05",
          flag: "Low",
          detail: "Removed source: Sunrise Labs August.pdf, p. 2",
          path: "/tests/tst-vitd?open=res-a7",
        },
        {
          action: "restore",
          category: "Medicine",
          label: "Vitamin D3_Plus* 10,000 IU",
          path: `/record/medicine_use?open=${String(medId)}`,
        },
      ],
    });
  });
});

it("refuses cross-person links and restores ordered membership from the previous save", async () => {
  await say("Keep thyroid results together");
  const members = [{ kind: "test", id: "tst-ft4" }];
  const add = await save([
    {
      kind: "thread",
      action: "add",
      fields: { name: "Thyroid", main_test: "tst-tsh", members },
    },
  ]);
  expect(add.ok).toBe(true);
  const id = add.body.result.changes[0]?.id ?? "";
  const change = { kind: "thread", action: "change", id };
  const foreign = await save(
    [{ ...change, fields: { members: [{ kind: "test", id: "tst-ldl" }] } }],
    "wrong",
  );
  expect(foreign.ok).toBe(false);
  expect(() => {
    store.db
      .prepare("UPDATE record_links SET to_id='tst-ldl' WHERE from_id=?")
      .run(id);
  }).toThrow("FOREIGN KEY");
  expect(
    (await save([{ ...change, fields: { members: [] } }], "clear")).ok,
  ).toBe(true);
  const last = (await recentSaves(store, "asha"))[0]?.changes[0];
  expect(last).toMatchObject({ before: { members }, after: { members: [] } });
  if (!last || !("before" in last)) throw new Error("missing previous fields");
  expect((await save([{ ...change, fields: last.before }], "undo")).ok).toBe(
    true,
  );
  const views = threadViews(store);
  expect(await views.thread("asha", id)).toMatchObject({
    thread: { members },
    main: { latest: { id: "res-a5" } },
  });
  expect(await views.thread("ravi", id)).toBeUndefined();
});
