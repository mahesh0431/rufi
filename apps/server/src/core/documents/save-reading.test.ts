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

async function call(tool: string, input: unknown, callId: string) {
  const answer = await rufiCaller(
    rufi.reader,
    rufi.transcripts,
    () => undefined,
    undefined,
    { run: sorting(rufi.store, now).sort, done: () => undefined },
    undefined,
    { run: saveReading(now), done: () => undefined },
  )(turnScope(rufi.chat, "t-1"))(tool, input, callId);
  return JSON.parse(answer.text) as {
    ok: boolean;
    result?: Record<string, unknown>;
    error?: string;
    issues?: { path: string }[];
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
    expect(again).toEqual(first);
    expect(rows(rufi.store, "SELECT id FROM jobs")).toHaveLength(1);
    const kept = rows(rufi.store, "SELECT input, answer FROM tool_calls");
    expect(JSON.stringify(kept)).not.toMatch(/HbA1c|LDL cholesterol|blurred/);
  });

  it("refuses deleted, cross-person, or invalid pages atomically, writing nothing", async () => {
    rufi.store.db.exec(
      "UPDATE documents SET deleted_at = '2026-10-30T08:59:00Z' WHERE id = 'doc-asha-sep'",
    );
    const before = {
      jobs: rows(rufi.store, "SELECT * FROM jobs"),
      copies: rows(rufi.store, "SELECT * FROM page_copies"),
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
    expect(rows(rufi.store, "SELECT * FROM jobs")).toEqual(before.jobs);
    expect(rows(rufi.store, "SELECT * FROM page_copies")).toEqual(
      before.copies,
    );
  });
});
