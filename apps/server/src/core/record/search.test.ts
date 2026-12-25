import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAMILY } from "../../../tests/fixtures/golden.ts";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { searchRecord } from "./search.ts";

const MORE = join(
  import.meta.dirname,
  "../../../tests/fixtures/record-pages.sql",
);

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-search-"));
  store = openWritable(databasePath(home));
  store.db.exec(await readFile(FAMILY, "utf8"));
  store.db.exec(await readFile(MORE, "utf8"));
});

afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

describe("person-scoped record search", () => {
  it("finds the medicine by its display name and its full label", async () => {
    store.db.exec(
      "UPDATE medicine_uses SET name='Shelcal 500',display_name='Calcium' WHERE id='med-a1'",
    );
    for (const query of ["Calcium", "Shelcal"]) {
      const found = await searchRecord(store.query, "asha", query);
      expect(found.items).toContainEqual(
        expect.objectContaining({ id: "med-a1", title: "Calcium" }),
      );
    }
  });

  it("returns an empty list for empty or whitespace queries", async () => {
    expect(await searchRecord(store.query, "asha", undefined)).toEqual({
      items: [],
    });
    expect(await searchRecord(store.query, "asha", "")).toEqual({ items: [] });
    expect(await searchRecord(store.query, "asha", "   \t\n  ")).toEqual({
      items: [],
    });
  });

  it("strictly isolates results to the requested person", async () => {
    // Ravi's medicine, lab, and document are invisible to Asha.
    for (const raviTerm of ["Atorvastatin", "cholesterol", "Ravi lipid"]) {
      const asAsha = await searchRecord(store.query, "asha", raviTerm);
      expect(asAsha.items).toEqual([]);

      const asRavi = await searchRecord(store.query, "ravi", raviTerm);
      expect(asRavi.items.length).toBeGreaterThan(0);
      for (const item of asRavi.items) {
        expect(item.path.startsWith("/people/ravi/")).toBe(true);
      }
    }

    // Asha's medicines, labs, and documents are invisible to Ravi.
    for (const ashaTerm of ["Metformin", "HbA1c", "Sunrise Labs", "thyroid"]) {
      const asRavi = await searchRecord(store.query, "ravi", ashaTerm);
      expect(asRavi.items).toEqual([]);

      const asAsha = await searchRecord(store.query, "asha", ashaTerm);
      expect(asAsha.items.length).toBeGreaterThan(0);
      for (const item of asAsha.items) {
        expect(item.path.startsWith("/people/asha/")).toBe(true);
      }
    }
  });

  it("matches case-insensitively across medicines, tests, vitals, visits, conditions, follow-ups, and documents with valid paths", async () => {
    const med = await searchRecord(store.query, "asha", "metfor");
    expect(med.items).toContainEqual(
      expect.objectContaining({
        id: "med-a1",
        kind: "medicine_use",
        title: "Metformin 500 mg",
        path: "/people/asha/record/medicine_use?open=med-a1",
      }),
    );

    const test = await searchRecord(store.query, "asha", "tsh");
    expect(test.items).toContainEqual(
      expect.objectContaining({
        id: "tst-tsh",
        kind: "test",
        title: "TSH",
        path: "/people/asha/tests/tst-tsh",
      }),
    );

    const vital = await searchRecord(store.query, "asha", "blood pressure");
    expect(vital.items).toContainEqual(
      expect.objectContaining({
        id: "res-a9",
        kind: "measurement",
        title: "Blood pressure",
        path: "/people/asha/record/measurement?open=res-a9",
      }),
    );

    const doc = await searchRecord(store.query, "asha", "sunrise");
    expect(doc.items).toContainEqual(
      expect.objectContaining({
        id: "doc-asha-aug",
        kind: "document",
        title: "Sunrise Labs August.pdf",
        path: "/people/asha/documents/doc-asha-aug",
      }),
    );

    const cond = await searchRecord(store.query, "asha", "diabetes");
    expect(cond.items).toContainEqual(
      expect.objectContaining({
        id: "cond-a1",
        kind: "condition",
        title: "Type 2 diabetes",
        path: "/people/asha/record/condition?open=cond-a1",
      }),
    );
    expect(cond.items).toContainEqual(
      expect.objectContaining({
        id: "vis-a1",
        kind: "visit",
        title: "Diabetes review",
        path: "/people/asha/visits/vis-a1",
      }),
    );
    const fu = await searchRecord(store.query, "asha", "dental");
    expect(fu.items).toContainEqual(
      expect.objectContaining({
        id: "fu-a3",
        kind: "follow_up",
        title: "Dental cleaning",
        path: "/people/asha/follow-ups?open=fu-a3",
      }),
    );
    for (const item of [...cond.items, ...fu.items]) {
      expect(item.path.startsWith("/people/asha/")).toBe(true);
    }
  });

  it("excludes removed records, replaced results, and deleted or unsent documents", async () => {
    store.db.exec(`
      UPDATE medicine_uses SET removed = 1 WHERE id = 'med-a2';
      UPDATE documents SET deleted_at = '2026-10-05T00:00:00Z' WHERE id = 'doc-asha-sep';
      INSERT INTO documents (id, packet_id, person_id, added_at, added_from, sent_at)
      VALUES ('doc-unsent', 'doc-unsent', 'asha', '2026-10-06T00:00:00Z', 'chat', NULL);
      INSERT INTO document_pages (person_id, document_id, position, file_id, page_in_file, file_name)
      VALUES ('asha', 'doc-unsent', 1, NULL, 1, 'Unsent Secret Scan.pdf');
    `);

    expect((await searchRecord(store.query, "asha", "Creatine")).items).toEqual(
      [],
    );
    expect(
      (await searchRecord(store.query, "asha", "thyroid recheck")).items,
    ).toEqual([]);
    expect(
      (await searchRecord(store.query, "asha", "Unsent Secret")).items,
    ).toEqual([]);
    // res-a4 (TSH 2.1) was replaced by res-a5 (TSH 4.6) and must not appear.
    const replaced = await searchRecord(store.query, "asha", "2.1");
    expect(replaced.items.some((i) => i.id === "res-a4")).toBe(false);
  });

  it("treats SQL LIKE wildcards literally rather than matching everything", async () => {
    const percent = await searchRecord(store.query, "asha", "%");
    expect(percent.items).toEqual([]);
    const underscore = await searchRecord(store.query, "asha", "___");
    expect(underscore.items).toEqual([]);
  });

  it("excludes matched test IDs before SQL LIMIT so dense lab history never hides another test's result", async () => {
    store.db.exec(`
      INSERT INTO tests (id, person_id, category, name, section, unit, removed) VALUES
        ('tst-winter', 'asha', 'lab', 'Fictional Winter Panel', 'Seasonal', 'U/L', 0),
        ('tst-autumn', 'asha', 'lab', 'Fictional Autumn Marker', 'Seasonal', 'mg/L', 0);
    `);
    const insertResult = store.db.prepare(`
      INSERT INTO results (
        id, person_id, test_name, test_id, value_text, unit, context_text, measured_at, entered_at, removed
      ) VALUES (?, 'asha', ?, ?, ?, ?, ?, ?, ?, 0)
    `);
    for (let i = 1; i <= 25; i++) {
      const day = String(i).padStart(2, "0");
      insertResult.run(
        `res-winter-${String(i)}`,
        "Fictional Winter Panel",
        "tst-winter",
        String(40 + i),
        "U/L",
        "Winter routine check",
        `2026-09-${day}`,
        `2026-09-${day}T09:00:00Z`,
      );
    }
    insertResult.run(
      "res-autumn-winter-note",
      "Fictional Autumn Marker",
      "tst-autumn",
      "12.4",
      "mg/L",
      "Measured during Winter follow-up",
      "2025-01-15",
      "2025-01-15T09:00:00Z",
    );

    const found = await searchRecord(store.query, "asha", "Winter");
    expect(found.items).toContainEqual(
      expect.objectContaining({
        id: "tst-winter",
        kind: "test",
        title: "Fictional Winter Panel",
        path: "/people/asha/tests/tst-winter",
      }),
    );
    expect(found.items).toContainEqual(
      expect.objectContaining({
        id: "res-autumn-winter-note",
        kind: "lab_result",
        title: "Fictional Autumn Marker",
        path: "/people/asha/tests/tst-autumn?open=res-autumn-winter-note",
      }),
    );
  });

  it("matches saved visit brief titles and isolates them per person", async () => {
    store.db.exec(`
      INSERT INTO transcript_entries (id, person_id, chat_id, seq, turn_id, kind, text, revision, created_at, updated_at)
      VALUES
        ('brf-asha-1', 'asha', 'c-asha', 10, NULL, 'brief', 'Visit brief', 10, '2026-10-10T09:00:00Z', '2026-10-10T09:00:00Z'),
        ('brf-ravi-1', 'ravi', 'c-ravi', 10, NULL, 'brief', 'Visit brief', 10, '2026-10-11T09:00:00Z', '2026-10-11T09:00:00Z');
      INSERT INTO briefs (id, person_id, chat_id, turn_id, call_id, record_version, markdown, cited, created_at)
      VALUES
        ('brf-asha-1', 'asha', 'c-asha', NULL, 'call-brf-a1', 3, '# Cardiology Visit Brief\n\nSummary for Asha.', '[]', '2026-10-10T09:00:00Z'),
        ('brf-ravi-1', 'ravi', 'c-ravi', NULL, 'call-brf-r1', 2, '# Lipid Follow-Up Brief\n\nSummary for Ravi.', '[]', '2026-10-11T09:00:00Z');
    `);

    const ashaHit = await searchRecord(store.query, "asha", "Cardiology");
    expect(ashaHit.items).toContainEqual(
      expect.objectContaining({
        id: "brf-asha-1",
        kind: "brief",
        title: "Cardiology Visit Brief",
        path: "/people/asha/briefs/brf-asha-1",
      }),
    );

    const crossPerson = await searchRecord(
      store.query,
      "asha",
      "Lipid Follow-Up",
    );
    expect(crossPerson.items).toEqual([]);
  });
});
