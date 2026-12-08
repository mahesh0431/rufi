// Saving and dismissing document draft items: atomic draft→record save with
// user fix, staleness/dismissed/changed-document refusal, replay idempotency,
// correction + undo chain, and dismiss_items guard.
import { cp, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Chip } from "@rufi/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  transcripts as openTranscripts,
  type ChatRow,
  type Transcripts,
} from "../chat/transcript.ts";
import type { Entry } from "../documents/notebook.ts";
import { sorting } from "../documents/sorting.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../store/database.ts";
import { rufiCaller } from "../tools/tools.ts";
import { turnScope } from "../../../tests/scope.ts";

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
const SUNDAY_10AM = "2026-10-11T04:30:00.000Z";

let store: Store;
let reader: Store;
let transcripts: Transcripts;
let chat: ChatRow;
let said = 0;
let calls = 0;
let template: string;

beforeAll(async () => {
  template = await mkdtemp(join(tmpdir(), "rufi-items-template-"));
  const made = openWritable(databasePath(template));
  made.db.exec(family);
  made.close();
});

beforeEach(async () => {
  const folder = await mkdtemp(join(tmpdir(), "rufi-items-"));
  await cp(template, folder, { recursive: true });
  const path = databasePath(folder);
  store = openWritable(path);
  reader = openReadOnly(path) as Store;
  transcripts = openTranscripts(store, () => SUNDAY_10AM);
  chat = (await transcripts.chat("asha")) as ChatRow;
  await transcripts.startTurn(chat, "t-1", {
    id: "thread-1",
    model: "gpt-6.1-sol",
  });
  return () => {
    reader.close();
    store.close();
  };
});

const COLLECTED = { label: "Collected", date: "12/08/2026", iso: "2026-08-12" };

const PAGES: Record<number, Entry> = {
  1: {
    outcome: "read",
    facts: {
      kind: "lab_report",
      dates: [COLLECTED],
      issuer: "Sunrise Labs",
      name: "Asha Fictional",
      report_number: "SL-1042",
    },
    items: [
      {
        test_name: "HbA1c",
        value_text: "7.1",
        value_number: 7.1,
        unit: "%",
        reference_range: "4.0 - 5.6",
        flag_text: "H",
      },
      {
        test_name: "TSH",
        value_text: "2.1",
        value_number: 2.1,
        unit: "mIU/L",
        reference_range: "0.4 - 4.0",
      },
    ],
  },
  2: {
    outcome: "read",
    items: [
      {
        test_name: "LDL cholesterol",
        value_text: "142",
        value_number: 142,
        unit: "mg/dL",
        flag_text: "High",
      },
      {
        test_name: "Vitamin D",
        value_text: "18",
        unit: "ng/mL",
        date: { label: "Collected", date: "03/04/2026" },
        column: "earlier",
      },
    ],
  },
};

function copyOf(entry: Entry): string {
  const rows = entry.outcome === "read" ? entry.items : [];
  return [
    "| Test | Result | Unit |",
    "| --- | --- | --- |",
    ...rows.map(
      (item) =>
        `| ${item.test_name} | ${item.value_text} | ${item.unit ?? ""} |`,
    ),
  ].join("\n");
}

async function read(pages: Record<number, Entry> = PAGES) {
  const documentId = "doc-asha-aug";
  const jobId = `job-${documentId}`;
  const targets = Object.keys(pages).map(Number);
  store.db
    .prepare(
      "INSERT INTO jobs (id, person_id, kind, document_id, state, targets, ended_at, created_at) VALUES (?, 'asha', 'document_read', ?, 'done', ?, '2026-10-11T04:01:00Z', '2026-10-11T04:00:00Z')",
    )
    .run(jobId, documentId, JSON.stringify(targets));
  for (const [position, entry] of Object.entries(pages)) {
    store.db
      .prepare(
        `INSERT INTO page_copies (person_id, file_id, page_in_file, job_id, attempt, outcome, copy, saved_at)
         SELECT person_id, file_id, page_in_file, ?, 1, 'read', ?, '2026-10-11T04:00:30Z'
         FROM document_pages WHERE person_id = 'asha' AND document_id = ? AND position = ?`,
      )
      .run(jobId, copyOf(entry), documentId, Number(position));
    store.db
      .prepare(
        "UPDATE document_pages SET entry_job_id = ?, entry_attempt = 1, state = 'read' WHERE document_id = ? AND position = ?",
      )
      .run(jobId, documentId, Number(position));
  }
  const drafts = Object.entries(pages).flatMap(([position, entry]) =>
    entry.outcome !== "read"
      ? []
      : entry.items.map(
          ({ unsure: _u, column, from_page: _f, date, ...item }) => {
            const when = date ?? (column === "earlier" ? undefined : COLLECTED);
            return {
              page: Number(position),
              reading: jobId,
              ...item,
              ...(when !== undefined && { date: when }),
              quote: `${item.test_name} ${item.value_text}`,
            };
          },
        ),
  );
  const sorted = await call("sort_documents", {
    document: documentId,
    documents: [
      {
        id: documentId,
        pages: targets,
        kind: "lab_report",
        date: COLLECTED.iso,
        lab: "Sunrise Labs",
        report_number: "SL-1042",
      },
    ],
    drafts,
  });
  expect(sorted.ok, JSON.stringify(sorted)).toBe(true);
}

const drafts = () =>
  Object.fromEntries(
    (
      store.db
        .prepare(
          "SELECT id, fields FROM draft_items WHERE person_id = 'asha' ORDER BY page, seq",
        )
        .all() as { id: string; fields: string }[]
    ).map((row) => [
      (JSON.parse(row.fields) as { test_name: string }).test_name,
      row.id,
    ]),
  ) as Record<string, string>;

async function say(text: string, refs?: Chip[]): Promise<string> {
  const id = `msg-${String(++said)}`;
  await transcripts.addMessage(chat, {
    id,
    kind: "message",
    text,
    agentTurnId: "t-1",
    ...(refs !== undefined && { refs }),
  });
  return id;
}

async function call(
  tool: string,
  input: unknown,
  callId = `call-${String(++calls)}`,
) {
  const answer = await rufiCaller(
    reader,
    transcripts,
    () => undefined,
    undefined,
    { run: sorting(store, () => SUNDAY_10AM).sort, done: () => undefined },
  )(turnScope(chat, "t-1"))(tool, input, callId);
  return JSON.parse(answer.text) as {
    ok: boolean;
    result: {
      receipt?: string;
      changes: { kind: string; action: string; id: string }[];
      already_saved?: unknown[];
    };
    issues: { path: string; fix: string }[];
  };
}

const rows = (sql: string, ...params: unknown[]) =>
  store.db
    .prepare(sql)
    .all(...(params as string[]))
    .map((row) => ({ ...row }));
const one = (sql: string, ...params: unknown[]) => rows(sql, ...params)[0];

const written = () => ({
  operations: rows("SELECT * FROM operations"),
  results: rows("SELECT * FROM results ORDER BY rowid"),
  sources: rows("SELECT * FROM record_sources ORDER BY rowid"),
  drafts: rows("SELECT * FROM draft_items ORDER BY rowid"),
});

describe("draft items save and dismiss", () => {
  it("saves draft items atomically with page source, applying user fix while preserving reader original", async () => {
    await read();
    const { "LDL cholesterol": ldl = "" } = drafts();
    const message = await say("The LDL is 132, not 142");
    const saved = await call("save_changes", {
      items: [
        {
          item: ldl,
          version: 1,
          as: "new",
          category: "lab",
          in_test: "tst-hba1c",
          fix: { fields: { value: "132", number: 132 } },
        },
      ],
    });
    expect(saved.ok).toBe(true);
    const id = saved.result.changes[0]?.id ?? "";
    expect(
      one("SELECT value_text, value_number FROM results WHERE id = ?", id),
    ).toEqual({ value_text: "132", value_number: 132 });
    expect(
      rows(
        "SELECT type, entry_id, page FROM record_sources WHERE record_id = ? ORDER BY rowid",
        id,
      ),
    ).toEqual([
      { type: "message", entry_id: message, page: null },
      { type: "document_page", entry_id: null, page: 2 },
    ]);
    const draft = one(
      "SELECT fields, original FROM draft_items WHERE id = ?",
      ldl,
    ) as { fields: string; original: string };
    expect(JSON.parse(draft.original)).toMatchObject({ value_text: "142" });
  });

  it("refuses stale, dismissed, unknown, or changed-document draft items atomically, writing nothing", async () => {
    await read();
    const { HbA1c = "", TSH = "", "LDL cholesterol": ldl = "" } = drafts();
    store.db.exec(
      `UPDATE draft_items SET version = 2 WHERE id = '${TSH}';
       UPDATE draft_items SET status = 'dismissed', dismissed_by = 'x' WHERE id = '${ldl}'`,
    );
    const before = written();
    await say("Save them");
    const refused = await call("save_changes", {
      items: [
        {
          item: HbA1c,
          version: 1,
          as: "correction",
          record: { id: "res-a1", version: "an-old-save" },
        },
        {
          item: TSH,
          version: 1,
          as: "new",
          category: "lab",
          in_test: "tst-hba1c",
        },
        {
          item: ldl,
          version: 1,
          as: "new",
          category: "lab",
          in_test: "tst-hba1c",
        },
        {
          item: "drf-ravi",
          version: 1,
          as: "new",
          category: "lab",
          in_test: "tst-hba1c",
        },
      ],
    });
    expect(refused.ok).toBe(false);
    expect(refused.issues).toHaveLength(4);
    expect(written()).toEqual(before);

    // Also refused if the document changed since the user's message chip.
    const chip: Chip = {
      ref: { type: "document", id: "doc-asha-aug", version: 1 },
      label: "Sunrise Labs August.pdf",
      detail: "Lab report",
    };
    await say("Save HbA1c", [chip]);
    store.db.exec("UPDATE documents SET version = 2 WHERE id = 'doc-asha-aug'");
    const docChanged = await call("save_changes", {
      items: [
        {
          item: HbA1c,
          version: 1,
          as: "new",
          category: "lab",
          in_test: "tst-hba1c",
        },
      ],
    });
    expect(docChanged.ok).toBe(false);
    expect(written()).toEqual(before);
  });

  it("replays an already-saved draft item idempotently without duplicating results", async () => {
    await read();
    const { HbA1c = "" } = drafts();
    await say("Save it");
    const item = {
      item: HbA1c,
      version: 1,
      as: "new",
      category: "lab",
      in_test: "tst-hba1c",
    };
    const first = await call("save_changes", { items: [item] });
    expect(first.ok).toBe(true);
    const after = written();

    const again = await call("save_changes", { items: [item] });
    expect(again.ok).toBe(true);
    expect(again.result.changes).toEqual([]);
    expect(again.result.already_saved).toHaveLength(1);
    expect(written()).toEqual(after);
  });

  it("saves a correction as an amendment replacing the prior result, and undo removes a saved result cleanly", async () => {
    await read();
    const { HbA1c = "", "LDL cholesterol": ldl = "" } = drafts();
    await say("Save HbA1c as a correction, and LDL as new");
    const saved = await call("save_changes", {
      items: [
        {
          item: HbA1c,
          version: 1,
          as: "correction",
          record: { id: "res-a1", version: null },
        },
        {
          item: ldl,
          version: 1,
          as: "new",
          category: "lab",
          in_test: "tst-hba1c",
        },
      ],
    });
    expect(saved.ok, JSON.stringify(saved)).toBe(true);
    const [amendedId = "", ldlId = ""] = saved.result.changes.map((c) => c.id);
    expect(
      one(
        "SELECT replaces_id, value_text FROM results WHERE id = ?",
        amendedId,
      ),
    ).toEqual({ replaces_id: "res-a1", value_text: "7.1" });

    await say("Undo the LDL");
    const undone = await call("save_changes", {
      changes: [{ kind: "result", action: "remove", id: ldlId }],
    });
    expect(undone.ok).toBe(true);
    expect(one("SELECT removed FROM results WHERE id = ?", ldlId)).toEqual({
      removed: 1,
    });
  });

  it("dismiss_items marks items dismissed, bumps version, and blocks saving dismissed or dismissing saved items", async () => {
    await read();
    const { "Vitamin D": vitamin = "", HbA1c = "" } = drafts();
    await say("Skip vitamin D");
    const done = await call("dismiss_items", {
      items: [{ item: vitamin, version: 1 }],
    });
    expect(done.ok).toBe(true);
    expect(
      one("SELECT status, version FROM draft_items WHERE id = ?", vitamin),
    ).toEqual({ status: "dismissed", version: 2 });
    expect(
      (
        await call("save_changes", {
          items: [
            {
              item: vitamin,
              version: 2,
              as: "new",
              category: "lab",
              in_test: "tst-hba1c",
            },
          ],
        })
      ).ok,
    ).toBe(false);

    await call("save_changes", {
      items: [
        {
          item: HbA1c,
          version: 1,
          as: "new",
          category: "lab",
          in_test: "tst-hba1c",
        },
      ],
    });
    expect(
      (await call("dismiss_items", { items: [{ item: HbA1c, version: 1 }] }))
        .ok,
    ).toBe(false);
  });
});
