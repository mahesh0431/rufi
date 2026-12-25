import { assignPages, releaseAll } from "./jobs.ts";
import { readings } from "./reading.ts";
import { draftItems } from "./items.ts";
// save_reading: idempotent replay with page-text redaction in tool_calls, and
// atomic refusal on deleted, cross-person, or out-of-range pages.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { turnScope } from "../../../tests/scope.ts";
import {
  transcripts as openTranscripts,
  type ChatRow,
} from "../chat/transcript.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../store/database.ts";
import { rufiCaller } from "../tools/tools.ts";
import type { Pages } from "./pages.ts";
import { saveReading } from "./save-reading.ts";
import { sorting } from "./sorting.ts";

const family = await readFile(
  new URL("../../../tests/fixtures/fictional-family.sql", import.meta.url),
  "utf8",
);
const NOW = "2026-10-30T09:00:00.000Z";
const now = () => NOW;

const PAGE_1 = "# Sunrise Labs\n\n| HbA1c | 7.1 | % |";
const PAGE_2 = "| LDL cholesterol | 1[4?]2 | mg/dL |";
const PAGES = [
  { page: 1, outcome: "read" as const, copy: PAGE_1 },
  {
    page: 2,
    outcome: "unreadable" as const,
    copy: PAGE_2,
    why: "The lower half is blurred.",
  },
];

async function opened() {
  const path = databasePath(await mkdtemp(join(tmpdir(), "rufi-saved-")));
  const store = openWritable(path);
  store.db.exec(family);
  const reader = openReadOnly(path) as Store;
  const transcripts = openTranscripts(store, now);
  const chat = (await transcripts.chat("asha")) as ChatRow;
  await transcripts.startTurn(chat, "t-1", {
    id: "thread-1",
    model: "gpt-6.1-sol",
  });
  return { store, reader, transcripts, chat };
}

let rufi: Awaited<ReturnType<typeof opened>>;
beforeEach(async () => {
  rufi = await opened();
  return () => {
    rufi.reader.close();
    rufi.store.close();
  };
});

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const pagesStub: Pages = {
  page: (_personId, _documentId, position) =>
    Promise.resolve({
      position,
      pages: 1,
      fileName: "thyroid recheck.jpg",
      ok: true,
      image: { mediaType: "image/png", bytes: FAKE_PNG },
      text: undefined,
    }),
  count: () => Promise.resolve(1),
  holder: () => Promise.resolve(undefined),
};

async function call(tool: string, input: unknown, callId: string) {
  const answer = await rufiCaller(
    rufi.reader,
    rufi.transcripts,
    () => undefined,
    pagesStub,
    { run: sorting(rufi.store, now).sort, done: () => undefined },
    undefined,
    { run: saveReading(now), done: () => undefined },
  )(turnScope(rufi.chat, "t-1"))(tool, input, callId);
  return {
    raw: answer,
    ...(JSON.parse(answer.text) as {
      ok: boolean;
      result?: Record<string, unknown>;
      error?: string;
      issues?: { path: string }[];
    }),
  };
}

const rows = (store: Store, sql: string) =>
  store.db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

describe("save_reading", () => {
  it("replays idempotently by callId, writes once, and redacts page text from tool_calls", async () => {
    const input = { document: "doc-asha-aug", pages: PAGES };
    const first = await call("save_reading", input, "call-read");
    const again = await call("save_reading", input, "call-read");
    expect(first.ok).toBe(true);
    expect(again.result).toEqual(first.result);
    expect(
      rows(
        rufi.store,
        "SELECT copy_version FROM document_pages WHERE document_id='doc-asha-aug'",
      ),
    ).toEqual([{ copy_version: 1 }, { copy_version: 1 }]);
    const kept = rows(rufi.store, "SELECT input, answer FROM tool_calls");
    expect(JSON.stringify(kept)).not.toMatch(/HbA1c|LDL cholesterol|blurred/);
  });

  it("refuses deleted, cross-person, or invalid pages atomically, writing nothing", async () => {
    rufi.store.db.exec(
      "UPDATE documents SET deleted_at = '2026-10-30T08:59:00Z' WHERE id = 'doc-asha-sep'",
    );
    const before = {
      documents: rows(rufi.store, "SELECT * FROM documents"),
      copies: rows(rufi.store, "SELECT * FROM document_pages"),
    };
    const refused = [
      await call(
        "save_reading",
        { document: "doc-asha-sep", pages: [PAGES[0]] },
        "call-1",
      ),
      await call(
        "save_reading",
        { document: "doc-ravi-jul", pages: [PAGES[0]] },
        "call-2",
      ),
      await call(
        "save_reading",
        {
          document: "doc-asha-aug",
          pages: [PAGES[0], { ...PAGES[0], page: 3 }],
        },
        "call-3",
      ),
    ];
    expect(refused.map((answer) => answer.ok)).toEqual([false, false, false]);
    expect(rows(rufi.store, "SELECT * FROM documents")).toEqual(
      before.documents,
    );
    expect(rows(rufi.store, "SELECT * FROM document_pages")).toEqual(
      before.copies,
    );
  });

  it("lets Rufi AI read, save, sort, and cite a 1-page document directly without spawning a reader subagent", async () => {
    // 1. Inspect the 1-page document directly via get_documents(document, page).
    const viewed = await call(
      "get_documents",
      { document: "doc-asha-sep", page: 1 },
      "call-view",
    );
    expect(viewed.ok).toBe(true);
    expect(viewed.raw.images).toEqual([
      { mimeType: "image/png", data: Buffer.from(FAKE_PNG).toString("base64") },
    ]);

    // 2. Save the page copy directly from the root agent (no prior job, no subagent).
    const read = await call(
      "save_reading",
      {
        document: "doc-asha-sep",
        pages: [
          {
            page: 1,
            outcome: "read",
            copy: "# Sunrise Labs\n\nCollected: 01/09/2026\n\n| Free T4 | 1.2 | ng/dL | 0.8 - 1.8 |",
          },
        ],
      },
      "call-direct-read",
    );
    expect(read.ok).toBe(true);
    const readingId = read.result?.["reading"];
    expect(readingId).toBe(1);
    expect(
      rows(
        rufi.store,
        "SELECT extraction_state FROM documents WHERE id='doc-asha-sep'",
      ),
    ).toEqual([{ extraction_state: "read" }]);
    // 3. Sort the document in the same turn using the direct reading id.
    const sorted = await call(
      "sort_documents",
      {
        document: "doc-asha-sep",
        documents: [
          {
            id: "doc-asha-sep",
            pages: [1],
            kind: "lab_report",
            date: "2026-09-01",
            lab: "Sunrise Labs",
          },
        ],
        extracts: [
          {
            kind: "visit",
            page: 1,
            reading: readingId,
            quote: "Thyroid recheck",
            fields: { reason: "Thyroid recheck" },
          },
        ],
        drafts: [
          {
            page: 1,
            reading: readingId,
            test_name: "Free T4",
            value_text: "1.2",
            value_number: 1.2,
            unit: "ng/dL",
            reference_range: "0.8 - 1.8",
            date: {
              label: "Collected",
              date: "01/09/2026",
              iso: "2026-09-01",
            },
            quote: "Free T4 | 1.2 | ng/dL | 0.8 - 1.8",
          },
        ],
      },
      "call-direct-sort",
    );
    expect(sorted.ok).toBe(true);
    expect(
      rows(
        rufi.store,
        "SELECT status FROM document_extracts WHERE document_id = 'doc-asha-sep'",
      ),
    ).toEqual([{ status: "pending" }, { status: "pending" }]);
    const view = await draftItems(rufi.store, () => undefined).view(
      "asha",
      "doc-asha-sep",
    );
    expect(view?.items).toHaveLength(1);
    expect(view?.items[0]?.fields.test_name).toBe("Free T4");
    expect(view?.extracts).toMatchObject([{ kind: "visit" }]);

    // 4. Also supports direct save_changes citing from: [{ document, page }] (e.g. prescriptions/visits).
    const saved = await call(
      "save_changes",
      {
        changes: [
          {
            kind: "visit",
            action: "add",
            from: [
              {
                document: "doc-asha-sep",
                page: 1,
                extract: { id: view?.extracts?.[0]?.id, version: 1 },
              },
            ],
            fields: {
              setting: "clinic",
              date: { date: "2026-09-01", words: "01/09/2026" },
              place: "Sunrise Labs",
              reason: "Thyroid recheck",
              as_written: "Thyroid recheck — Free T4 1.2 ng/dL",
            },
          },
        ],
      },
      "call-direct-save",
    );
    expect(saved.ok).toBe(true);
    expect(
      rows(
        rufi.store,
        "SELECT saved_as FROM document_extracts WHERE kind='visit'",
      ),
    ).toEqual([{ saved_as: "new" }]);
    const changes = saved.result?.["changes"] as
      | { kind: string; id: string }[]
      | undefined;
    const visitId = changes?.[0]?.id ?? "";
    expect(
      rows(
        rufi.store,
        `SELECT type, document_id, page FROM record_sources WHERE record_id = '${visitId}'`,
      ),
    ).toEqual([
      { type: "document_page", document_id: "doc-asha-sep", page: 1 },
    ]);
  });
});

it("keeps a partial copy visible and releases the remaining pages on interruption", async () => {
  const store = rufi.store;
  const document = "doc-asha-aug";
  const read = readings(store);
  await store.query.transaction().execute(async (trx) => {
    const handOffs = [{ documentId: document, pages: [1, 2] }];
    await assignPages(
      trx,
      "asha",
      { agent: "parent", caller: [], handOffs },
      NOW,
    );
    await assignPages(
      trx,
      "asha",
      { agent: "child", caller: ["parent"], handOffs },
      NOW,
    );
    await saveReading(now)(
      {
        personId: "asha",
        chatId: rufi.chat.id,
        callId: "partial",
        line: ["child", "parent"],
      },
      { document, pages: PAGES.slice(0, 1) },
      trx,
    );
  });
  expect(await read.view("asha", document)).toMatchObject({
    saved: 1,
    of: 2,
    status: "reading",
    pages: [{ state: "read", copy: PAGE_1 }, { state: null }],
  });
  await store.query
    .transaction()
    .execute((trx) => releaseAll(trx, "agent_lost"));
  expect((await read.statuses("asha")).get(document)).toMatchObject({
    status: "done",
    ended: "agent_lost",
    saved: 1,
    canRetry: true,
  });
  expect((await read.view("asha", document))?.pages[1]?.state).toBe(
    "not_looked_at",
  );
});
