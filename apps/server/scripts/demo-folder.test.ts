import { threadViews } from "../src/core/record/threads.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { briefText } from "../../web/src/brief-text.ts";
import { listBriefs, readBrief } from "../src/core/briefs/briefs.ts";
import { briefPdf } from "../src/core/briefs/pdf.ts";
import { transcripts } from "../src/core/chat/transcript.ts";
import { deviceOverview } from "../src/core/devices/browse.ts";
import { readHealthHistory } from "../src/core/devices/history.ts";
import { documents } from "../src/core/documents/documents.ts";
import { readings } from "../src/core/documents/reading.ts";
import { KINDS } from "../src/core/record/kinds.ts";
import { recordViews, waiting } from "../src/core/record/views.ts";
import {
  databasePath,
  openReadOnly,
  type Store,
} from "../src/core/store/database.ts";
import { demoFolder, resetDemo } from "./demo-folder.ts";
import { hillWalk } from "./golden-demo/dates.ts";

const TODAY = new Date("2026-12-25T12:00:00");

describe("pnpm demo's safety rails", () => {
  let root: string;
  let folder: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "rufi-demo-"));
    folder = demoFolder(root);
  });

  it("refuses when RUFI_HOME names another folder, and changes nothing", async () => {
    const other = join(root, "other");
    await expect(
      resetDemo(folder, { RUFI_HOME: other }, TODAY),
    ).rejects.toThrow(`RUFI_HOME is ${other}`);
    expect(await readdir(root)).toEqual([]);
  });

  it("refuses a folder that holds files with no mark, and leaves them untouched", async () => {
    await mkdir(folder);
    await writeFile(join(folder, "must-survive.txt"), "someone's file");

    await expect(resetDemo(folder, {}, TODAY)).rejects.toThrow(
      `${folder} isn't a demo folder that pnpm demo made`,
    );
    expect(await readFile(join(folder, "must-survive.txt"), "utf8")).toBe(
      "someone's file",
    );
  });
});

describe("Asha and Ravi’s demo", () => {
  let store: Store;
  let home: string;
  const views = () => recordViews(store, () => TODAY);
  const papers = () =>
    documents(store, home, () => TODAY.toISOString(), readings(store)).list(
      "asha",
    );

  // Keep the reset within Vitest’s hook timeout, including original imports.
  // All checks below share the same read-only record.
  beforeAll(async () => {
    home = demoFolder(await mkdtemp(join(tmpdir(), "rufi-demo-")));
    await resetDemo(home, {}, TODAY);
    const reader = openReadOnly(databasePath(home));
    assert(reader);
    store = reader;
    return () => {
      reader.close();
    };
  });

  it("keeps a source belonging to the same person for every saved fact", () => {
    const { db } = store;
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
      integrity_check: "ok",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    // Foreign keys check who owns the evidence. Check the record it cites too.
    for (const { table, name } of KINDS) {
      expect(
        db
          .prepare(`SELECT id FROM ${table} r WHERE NOT EXISTS (
        SELECT 1 FROM record_sources s WHERE s.person_id=r.person_id
          AND s.kind=? AND s.record_id=r.id AND s.removed_by IS NULL)`)
          .all(name),
        name,
      ).toEqual([]);
    }
    expect(
      db
        .prepare(
          "SELECT value_number FROM results r JOIN tests t ON t.person_id=r.person_id AND t.id=r.test_id WHERE r.person_id='ravi' AND t.name='LDL'",
        )
        .get(),
    ).toEqual({ value_number: 162 });
  });

  it("groups the April packet, preserves its extracts and keeps the printed ranges", () => {
    const { db } = store;
    expect(
      db
        .prepare(
          "SELECT count(*) n,count(DISTINCT packet_id) packets,count(title) titles,count(summary) summaries FROM documents",
        )
        .get(),
    ).toEqual({ n: 10, packets: 8, titles: 10, summaries: 10 });
    expect(
      db
        .prepare(
          "SELECT title FROM documents WHERE packet_id IN (SELECT packet_id FROM documents GROUP BY packet_id HAVING count(*)=3) ORDER BY title",
        )
        .all()
        .map((d) => d.title),
    ).toEqual([
      "Clinic letter, Dr Mehra",
      "Diabetes, kidney and B12 labs",
      "Prescription, Dr Mehra",
    ]);
    expect(
      db
        .prepare(
          "SELECT kind,saved_as FROM document_extracts WHERE kind!='result' AND status='saved' ORDER BY kind,saved_as",
        )
        .all(),
    ).toEqual([
      { kind: "condition", saved_as: "new" },
      { kind: "medicine_use", saved_as: "another_source" },
      { kind: "medicine_use", saved_as: "new" },
      { kind: "medicine_use", saved_as: "update" },
      { kind: "medicine_use", saved_as: "update" },
      { kind: "visit", saved_as: "new" },
    ]);
    const range = db.prepare(
      "SELECT DISTINCT r.ref_low,r.ref_high FROM results r JOIN tests t ON t.id=r.test_id WHERE t.name=? AND r.document_id IS NOT NULL",
    );
    expect(range.all("TSH")).toEqual([{ ref_low: 0.4, ref_high: 4 }]);
    expect(range.all("LDL")).toEqual([{ ref_low: null, ref_high: 100 }]);
    expect(range.all("Urine glucose")).toEqual([
      { ref_low: null, ref_high: null },
    ]);
    expect(
      db
        .prepare(
          "SELECT id FROM medicine_uses WHERE display_name='Calcium + vitamin D3'",
        )
        .get(),
    ).toBeDefined();
    expect(
      db
        .prepare(
          "SELECT quote FROM record_sources WHERE type='document_page' AND kind='result' AND quote IS NULL",
        )
        .all(),
    ).toEqual([]);
    expect(
      db
        .prepare(
          "SELECT id FROM results r JOIN record_sources s ON s.record_id=r.id WHERE s.quote='Seated BP 148/90, 76.2 kg'",
        )
        .all(),
    ).toHaveLength(2);
  });

  it("combines clinic and cuff readings without adding them to another person's chart", () => {
    const rows = store.db
      .prepare(
        "SELECT origin,measured_at,value,value2 FROM unified_measurements WHERE person_id=? AND metric=?",
      )
      .all("asha", "blood_pressure");
    expect(rows).toContainEqual({
      origin: "record",
      measured_at: "2026-12-11",
      value: 134,
      value2: 84,
    });
    expect(rows.some((r) => r.origin === "device")).toBe(true);
    expect(
      store.db
        .prepare(
          "SELECT canonical_key FROM tests WHERE person_id='asha' AND category='measurement' ORDER BY canonical_key",
        )
        .all(),
    ).toEqual([
      { canonical_key: "blood_pressure" },
      { canonical_key: "weight" },
    ]);
  });

  it("opens four threads with their main tests and keeps the unexplained symptom separate", async () => {
    const read = threadViews(store);
    const { threads } = await read.threads("asha");
    const mainName = (summary: (typeof threads)[number]) => {
      const test = summary.main?.test;
      return test && "name" in test ? test.name : "";
    };
    expect(threads.map(mainName).sort((a, b) => a.localeCompare(b))).toEqual([
      "HbA1c",
      "LDL",
      "TSH",
      "Vitamin B12",
    ]);
    for (const summary of threads) {
      const page = await read.thread("asha", summary.thread.id);
      expect(
        page?.records.some((r) => "name" in r && r.name === "Calf tightness"),
      ).toBe(false);
      if (mainName(summary) === "TSH") {
        expect(page?.next).toMatchObject({ kind: "visit", doctor: "Dr Iyer" });
        expect(page?.tests).toHaveLength(2);
      }
    }
  });

  it("shows only the amended September TSH and links it to the original", async () => {
    const old = await store.query
      .selectFrom("results")
      .select(["id", "test_id"])
      .where("person_id", "=", "asha")
      .where("test_name", "=", "TSH")
      .where("value_text", "=", "3.6")
      .executeTakeFirstOrThrow();
    assert(old.test_id);
    const test = await views().test("asha", old.test_id);
    const september = test?.values.filter(
      ({ row }) =>
        row.kind === "result" &&
        !("problem" in row) &&
        row.measured?.date === "2025-09-12",
    );
    expect(september).toHaveLength(1);
    const current = september?.[0]?.row;
    assert(current);
    expect(current).toMatchObject({ value: "6.3" });
    expect(
      (await views().detail("asha", "result", current.id))?.replaces?.id,
    ).toBe(old.id);
    expect(await views().test("ravi", old.test_id)).toBeUndefined();
  });

  it("keeps the first brief’s original chart and marks only that brief stale", async () => {
    const [latest, first] = await listBriefs(store.query, "asha");
    assert(latest && first);
    const old = await readBrief(store.query, "asha", first.id);
    const current = await readBrief(store.query, "asha", latest.id);
    expect(old?.changedSince).toBe(true);
    expect(old?.charts?.[0]?.points.at(-1)?.value).toBe(3.6);
    expect(current?.changedSince).toBe(false);
    expect(current?.charts?.[0]?.points).toContainEqual(
      expect.objectContaining({ value: 6.3 }),
    );
  });

  it("keeps the private note in chat and out of the brief, copy and every PDF page", async () => {
    expect(
      store.db
        .prepare(
          "SELECT id FROM transcript_entries WHERE person_id='asha' AND kind='message' AND text LIKE '%fight with my sister%'",
        )
        .get(),
    ).toBeDefined();
    expect(
      store.db
        .prepare(
          "SELECT quote FROM record_sources WHERE type='message' AND quote LIKE '%fight with my sister%'",
        )
        .get(),
    ).toBeDefined();
    const [latest] = await listBriefs(store.query, "asha");
    assert(latest);
    const brief = await readBrief(store.query, "asha", latest.id);
    const pdf = await briefPdf(store.query, "asha", latest.id);
    assert(brief && pdf);
    const task = getDocument({ data: pdf.bytes.slice(), verbosity: 0 });
    const pages = [];
    try {
      const document = await task.promise;
      for (let n = 1; n <= document.numPages; n++) {
        const { items } = await (await document.getPage(n)).getTextContent();
        pages.push(
          items.map((item) => ("str" in item ? item.str : "")).join(""),
        );
      }
    } finally {
      await task.destroy();
    }
    for (const text of [brief.markdown, briefText(brief), pages.join("\n")]) {
      expect(text).toContain("TSH");
      expect(text).not.toMatch(/Amma|sister|fight|slept badly|doctor.s copy/i);
    }
  });

  it("leaves the lipid scan and unreadable referral waiting without saving clinical results", async () => {
    const pending = waiting(await papers());
    expect(pending.map((p) => p.state).sort()).toEqual([
      "to_save",
      "unread_pages",
    ]);
    expect(pending).toContainEqual(
      expect.objectContaining({ state: "to_save", results: 2, toCheck: 1 }),
    );
    for (const { id } of pending) {
      expect(
        store.db
          .prepare(
            `SELECT 1 FROM results WHERE document_id=?
             UNION ALL SELECT 1 FROM record_sources WHERE document_id=?
             UNION ALL SELECT 1 FROM document_extracts WHERE document_id=? AND status='saved'`,
          )
          .all(id, id, id),
      ).toEqual([]);
    }
  });

  it("shows two of five doses taken at noon, two due follow-ups and an upcoming visit", async () => {
    const { doses } = await views().today("asha");
    expect(doses).toHaveLength(5);
    expect(doses.filter((d) => d.logged?.state === "taken")).toHaveLength(2);
    const overview = await views().overview("asha");
    expect(overview?.needsYou.visits?.[0]?.links).toHaveLength(3);
    expect(overview?.needsYou.visits).toMatchObject([
      {
        doctor: "Dr Iyer",
        status: "planned",
        date: { date: "2026-12-29T10:30" },
      },
    ]);
    expect(overview?.needsYou.followUps.map((f) => f.state).sort()).toEqual([
      "due",
      "overdue",
    ]);
  });

  it("fills the four headline Signals and leaves the watch gap missing while steps continue", async () => {
    const { metrics } = await deviceOverview(store, "asha", TODAY);
    for (const key of [
      "sleep",
      "resting_heart_rate",
      "steps",
      "active_energy",
    ]) {
      const day = metrics.find((m) => m.key === key)?.days?.at(-1);
      expect(day?.date, key).toBe("2026-12-25");
      expect(day?.value, key).toBeGreaterThan(0);
    }
    const { days } = await readHealthHistory(store, "asha", {
      now: TODAY,
      from: "2026-11-04",
      to: "2026-11-05",
    });
    expect(days).toHaveLength(2);
    for (const day of days) {
      expect(day.steps).toBeGreaterThan(0);
      expect(day).toMatchObject({
        restingHrBpm: null,
        hrvMs: null,
        activeEnergyKcal: null,
        sleepAsleepMin: null,
      });
    }
  });

  it("places the long Sunday walk before Monday’s calf tightness", () => {
    const { db } = store;
    expect(
      db
        .prepare(
          "SELECT external_id FROM device_workouts ORDER BY duration_s DESC LIMIT 1",
        )
        .get(),
    ).toEqual({ external_id: "walk-2026-12-20" });
    expect(
      db
        .prepare(
          "SELECT onset,onset_words FROM symptoms WHERE name='Calf tightness'",
        )
        .get(),
    ).toEqual({ onset: "2026-12-21", onset_words: "21 Dec 2026" });
  });

  it("moves the walk with the chat even when yesterday was Sunday", () => {
    // By the time she writes on Friday 12 March, the walk and onset have happened.
    expect(hillWalk(new Date("2027-03-15T10:00"))).toEqual({
      sunday: "2027-03-07",
      onset: "2027-03-08",
    });
  });

  it.each(["asha", "ravi"])(
    "gives a new conversation %s’s replies and saves without missing activity",
    async (person) => {
      const chats = transcripts(store);
      const chat = await chats.chat(person);
      assert(chat);
      const { entries, turns } = await chats.page(chat);
      expect(turns.length).toBeGreaterThan(0);
      expect(
        entries.some((e) => e.kind === "activity" && e.activity === "tool"),
      ).toBe(true);
      expect(
        store.db
          .prepare(
            "SELECT t.id FROM turns t JOIN tool_calls c ON t.id=c.turn_id WHERE t.person_id=? AND coalesce(json_array_length(t.activity_summary),0)=0",
          )
          .all(person),
      ).toEqual([]);
      expect(
        store.db
          .prepare(
            "SELECT id FROM turns WHERE person_id=? AND agent_turn_id IS NOT NULL",
          )
          .all(person),
      ).toEqual([]);

      const recent = await chats.lastMessages(chat, 10);
      const reply = entries.findLast((entry) => entry.kind === "reply");
      const receipt = entries.findLast((entry) => entry.kind === "receipt");
      assert(reply && receipt);
      if (person === "ravi")
        expect(receipt.receipt?.items[0]).toMatchObject({
          label: "LDL 162 mg/dL · High",
          value: "162 mg/dL",
          flag: "High",
          category: "Lab result",
        });
      expect(recent).toContainEqual({ from: "ai", text: reply.text });
      expect(recent).toContainEqual({ from: "rufi", text: receipt.text });

      if (person === "asha") {
        // The question card and first brief precede the ten-message opening.
        const history = await chats.lastMessages(chat, entries.length);
        const question = entries.find((entry) => entry.kind === "question");
        assert(question);
        expect(
          history.some(
            (message) =>
              message.from === "ai" && message.text.includes(question.id),
          ),
        ).toBe(true);
        const briefs = entries.filter((entry) => entry.kind === "brief");
        expect(briefs).toHaveLength(2);
        for (const brief of briefs)
          expect(history).toContainEqual({ from: "rufi", text: brief.text });
      }
    },
  );

  it("uses human dates in messages and follow-ups", () => {
    const { db } = store;
    expect(
      db
        .prepare("SELECT due_words FROM follow_ups WHERE due_date='2027-02'")
        .get(),
    ).toEqual({ due_words: "February 2027" });
    expect(
      db
        .prepare(
          "SELECT id FROM transcript_entries WHERE kind='message' AND text GLOB '*[0-9][0-9][0-9][0-9]-[0-9][0-9]*'",
        )
        .all(),
    ).toEqual([]);
  });
});
