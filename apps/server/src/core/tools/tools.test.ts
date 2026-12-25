// Tool contract drift guards, cross-tool person scope (ADR 0006), error
// privacy envelope, UI-only privilege boundary, and read-only DB enforcement.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { Result, Schema } from "effect";
import { TABLES_TS, tablesTs } from "../../../scripts/db-types.ts";
import { TOOLS_JSON } from "../../../scripts/tools-json.ts";
import { databasePath, openReadOnly, type Store } from "../store/database.ts";
import {
  defineTool,
  NoInput,
  specOf,
  toolCaller,
  type ToolContext,
} from "./registry.ts";
import { forAgent, TOOLS, toolsJson } from "./tools.ts";
import type { Log } from "../../platform/logs.ts";

const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
const schema = await read("../store/schema.sql");
const family = await read("../../../tests/fixtures/fictional-family.sql");

let path: string;
let logged: string[];
const record: Log = (event, fields) => {
  logged.push(JSON.stringify({ event, ...fields }));
};

function makeDatabase(...sql: string[]): Store {
  const db = new DatabaseSync(path);
  db.exec(schema);
  for (const statements of sql) db.exec(statements);
  db.close();
  const store = openReadOnly(path);
  if (!store) throw new Error("no database");
  return store;
}

beforeEach(async () => {
  path = databasePath(await mkdtemp(join(tmpdir(), "rufi-tools-")));
  logged = [];
});

async function call(
  context: ToolContext,
  name = "get_overview",
  input: unknown = {},
) {
  const answer = await forAgent(() => context, record).call(name, input);
  return {
    ...answer,
    body: JSON.parse(answer.text) as Record<string, unknown>,
  };
}

describe("generated contract drift guards", () => {
  it("tables.ts matches schema.sql (run pnpm db:types)", async () => {
    expect(await readFile(TABLES_TS, "utf8")).toBe(tablesTs(schema));
  });

  it("tools.json matches registry, uses object schemas, and validates every example", async () => {
    expect(await readFile(TOOLS_JSON, "utf8")).toBe(toolsJson());
    expect(
      TOOLS.filter((tool) => specOf(tool).inputSchema["type"] !== "object").map(
        (tool) => tool.name,
      ),
    ).toEqual([]);
    for (const tool of TOOLS) {
      expect(tool.examples.length).toBeGreaterThan(0);
      for (const example of tool.examples) {
        expect(
          Result.isSuccess(
            Schema.decodeUnknownResult(tool.input, {
              onExcessProperty: "error",
            })(example),
          ),
          tool.name,
        ).toBe(true);
      }
    }
  });
});

describe("person scope and boundaries", () => {
  it("lists upcoming appointments separately from completed visits in get_overview", async () => {
    const store = makeDatabase(
      family,
      `INSERT INTO visits(id,person_id,status,date,doctor) VALUES
      ('v1','asha','completed','2020-01-01','Dr Rao'),
      ('v2','asha','planned','2099-12-29T10:30','Dr Iyer'),
      ('v3','asha','planned','2020-12-01','Past'),
      ('v4','asha','cancelled','2099-12-30','Cancelled'),
      ('v5','ravi','planned','2099-12-01','Other person')`,
    );
    const answer = await call({ store, personId: "asha" }, "get_overview");
    expect(answer.body).toMatchObject({
      result: {
        record: {
          visit: { items: [{ doctor: "Dr Rao" }] },
          planned_visits: { items: [{ doctor: "Dr Iyer", status: "planned" }] },
        },
      },
    });
    store.close();
  });

  it("keeps get_overview, get_records, and read_chat within the chosen person and rejects AI-supplied person", async () => {
    const store = makeDatabase(
      family,
      `UPDATE chats SET id = 'c-' || person_id;
       INSERT INTO transcript_entries (id, person_id, chat_id, seq, kind, text, revision, created_at, updated_at)
       VALUES ('e-ravi', 'ravi', 'c-ravi', 1, 'message', 'Ravi secret', 1, '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z');`,
    );

    // get_overview only sees Ravi, never Asha.
    const overview = await call({ store, personId: "ravi" }, "get_overview");
    expect(overview.body).toMatchObject({
      result: { person: "Ravi Fictional", documents: 1, results: 2 },
    });
    expect(JSON.stringify(overview.body)).not.toContain("HbA1c");

    // Multi-person with no person chosen is refused.
    expect(
      (await call({ store, personId: undefined }, "get_overview")).ok,
    ).toBe(false);

    // get_records returns only Asha's rows, never Ravi's.
    const ashaRecords = await call({ store, personId: "asha" }, "get_records", {
      kind: "result",
    });
    expect(ashaRecords.ok).toBe(true);
    expect(JSON.stringify(ashaRecords.body)).toContain("HbA1c");
    expect(JSON.stringify(ashaRecords.body)).not.toContain("LDL");

    // get_records rejects AI-supplied person and cross-person test/report/ids.
    const spoofed = await call({ store, personId: "asha" }, "get_records", {
      kind: "result",
      person: "ravi",
    });
    expect(spoofed.ok).toBe(false);
    expect(JSON.stringify(spoofed.body)).not.toContain("LDL");
    expect(
      (
        await call({ store, personId: "asha" }, "get_records", {
          kind: "result",
          test: "tst-ldl",
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await call({ store, personId: "asha" }, "get_records", {
          kind: "result",
          report: "doc-ravi-jul",
        })
      ).ok,
    ).toBe(false);

    // read_chat with mismatched personId/chatId leaks nothing.
    const crossChat = await call(
      { store, personId: "asha", chatId: "c-ravi" },
      "read_chat",
      {},
    );
    expect(crossChat.body).toEqual({ ok: true, result: { entries: [] } });
  });

  it("refuses read_chat outside Rufi's chat", async () => {
    const store = makeDatabase(family);
    const answer = await call({ store, personId: "asha" }, "read_chat", {});
    expect(answer.ok).toBe(false);
  });

  it("hides internal error messages from the model and logs only tool name and error code", async () => {
    const broken = defineTool({
      name: "broken",
      description: "Fails.",
      input: NoInput,
      callers: "model",
      readOnly: true,
      destructive: false,
      examples: [{}],
      run: () => {
        throw new Error("disk on fire: Asha HbA1c");
      },
    });
    const caller = toolCaller(
      [broken],
      () => ({ store: undefined, personId: undefined }),
      record,
    );
    const answer = await caller("broken", {});
    expect(JSON.parse(answer.text)).toEqual({
      ok: false,
      error: "Rufi couldn't run broken.",
    });
    expect(logged).toEqual([
      JSON.stringify({ event: "tool.failed", tool: "broken", error: "Error" }),
    ]);
  });

  it("never lets the model call a UI-only tool", async () => {
    const uiOnly = defineTool({
      name: "accept_changes",
      description: "UI only.",
      input: NoInput,
      callers: "ui",
      readOnly: false,
      destructive: false,
      examples: [{}],
      run: () => "accepted",
    });
    const answer = await toolCaller(
      [uiOnly],
      () => ({ store: undefined, personId: undefined }),
      () => undefined,
    )("accept_changes", {});
    expect(answer.ok).toBe(false);
  });

  it("openReadOnly rejects writes and unknown databases", () => {
    expect(openReadOnly(path)).toBeUndefined();
    const store = makeDatabase(family);
    expect(() => {
      store.db.exec("DELETE FROM results");
    }).toThrow(/readonly/);
    store.close();

    const unknown = `${path}-unknown`;
    const db = new DatabaseSync(unknown);
    db.exec("CREATE TABLE people (id TEXT PRIMARY KEY)");
    db.close();
    expect(() => openReadOnly(unknown)).toThrow(
      "isn't a record this Rufi knows",
    );
  });

  it("paginates exact-id get_records reads over the 32 KB cap via remaining_ids until all ids are read", async () => {
    const note = "Detailed clinic follow-up notes. ".repeat(320); // ~10.5 KB each
    const ids = Array.from({ length: 6 }, (_, i) => `vis-big-${String(i + 1)}`);
    const inserts = ids
      .map(
        (id, i) =>
          `INSERT INTO visits (id, person_id, setting, date, as_written, removed)
           VALUES ('${id}', 'asha', 'clinic', '2026-0${String(i + 1)}-10', '${note}', 0);`,
      )
      .join("\n");
    const store = makeDatabase(family, inserts);

    const first = await call({ store, personId: "asha" }, "get_records", {
      kind: "visit",
      ids: [...ids, "vis-missing"],
    });
    expect(first.ok).toBe(true);
    const firstResult = first.body["result"] as {
      records: { id: string }[];
      complete: boolean;
      next?: string;
      remaining_ids?: string[];
      not_found?: string[];
      capped?: string;
    };
    expect(firstResult.complete).toBe(false);
    expect(firstResult.next).toBeUndefined();
    expect(firstResult.not_found).toEqual(["vis-missing"]);
    expect(firstResult.remaining_ids?.length).toBeGreaterThan(0);
    expect(firstResult.capped).toContain("remaining_ids");

    // Loop with ids = remaining_ids until complete: true — must fetch 100% of requested IDs cleanly.
    const fetched: string[] = firstResult.records.map((r) => r.id);
    let remaining = firstResult.remaining_ids;
    let pages = 1;
    while (remaining && remaining.length > 0) {
      const next = await call({ store, personId: "asha" }, "get_records", {
        kind: "visit",
        ids: remaining,
      });
      expect(next.ok).toBe(true);
      const nextResult = next.body["result"] as typeof firstResult;
      fetched.push(...nextResult.records.map((r) => r.id));
      remaining = nextResult.remaining_ids;
      pages += 1;
      expect(pages).toBeLessThanOrEqual(ids.length);
      if (!remaining) expect(nextResult.complete).toBe(true);
    }
    expect(pages).toBeGreaterThan(1);
    expect(new Set(fetched).size).toBe(ids.length);
    expect(fetched.toSorted()).toEqual(ids.toSorted());
    store.close();
  });

  it("accepts and strips optional flat activity summary on read/analysis tools while keeping strict input validation", async () => {
    const store = makeDatabase(family);

    // Zero-arg tool (`get_overview`) and filtered read/analysis tools accept `summary`.
    const overview = await call({ store, personId: "asha" }, "get_overview", {
      summary: "Reviewing Asha's health overview",
    });
    expect(overview.ok).toBe(true);
    expect(overview.body).toMatchObject({
      result: { person: "Asha Fictional" },
    });

    const records = await call({ store, personId: "asha" }, "get_records", {
      kind: "result",
      summary: "Checking recent HbA1c results",
    });
    expect(records.ok).toBe(true);

    const analysis = await call(
      { store, personId: "asha" },
      "query_health_data",
      { summary: "Checking available tables" },
    );
    expect(analysis.ok).toBe(true);

    // Non-string summary is rejected with a clear path issue.
    const badSummary = await call({ store, personId: "asha" }, "get_overview", {
      summary: 123,
    });
    expect(badSummary.ok).toBe(false);
    expect(badSummary.body).toMatchObject({
      ok: false,
      issues: [{ path: "summary" }],
    });

    // Excess keys other than summary remain strictly rejected.
    const excess = await call({ store, personId: "asha" }, "get_overview", {
      summary: "Checking overview",
      extra: true,
    });
    expect(excess.ok).toBe(false);

    // Schema stays flat `{ type: "object", properties: { summary: { type: "string" } } }` with no `$defs`.
    const overviewTool = TOOLS.find((t) => t.name === "get_overview");
    expect(overviewTool).toBeDefined();
    if (!overviewTool) throw new Error("get_overview missing");
    const overviewSchema = specOf(overviewTool).inputSchema;
    expect(overviewSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
      properties: {
        summary: { type: "string", maxLength: 60 },
      },
    });
    expect(overviewSchema["$defs"]).toBeUndefined();
    store.close();
  });
});
