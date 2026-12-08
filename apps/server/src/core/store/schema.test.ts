import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

const schema = readFileSync(new URL("schema.sql", import.meta.url), "utf8");
const now = "2026-09-30T10:00:00Z";

let db: DatabaseSync;

function insert(
  table: string,
  row: Record<string, string | number | Uint8Array | null>,
): void {
  const columns = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  ).run(...Object.values(row));
}

const page = (
  person: string,
  document: string,
  position: number,
  file: string,
) => ({
  person_id: person,
  document_id: document,
  position,
  file_id: file,
  page_in_file: 1,
  file_name: "lipid-panel.pdf",
});

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(schema);
  insert("people", { id: "amma", display_name: "Amma" });
  insert("people", { id: "nanna", display_name: "Nanna" });
  insert("files", {
    id: "sha-a",
    size: 1200,
    media_type: "application/pdf",
    created_at: now,
  });
  insert("files", {
    id: "sha-n",
    size: 900,
    media_type: "image/jpeg",
    created_at: now,
  });
  for (const [person, file] of [
    ["amma", "sha-a"],
    ["nanna", "sha-n"],
  ] as const) {
    insert("documents", {
      id: `doc-${person}`,
      person_id: person,
      added_at: now,
      added_from: "documents_page",
    });
    insert("document_pages", page(person, `doc-${person}`, 1, file));
  }
  insert("reports", {
    id: "rep-amma",
    person_id: "amma",
    document_id: "doc-amma",
  });
  insert("reports", {
    id: "rep-nanna",
    person_id: "nanna",
    document_id: "doc-nanna",
  });
  insert("tests", { id: "tst-amma", person_id: "amma", name: "Creatinine" });
  insert("tests", { id: "tst-nanna", person_id: "nanna", name: "Ferritin" });
  insert("chats", { id: "c-amma", person_id: "amma", created_at: now });
  insert("chats", { id: "c-nanna", person_id: "nanna", created_at: now });
});

describe("schema person scope and constraints", () => {
  const turn = {
    agent_turn_id: "t",
    thread_id: "thread-1",
    model: "gpt-6.1-sol",
    status: "running",
    started_at: now,
  };
  const entry = {
    seq: 1,
    kind: "message",
    text: "Hello",
    revision: 1,
    created_at: now,
    updated_at: now,
  };

  it("never gives a person a second chat", () => {
    expect(() => {
      insert("chats", { id: "c-2", person_id: "amma", created_at: now });
    }).toThrow("UNIQUE constraint failed: chats.person_id");
  });

  it("rejects turns, entries, drafts, queue rows, and turn references crossing people", () => {
    insert("turns", {
      ...turn,
      id: "t-nanna",
      person_id: "nanna",
      chat_id: "c-nanna",
    });
    const cross = [
      () => {
        insert("turns", {
          ...turn,
          id: "t-x",
          agent_turn_id: "t-x",
          person_id: "amma",
          chat_id: "c-nanna",
        });
      },
      () => {
        insert("transcript_entries", {
          ...entry,
          id: "e-x",
          person_id: "amma",
          chat_id: "c-nanna",
        });
      },
      () => {
        insert("transcript_entries", {
          ...entry,
          id: "e-y",
          person_id: "amma",
          chat_id: "c-amma",
          turn_id: "t-nanna",
        });
      },
      () => {
        insert("drafts", {
          person_id: "amma",
          chat_id: "c-nanna",
          text: "x",
          updated_at: now,
        });
      },
      () => {
        insert("chat_queue", {
          id: "q-1",
          person_id: "nanna",
          chat_id: "c-amma",
          origin: "person",
          text: "a",
          position: 1,
          created_at: now,
          updated_at: now,
        });
      },
    ];
    for (const run of cross) {
      expect(run).toThrow("FOREIGN KEY constraint failed");
    }
  });

  it("rejects reports, results, amendments, and tests crossing people or targeting nobody", () => {
    insert("results", {
      id: "res-nanna",
      person_id: "nanna",
      report_id: "rep-nanna",
      category: "lab",
      test_name: "Ferritin",
      test_id: "tst-nanna",
      value_text: "22",
      entered_at: now,
    });
    const baseResult = {
      person_id: "amma",
      category: "lab",
      test_name: "HbA1c",
      test_id: "tst-amma",
      value_text: "6.8",
      entered_at: now,
    };
    const cross = [
      () => {
        insert("reports", {
          id: "rep-x",
          person_id: "amma",
          document_id: "doc-nanna",
        });
      },
      () => {
        insert("results", { ...baseResult, id: "r-1", report_id: "rep-nanna" });
      },
      () => {
        insert("results", { ...baseResult, id: "r-2", person_id: "nobody" });
      },
      () => {
        insert("results", {
          ...baseResult,
          id: "r-3",
          replaces_id: "res-nanna",
        });
      },
      () => {
        insert("results", { ...baseResult, id: "r-4", test_id: "tst-nanna" });
      },
    ];
    for (const run of cross) {
      expect(run).toThrow("FOREIGN KEY constraint failed");
    }
  });

  it("lets two people hold the same file, not one person twice; rejects page in another person's document", () => {
    const attach = (person: string, id: string) => {
      insert("documents", {
        id,
        person_id: person,
        added_at: now,
        added_from: "documents_page",
      });
      insert("document_pages", page(person, id, 1, "sha-a"));
    };
    attach("nanna", "doc-shared");
    expect(() => {
      attach("amma", "doc-again");
    }).toThrow(
      "UNIQUE constraint failed: document_pages.person_id, document_pages.file_id, document_pages.page_in_file",
    );
    expect(() => {
      insert("document_pages", {
        ...page("nanna", "doc-amma", 2, "sha-n"),
        page_in_file: 2,
      });
    }).toThrow("FOREIGN KEY constraint failed");
  });

  it("rejects a dose log for one person on another person's medicine", () => {
    insert("medicine_uses", {
      id: "mu-amma",
      person_id: "amma",
      name: "Amoxicillin",
    });
    const log = (id: string, person: string) => ({
      id,
      person_id: person,
      medicine_use_id: "mu-amma",
      dose_at: "2026-11-02T21:00",
      state: "taken",
      logged_at: now,
      received_at: now,
      logged_by: "mac",
    });
    insert("dose_log", log("d-amma", "amma"));
    expect(() => {
      insert("dose_log", log("d-nanna", "nanna"));
    }).toThrow("FOREIGN KEY constraint failed");
  });

  it("keeps device batches, values, and sources scoped to their person and paired app", () => {
    insert("paired_apps", {
      id: "app-a",
      person_id: "amma",
      kind: "iphone",
      name: "Amma's iPhone",
      key_sha256: "hash-a",
      paired_at: now,
    });
    insert("device_sources", {
      id: "src-a",
      person_id: "amma",
      system: "apple_health",
      name: "Amma's iPhone",
      created_at: now,
      paired_app_id: "app-a",
    });
    expect(() => {
      insert("device_sources", {
        id: "src-bad",
        person_id: "nanna",
        system: "apple_health",
        name: "Bad",
        created_at: now,
        paired_app_id: "app-a",
      });
    }).toThrow("FOREIGN KEY constraint failed");

    const batch = (id: string, person: string) => ({
      id,
      person_id: person,
      source_id: "src-a",
      seq: id === "b-a" ? 1 : 2,
      sender_batch_id: id,
      received_at: now,
      body: new Uint8Array(),
      body_sha256: "",
      body_bytes: 0,
      status: "waiting",
    });
    const value = (person: string, batchId: string | null) => ({
      person_id: person,
      system: "apple_health",
      external_id: `v-${person}`,
      source_id: "src-a",
      type: "resting_heart_rate",
      value: 54,
      start_at: now,
      end_at: now,
      batch_id: batchId,
    });
    insert("device_batches", batch("b-a", "amma"));
    insert("device_values", value("amma", "b-a"));
    expect(() => {
      insert("device_batches", batch("b-n", "nanna"));
    }).toThrow("FOREIGN KEY constraint failed");
    expect(() => {
      insert("device_values", value("nanna", null));
    }).toThrow("FOREIGN KEY constraint failed");
    insert("device_sources", {
      id: "src-n",
      person_id: "nanna",
      system: "apple_health",
      name: "Nanna's iPhone",
      created_at: now,
    });
    expect(() => {
      insert("device_values", { ...value("nanna", "b-a"), source_id: "src-n" });
    }).toThrow("FOREIGN KEY constraint failed");
  });

  it("requires results.category to be lab or measurement", () => {
    const crp = {
      id: "res-crp",
      person_id: "amma",
      report_id: "rep-amma",
      category: "lab",
      test_name: "CRP",
      test_id: "tst-amma",
      value_text: "<5",
      entered_at: now,
    };
    const { category: _, ...none } = crp;
    expect(() => {
      insert("results", none);
    }).toThrow("NOT NULL constraint failed: results.category");
    expect(() => {
      insert("results", { ...crp, category: "vital" });
    }).toThrow("CHECK constraint failed");
    insert("results", { ...crp, id: "res-bp", category: "measurement" });
  });
});
