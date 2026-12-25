// sort_documents: atomic split + drafts transaction, person-scope and
// validation atomic refusal, and re-sort preserving cited pages & user-fixed
// drafts.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { sorting, type SortInput, type SortScope } from "./sorting.ts";

const T0 = "2026-10-18T09:00:00.000Z";
const COPIES = [
  "# Sunrise Labs\n\n| Haemoglobin | 13.2 | g/dL |",
  "| Ferritin | 1,25 | ng/mL |",
  "# Lakeside Diagnostics\n\n| Glucose | 104 | mg/dL |",
  "| HDL cholesterol | 41 | mg/dL |",
  "Dr. Rao\n\nRx: Metformin 500 mg, twice a day",
];

let store: Store;
let sorts: ReturnType<typeof sorting>;
let calls = 0;

beforeEach(async () => {
  const home = await mkdtemp(join(tmpdir(), "rufi-sorting-"));
  store = openWritable(databasePath(home));
  store.db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional'), ('ravi', 'Ravi Fictional');
    INSERT INTO chats (id, person_id, created_at) VALUES ('c-asha', 'asha', '${T0}'), ('c-ravi', 'ravi', '${T0}');
    INSERT INTO files (id, size, media_type, created_at) VALUES ('f-pile', 1, 'application/pdf', '${T0}');
    INSERT INTO documents (id, packet_id, person_id, added_at, added_from, version, sent_at) VALUES ('pile', 'pile', 'asha', '${T0}', 'documents_page', 1, '${T0}');
  `);
  for (const [index, copy] of COPIES.entries()) {
    const page = index + 1;
    store.db
      .prepare(
        `INSERT INTO document_pages (person_id, document_id, position, file_id, page_in_file, file_name, state)
         VALUES ('asha', 'pile', ?, 'f-pile', ?, 'pile.pdf', 'read')`,
      )
      .run(page, page);
    store.db
      .prepare(
        "UPDATE document_pages SET copy_version=1,copy_markdown=?,copied_at=? WHERE document_id='pile' AND position=?",
      )
      .run(copy, T0, page);
  }
  sorts = sorting(store, () => T0);
  return () => {
    store.close();
  };
});

const rows = (sql: string, ...args: (string | number)[]) =>
  store.db
    .prepare(sql)
    .all(...args)
    .map((row) => ({ ...row }));

const personal = (callId = `call-${String(++calls)}`): SortScope => ({
  personId: "asha",
  chatId: "c-asha",
  agentTurnId: `turn-${callId}`,
  callId,
});

const draft = (
  page: number,
  test_name: string,
  value_text: string,
  more: Partial<SortInput["drafts"][number]> = {},
) => ({
  page,
  test_name,
  value_text,
  reading: 1,
  quote: `${test_name} | ${value_text}`,
  ...more,
});

const THREE: SortInput = {
  document: "pile",
  documents: [
    {
      id: "pile",
      pages: [1, 2],
      kind: "lab_report",
      date: "2026-03-12",
      lab: "Sunrise Labs",
    },
    {
      pages: [3, 4],
      kind: "lab_report",
      date: "2026-08-20",
      lab: "Lakeside Diagnostics",
    },
    { pages: [5], kind: "prescription" },
  ],
  drafts: [
    draft(1, "Haemoglobin", "13.2", { value_number: 13.2, unit: "g/dL" }),
    draft(2, "Ferritin", "1,25", { value_number: 1.25 }),
    draft(3, "Glucose", "104"),
    draft(4, "HDL cholesterol", "41"),
  ],
};

const documents = () =>
  rows(
    "SELECT id, kind, date, issuer, packet_id, version FROM documents WHERE person_id = 'asha' ORDER BY rowid",
  );
const pagesOfEach = () =>
  rows(
    "SELECT document_id, position FROM document_pages WHERE person_id = 'asha' ORDER BY position",
  );
const drafts = () =>
  rows(
    "SELECT document_id, page, version, json_extract(fields, '$.value_text') AS value, copy_version FROM document_extracts ORDER BY page, seq",
  );

describe("sort_documents", () => {
  it("clears the description when a re-sort moves the last page out of a split document", async () => {
    await sorts.sort(personal(), {
      document: "pile",
      documents: [
        { id: "pile", pages: [1, 2, 3, 4] },
        {
          pages: [5],
          title: "Private title",
          summary: "Private summary",
          kind: "prescription",
        },
      ],
      drafts: [],
    });
    const child = String(documents()[1]?.id);
    expect(rows("SELECT title FROM documents WHERE id=?", child)).toEqual([
      { title: "Private title" },
    ]);
    await sorts.sort(personal(), {
      document: "pile",
      documents: [{ id: "pile", pages: [1, 2, 3, 4, 5] }],
      drafts: [],
    });
    expect(
      rows(
        "SELECT title,summary,kind,deleted_at FROM documents WHERE id=?",
        child,
      ),
    ).toEqual([{ title: null, summary: null, kind: null, deleted_at: T0 }]);
  });

  it("splits an add into documents and writes drafts atomically", async () => {
    await sorts.sort(personal("call-split"), THREE);
    const [, lakeside, rx] = documents();
    expect(documents()).toHaveLength(3);
    expect(pagesOfEach()).toEqual([
      { document_id: "pile", position: 1 },
      { document_id: "pile", position: 2 },
      { document_id: lakeside?.["id"], position: 3 },
      { document_id: lakeside?.["id"], position: 4 },
      { document_id: rx?.["id"], position: 5 },
    ]);
    expect(drafts()).toHaveLength(4);
    expect(rows("SELECT DISTINCT sorted_at FROM document_pages")).toEqual([
      { sorted_at: T0 },
    ]);
  });

  it("refuses another person's add or reading and invalid inputs atomically, writing nothing", async () => {
    store.db.exec(`
      INSERT INTO documents (id, packet_id, person_id, added_at, added_from, version, sent_at) VALUES ('pile-ravi', 'pile-ravi', 'ravi', '${T0}', 'documents_page', 1, '${T0}');
      INSERT INTO document_pages (person_id, document_id, position, file_id, page_in_file, file_name, state)
        VALUES ('ravi', 'pile-ravi', 1, 'f-pile', 1, 'pile.pdf', 'read');
      UPDATE document_pages SET copy_version=2,copy_markdown='| Haemoglobin | 13.2 |',copied_at='${T0}' WHERE document_id='pile-ravi';
    `);
    const before = { documents: documents(), pages: pagesOfEach() };

    await expect(
      sorts.sort({ ...personal(), personId: "ravi", chatId: "c-ravi" }, THREE),
    ).rejects.toThrow("no such document");
    await expect(
      sorts.sort(personal(), {
        ...THREE,
        drafts: [draft(1, "Haemoglobin", "13.2", { reading: 2 })],
      }),
    ).rejects.toMatchObject({
      issues: [expect.objectContaining({ path: "drafts.0.reading" })],
    });
    await expect(
      sorts.sort(personal(), {
        document: "pile",
        documents: [
          { pages: [1, 2, 9], kind: "lab_report" },
          { pages: [2, 3], kind: "lab_report" },
        ],
        drafts: [],
      }),
    ).rejects.toThrow("Nothing was sorted");

    expect({ documents: documents(), pages: pagesOfEach() }).toEqual(before);
    expect(drafts()).toEqual([]);
  });

  it("re-sort preserves pages cited by saved results and moves user-fixed drafts with their page", async () => {
    await sorts.sort(personal(), THREE);
    const [, lakeside] = documents();
    const id = String(lakeside?.["id"]);
    store.db.exec(`
      UPDATE document_extracts SET version = 2, fields = json_set(fields, '$.value_text', '42')
        WHERE json_extract(original, '$.test_name') = 'HDL cholesterol';
      INSERT INTO record_sources (person_id, kind, record_id, type, document_id, page)
        VALUES ('asha', 'result', 'res-g', 'document_page', '${id}', 3);
    `);

    await expect(
      sorts.sort(personal(), {
        document: "pile",
        documents: [
          { id: "pile", pages: [1, 2, 3] },
          { id, pages: [4] },
        ],
        drafts: [],
      }),
    ).rejects.toMatchObject({
      issues: [
        expect.objectContaining({
          fix: expect.stringContaining(
            "Page 3 is a source of results saved",
          ) as unknown,
        }),
      ],
    });

    await sorts.sort(personal(), {
      document: "pile",
      documents: [
        { id, pages: [3] },
        { pages: [4], kind: "lab_report", lab: "Lakeside Diagnostics" },
      ],
      drafts: [draft(3, "Glucose", "104")],
    });
    const after = documents();
    const own = String(after[3]?.["id"]);
    expect(
      rows(
        "SELECT document_id, page, version, json_extract(fields, '$.value_text') AS value FROM document_extracts WHERE page >= 3 ORDER BY page, seq",
      ).map(Object.values),
    ).toEqual([
      [id, 3, 1, "104"],
      [own, 4, 3, "42"],
    ]);
  });
});
