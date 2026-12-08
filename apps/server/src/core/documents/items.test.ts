// Document draft items: person scope and optimistic locking / saved-item guard.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { draftItems, StaleFix, type DraftItems } from "./items.ts";

const NOW = "2026-10-10T09:00:00.000Z";
const HBA1C = {
  test_name: "HbA1c",
  value_text: "5.3",
  value_number: 5.3,
  unit: "%",
  reference_range: "<5.7",
};

let store: Store;
let items: DraftItems;

beforeEach(async () => {
  const home = await mkdtemp(join(tmpdir(), "rufi-items-"));
  store = openWritable(databasePath(home));
  store.db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional'), ('ravi', 'Ravi Fictional');
    INSERT INTO files (id, size, media_type, created_at) VALUES ('f1', 10, 'application/pdf', '${NOW}');
    INSERT INTO documents (id, person_id, added_at, added_from, version, sent_at) VALUES ('d1', 'asha', '${NOW}', 'documents_page', 1, '${NOW}');
    INSERT INTO jobs (id, person_id, kind, document_id, state, targets, created_at)
      VALUES ('j1', 'asha', 'document_read', 'd1', 'done', '[1]', '${NOW}');
    INSERT INTO document_pages (person_id, document_id, position, file_id, page_in_file, file_name, state)
      VALUES ('asha', 'd1', 1, 'f1', 1, 'northfield.pdf', 'read');
  `);
  const insert = store.db.prepare(
    `INSERT INTO draft_items (id, person_id, document_id, page, seq, job_id, kind, status, fields, original, unsure, created_at)
     VALUES (?, 'asha', 'd1', 1, ?, 'j1', 'lab_result', ?, ?, ?, '[]', '${NOW}')`,
  );
  insert.run("i1", 1, "pending", JSON.stringify(HBA1C), JSON.stringify(HBA1C));
  insert.run(
    "i2",
    2,
    "pending",
    JSON.stringify({ test_name: "TSH", value_text: "2.41" }),
    JSON.stringify({ test_name: "TSH", value_text: "2.41" }),
  );
  store.db.exec(`
    INSERT INTO chats (id, person_id, created_at) VALUES ('c1', 'asha', '${NOW}');
    INSERT INTO operations (id, seq, person_id, chat_id, call_id, request, created_at)
      VALUES ('op1', 1, 'asha', 'c1', 'call-1', '{}', '${NOW}');
    UPDATE draft_items SET status = 'saved', saved_as = 'new', record_kind = 'result', record_id = 'r1', operation_id = 'op1'
      WHERE id = 'i2';
  `);
  items = draftItems(store, () => undefined);
  return () => {
    store.close();
  };
});

describe("draft items", () => {
  it("enforces person scope on view and fix", async () => {
    expect(await items.view("ravi", "d1")).toBeUndefined();
    expect(
      await items.fix("ravi", "d1", "i1", {
        version: 1,
        fields: { value_text: "5.8" },
      }),
    ).toBeUndefined();
  });

  it("enforces optimistic concurrency, blocks fixing saved items, and preserves reader original", async () => {
    const fixed = await items.fix("asha", "d1", "i1", {
      version: 1,
      fields: { value_text: "5.6" },
    });
    expect(fixed?.version).toBe(2);
    expect(fixed?.fields).not.toHaveProperty("value_number");
    expect((await items.view("asha", "d1"))?.items[0]?.original).toEqual(HBA1C);

    await expect(
      items.fix("asha", "d1", "i1", {
        version: 1,
        fields: { value_text: "5.8" },
      }),
    ).rejects.toBeInstanceOf(StaleFix);
    expect((await items.view("asha", "d1"))?.items[0]?.fields.value_text).toBe(
      "5.6",
    );

    await expect(
      items.fix("asha", "d1", "i2", {
        version: 1,
        fields: { value_text: "3" },
      }),
    ).rejects.toThrow("already saved");
  });
});
