// Record read views: person scope + current-only filtering (including after
// undo), corrupt-row fault isolation, and Today active-medicine safety filter.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RecordPage } from "@rufi/contracts/record";
import { beforeEach, describe, expect, it } from "vitest";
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
import { rufiCaller } from "../tools/tools.ts";
import { claimNotices } from "./notices.ts";
import { recordViews, type RecordViews } from "./views.ts";
import { vitalViews } from "./vitals.ts";
import { turnScope } from "../../../tests/scope.ts";

const family = await readFile(
  new URL("../../../tests/fixtures/fictional-family.sql", import.meta.url),
  "utf8",
);

let store: Store;
let reader: Store;
let views: RecordViews;
let transcripts: Transcripts;
let chat: ChatRow;
let said = 0;
let calls = 0;

beforeEach(async () => {
  const path = databasePath(await mkdtemp(join(tmpdir(), "rufi-views-")));
  store = openWritable(path);
  store.db.exec(family);
  reader = openReadOnly(path) as Store;
  views = recordViews(reader);
  said = 0;
  calls = 0;
  transcripts = openTranscripts(store, () => "2026-10-04T04:30:00.000Z");
  chat = (await transcripts.chat("asha")) as ChatRow;
  await transcripts.startTurn(chat, "t-1", {
    id: "thread-1",
    model: "gpt-6.1-sol",
  });
});

async function saveSaid(text: string, changes: object[]) {
  await transcripts.addMessage(chat, {
    id: `msg-${String(++said)}`,
    kind: "message",
    text,
    agentTurnId: "t-1",
  });
  const answer = await rufiCaller(
    reader,
    transcripts,
    () => undefined,
  )(turnScope(chat, "t-1"))(
    "save_changes",
    { changes },
    `call-${String(++calls)}`,
  );
  expect(answer.ok).toBe(true);
}

const idsOf = (page: RecordPage) =>
  page.groups.flatMap((group) => group.rows.map((row) => row.id));

describe("record views", () => {
  it("enforces person scope and shows only current rows, including after amendments and undo", async () => {
    expect(await views.detail("asha", "result", "res-r1")).toBeUndefined();
    expect(idsOf(await views.page("ravi", "lab_result"))).toEqual([
      "res-r1",
      "res-r2",
    ]);

    const ferritin = ["asha", "ravi"].flatMap((person) =>
      [1, 2, 3].map(
        (month) =>
          `('${person}-fer-${String(month)}', '${person}', 'Ferritin', '${String(20 + month)}', ${String(20 + month)}, 'µg/L', '2026-0${String(month)}-15', '2026-10-01T10:00:00Z', NULL, 'tst-fer-${person}', ${String(20 + month)})`,
      ),
    );
    store.db.exec(`
      INSERT INTO tests (id, person_id, category, name) VALUES
        ('tst-fer-asha', 'asha', 'lab', 'Ferritin'), ('tst-fer-ravi', 'ravi', 'lab', 'Ferritin');
      INSERT INTO results (id, person_id, test_name, value_text, value_number, unit, measured_at, entered_at, replaces_id, test_id, test_number) VALUES
        ${ferritin.join(",\n")};`);

    const trend = async (person: string, id: string) =>
      (await views.labResults(person)).trends[id]?.map((value) => value.id);
    expect(await trend("asha", "asha-fer-3")).toEqual([
      "asha-fer-1",
      "asha-fer-2",
      "asha-fer-3",
    ]);
    expect(await trend("ravi", "ravi-fer-3")).toEqual([
      "ravi-fer-1",
      "ravi-fer-2",
      "ravi-fer-3",
    ]);

    await saveSaid("Remove February ferritin", [
      { kind: "result", action: "remove", id: "asha-fer-2" },
    ]);
    expect(await trend("asha", "asha-fer-3")).toEqual([
      "asha-fer-1",
      "asha-fer-3",
    ]);

    await saveSaid("Undo removal", [
      { kind: "result", action: "restore", id: "asha-fer-2" },
    ]);
    expect(await trend("asha", "asha-fer-3")).toEqual([
      "asha-fer-1",
      "asha-fer-2",
      "asha-fer-3",
    ]);
  });

  it("counts every current value of the same lab test", async () => {
    store.db
      .exec(`INSERT INTO results (id,person_id,test_name,value_text,measured_at,entered_at,test_id)
    VALUES ('linked','asha','TSH','5','2026-09-01','2026-09-02T10:00:00Z','tst-tsh')`);
    const expanded = await views.labResults("asha", true);
    const pages = expanded.pages ?? [];
    expect(pages.map((p) => p.test.id)).toEqual(
      expanded.sections.flatMap((s) => s.tests.map((t) => t.test.id)),
    );
    const tsh = pages.find((p) => p.test.id === "tst-tsh");
    expect(tsh).toEqual(await views.test("asha", "tst-tsh"));
    expect(tsh?.values.map((v) => [v.row.id, v.report?.issuer])).toEqual([
      ["linked", undefined],
      ["res-a5", "Sunrise Labs"],
    ]);
    expect(
      expanded.sections
        .flatMap((s) => s.tests)
        .find((t) => t.test.id === "tst-tsh")?.count,
    ).toBe(2);
  });

  it("puts the clinic's and home readings of a vital together, only the person's own", async () => {
    store.db.exec(`
      INSERT INTO tests (id, person_id, category, name, unit, canonical_key) VALUES
        ('tst-bp-asha', 'asha', 'measurement', 'BP', 'mmHg', 'blood_pressure'),
        ('tst-bp-ravi', 'ravi', 'measurement', 'BP', 'mmHg', 'blood_pressure');
      INSERT INTO results (id, person_id, test_name, value_text, value_number, second_number, unit, measured_at, entered_at, test_id, test_number, test_second_number) VALUES
        ('bp-a', 'asha', 'BP', '134/84', 134, 84, 'mmHg', '2026-10-01', '2026-10-01T10:00:00Z', 'tst-bp-asha', 134, 84),
        ('bp-r', 'ravi', 'BP', '150/95', 150, 95, 'mmHg', '2026-10-01', '2026-10-01T10:00:00Z', 'tst-bp-ravi', 150, 95);
      INSERT INTO device_sources (id, person_id, system, name, created_at, reporting_zone) VALUES
        ('src-a', 'asha', 'apple_health', 'iPhone', '2026-10-01T00:00:00Z', 'UTC'),
        ('src-r', 'ravi', 'apple_health', 'iPhone', '2026-10-01T00:00:00Z', 'UTC');
      INSERT INTO device_readings (person_id, source_id, system, external_id, metric, start_ms, end_ms, value, value2, producer_id, producer_name) VALUES
        ('asha', 'src-a', 'apple_health', 'home-1', 'blood_pressure', 1790935200000, 1790935200000, 125, 79, 'cuff', 'Cuff'),
        ('asha', 'src-a', 'apple_health', 'home-2', 'blood_pressure', 1791021600000, 1791021600000, 123, 78, 'cuff', 'Cuff'),
        ('ravi', 'src-r', 'apple_health', 'home-3', 'blood_pressure', 1791021600000, 1791021600000, 151, 96, 'cuff', 'Cuff');`);
    const pressureOf = async (personId: string) => {
      const { vitals } = await vitalViews(reader).vitals(personId);
      const found = vitals.filter(({ key }) => key === "blood_pressure");
      expect(found).toHaveLength(1);
      return {
        clinic: found[0]?.values?.map(({ row }) => row.id),
        home: found[0]?.home.map(({ value, second }) => [value, second]),
      };
    };
    // One vital, the newest home reading first, with nothing of the other's.
    expect(await pressureOf("asha")).toEqual({
      clinic: ["bp-a"],
      home: [
        [123, 78],
        [125, 79],
      ],
    });
    expect(await pressureOf("ravi")).toEqual({
      clinic: ["bp-r"],
      home: [[151, 96]],
    });
  });

  it("degrades a corrupt stored row to a problem item without breaking the page", async () => {
    store.db.exec(
      `INSERT INTO tests (id, person_id, category, name) VALUES ('tst-iron', 'asha', 'lab', 'Iron');
       INSERT INTO results (id, person_id, test_name, value_text, measured_at, entered_at, test_id)
       VALUES ('res-bad', 'asha', 'Iron', '80', 'last week', '2026-10-01T10:00:00Z', 'tst-iron')`,
    );
    const lab = await views.labResults("asha");
    expect(lab.sections.at(-1)?.tests.map((test) => test.latest)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "result", id: "res-a8" }),
        {
          kind: "result",
          id: "res-bad",
          problem: "Its stored values don't fit a result.",
        },
      ]),
    );
  });

  it("today doses excludes stopped, paused, removed, and another person's medicines", async () => {
    store.db
      .exec(`INSERT INTO medicine_uses (id, person_id, name, strength, directions, status, times, days, started, until, remind, removed) VALUES
      ('m-amox', 'asha', 'Amoxicillin', '500 mg', 'twice daily', 'current', '["08:00","21:00"]', NULL, '2026-11-01T21:00', '2026-11-06T08:00', 1, 0),
      ('m-stop', 'asha', 'Ibuprofen', '400 mg', 'twice daily', 'stopped', '["08:00"]', NULL, NULL, NULL, 1, 0),
      ('m-pause', 'asha', 'Folic acid', '5 mg', 'once daily', 'paused', '["08:00"]', NULL, NULL, NULL, 1, 0),
      ('m-gone', 'asha', 'Cetirizine', '10 mg', 'at night', 'current', '["22:00"]', NULL, NULL, NULL, 1, 1),
      ('m-ravi', 'ravi', 'Amlodipine', '5 mg', 'once daily', 'current', '["07:00"]', NULL, NULL, NULL, 1, 0);`);

    const on = async (now: Date, person = "asha") =>
      (await recordViews(reader, () => now).today(person)).doses.map((d) => [
        d.at,
        d.medicine.name,
      ]);

    expect(await on(new Date(2026, 10, 2, 12))).toEqual([
      ["08:00", "Amoxicillin"],
      ["21:00", "Amoxicillin"],
    ]);
    expect(await on(new Date(2026, 10, 7, 12))).toEqual([]);
    expect(await on(new Date(2026, 10, 2, 12), "ravi")).toEqual([
      ["07:00", "Amlodipine"],
    ]);
  });

  it("today carries the next day's own doses, bounded and logged like today's", async () => {
    store.db
      .exec(`INSERT INTO medicine_uses (id, person_id, name, strength, status, times, days, started, until, removed) VALUES
      ('m-ends', 'asha', 'Amoxicillin', '500 mg', 'current', '["08:00","21:00"]', NULL, NULL, '2026-11-03T08:00', 0),
      ('m-starts', 'asha', 'Folic acid', '5 mg', 'current', '["07:00"]', NULL, '2026-11-03', NULL, 0),
      ('m-sunday', 'asha', 'Vitamin D', NULL, 'current', '["09:00"]', 'FREQ=WEEKLY;BYDAY=SU', NULL, NULL, 0),
      ('m-ravi', 'ravi', 'Amlodipine', '5 mg', 'current', '["07:00"]', NULL, NULL, NULL, 0);
      INSERT INTO dose_log (id, person_id, medicine_use_id, dose_at, state, logged_at, received_at, logged_by) VALUES
      ('d-early', 'asha', 'm-ends', '2026-11-03T08:00', 'skipped', '2026-11-02T18:00:00.000Z', '2026-11-02T18:00:00.000Z', 'mac');`);
    const today = await recordViews(
      reader,
      () => new Date(2026, 10, 2, 23, 59),
    ).today("asha");
    const brief = ({
      at,
      past,
      medicine,
      logged,
    }: (typeof today.doses)[number]) => [
      at,
      medicine.name,
      past,
      logged?.state,
    ];
    expect(today.day).toBe("2026-11-02");
    expect(today.doses.map(brief)).toEqual([
      ["08:00", "Amoxicillin", true, undefined],
      ["21:00", "Amoxicillin", true, undefined],
    ]);
    expect(today.tomorrow?.day).toBe("2026-11-03");
    expect(today.tomorrow?.doses.map(brief)).toEqual([
      ["07:00", "Folic acid", false, undefined],
      ["08:00", "Amoxicillin", false, "skipped"],
    ]);
  });

  it("Mac notices hide follow-up titles and medicine names by default, show names only when opted in, and exclude iPhone-only reminders", async () => {
    store.db.exec(`
      INSERT INTO follow_ups (id, person_id, title, due_kind, due_date, status, removed)
        VALUES ('fu-priv', 'asha', 'Secret thyroid biopsy', 'date', '2026-11-02', 'open', 0);
      INSERT INTO medicine_uses (id, person_id, name, strength, status, times, remind, removed) VALUES
        ('m-priv', 'asha', 'Amoxicillin', '500 mg', 'current', '["08:00"]', 1, 0),
        ('m-ravi-phone', 'ravi', 'Atorvastatin', '20 mg', 'current', '["08:00"]', 1, 0);
      INSERT INTO paired_apps (id, person_id, kind, name, key_sha256, paired_at)
        VALUES ('app-r1', 'ravi', 'iphone', 'Ravi''s iPhone', 'hash-r1', '2026-10-01T09:00:00Z');
      INSERT INTO reminder_settings (person_id, show, ring)
        VALUES ('ravi', 'names', 'iphone');
    `);

    const defaultNotices = await claimNotices(
      store.query,
      new Date(2026, 10, 2, 8, 10),
    );
    expect(JSON.stringify(defaultNotices)).not.toContain("Secret thyroid");
    expect(JSON.stringify(defaultNotices)).not.toContain("Amoxicillin");
    expect(JSON.stringify(defaultNotices)).not.toContain("Atorvastatin");
    expect(defaultNotices).toEqual([
      expect.objectContaining({
        personId: "asha",
        due: 1,
        medicines: 1,
        show: "count",
      }),
    ]);

    store.db.exec(`
      DELETE FROM notices WHERE medicine_use_id IS NOT NULL;
      INSERT OR REPLACE INTO reminder_settings (person_id, show, ring)
        VALUES ('asha', 'names', 'mac');
    `);
    const namedNotices = await claimNotices(
      store.query,
      new Date(2026, 10, 2, 8, 15),
    );
    expect(namedNotices).toEqual([
      expect.objectContaining({
        personId: "asha",
        medicines: 1,
        show: "names",
        names: ["Amoxicillin 500 mg"],
      }),
    ]);
  });
});

it("keeps appointments out of last visit, tells each once and never marks it overdue", async () => {
  const now = new Date(2026, 11, 25, 9);
  const timed = recordViews(reader, () => now);
  await saveSaid("Saw Dr Rao on the 20th and will see Dr Iyer on the 29th", [
    {
      kind: "visit",
      action: "add",
      fields: { doctor: "Dr Rao", date: { date: "2026-12-20", words: "20th" } },
    },
    {
      kind: "visit",
      action: "add",
      fields: {
        doctor: "Dr Iyer",
        status: "planned",
        date: { date: "2026-12-29T10:30", words: "29th" },
      },
    },
  ]);
  const overview = await timed.overview("asha");
  expect(overview?.tiles.find((t) => t.kind === "visit")).toMatchObject({
    count: 1,
    latest: { label: "Dr Rao" },
  });
  expect(overview?.needsYou.visits?.map((v) => v.doctor)).toEqual(["Dr Iyer"]);
  expect(await claimNotices(store.query, now)).toEqual([]);
  expect(
    await claimNotices(store.query, new Date(2026, 11, 29, 7)),
  ).toMatchObject([{ personId: "asha", visits: 1 }]);
  expect(await claimNotices(store.query, new Date(2026, 11, 29, 11))).toEqual(
    [],
  );
  expect(await claimNotices(store.query, new Date(2026, 11, 30))).toEqual([]);
  store.db.exec("UPDATE visits SET date='2027-01' WHERE status='planned'");
  expect(await claimNotices(store.query, new Date(2027, 0, 1, 7))).toEqual([]);
});
