// Replay a person's scripted conversations through the same queue, document
// reader, sorter and save tools as a live chat. Each turn advances its own clock.
import type { SQLInputValue } from "node:sqlite";
import { v7 as uuid } from "uuid";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Store } from "../../src/core/store/database.ts";
import { DEFAULT_MODEL } from "../../src/core/chat/models.ts";
import {
  transcripts,
  type Step,
  type ChatRow,
} from "../../src/core/chat/transcript.ts";
import { addRow, sendDocuments } from "../../src/core/chat/queue.ts";
import { chipsOf } from "../../src/core/chat/refs.ts";
import { rufiCaller } from "../../src/core/tools/tools.ts";
import { turnScope } from "../../tests/scope.ts";
import { documents } from "../../src/core/documents/documents.ts";
import { draftItems } from "../../src/core/documents/items.ts";
import { sorting } from "../../src/core/documents/sorting.ts";
import { saveReading } from "../../src/core/documents/save-reading.ts";
import { recordVersion, recordVersions } from "../../src/core/record/read.ts";
import { shownDate as shown } from "../../src/core/record/dates.ts";
import {
  papers,
  description,
  extracts,
  type Paper,
  type TestKey,
  rows,
  copy,
  tests,
} from "./papers.ts";

export type Link = { kind: string; id: string };
type Change = {
  kind: string;
  action: string;
  fields?: object;
  id?: string;
  from?: unknown;
  source?: number;
};
export const add = (kind: string, fields: object, more = {}) => ({
  kind,
  action: "add",
  fields,
  ...more,
});
export function replay(
  store: Store,
  reader: Store,
  home: string,
  person: string,
) {
  let clock = new Date();
  const iso = () => clock.toISOString(),
    tick = () => (clock = new Date(+clock + 2000));
  const { db, query } = store,
    one = (sql: string, ...params: SQLInputValue[]) =>
      db.prepare(sql).get(...params),
    all = (sql: string, ...params: SQLInputValue[]) =>
      db.prepare(sql).all(...params);
  const chats = transcripts(store, iso);
  const activity = new Map<string, Step[]>();
  chats.readSteps({
    of: (_agent, turns) =>
      new Map(turns.map((id) => [id, activity.get(id) ?? []])),
    details: () => undefined,
  });
  const docs = documents(store, home, iso),
    sort = sorting(store, iso),
    draft = draftItems(store, () => undefined);
  const doc: Partial<Record<Paper, string>> = {};
  const testId = (k: TestKey) => {
    const row = one(
      "SELECT id FROM tests WHERE person_id=? AND name=?",
      person,
      tests[k][0],
    );
    if (!row) return undefined;
    assert(typeof row.id === "string");
    return row.id;
  };
  function savedTest(key: TestKey) {
    const found = testId(key);
    assert(found, "Missing test " + key);
    return found;
  }
  const id = (table: string, where: string, ...args: SQLInputValue[]) => {
    const row = one(
      `SELECT id FROM ${table} WHERE person_id=? AND ${where} ORDER BY rowid DESC LIMIT 1`,
      person,
      ...args,
    );
    assert(typeof row?.id === "string");
    return row.id;
  };
  const result = (key: TestKey, d: string) =>
    id("results", "test_id=? AND measured_at=?", savedTest(key), d);
  const medicine = (name: string) => id("medicine_uses", "name=?", name);
  const ref = (kind: string, id: unknown) => {
    assert(typeof id === "string");
    return { kind, id };
  };
  const tools = rufiCaller(
    reader,
    chats,
    () => undefined,
    undefined,
    { run: sort.sort, done: () => undefined },
    undefined,
    { run: saveReading(iso), done: () => undefined },
  );
  let chat: ChatRow,
    agentTurn: string,
    call: ReturnType<typeof tools>,
    factual: number;
  async function tool(name: string, input: unknown) {
    tick();
    // As on the wire, omit optional fields that were left undefined.
    const id = uuid();
    const answer = await call(name, JSON.parse(JSON.stringify(input)), id);
    const steps = activity.get(agentTurn) ?? [];
    steps.push({
      id,
      position: steps.length + 1,
      type: "step",
      kind: "tool",
      title: name,
      detail: null,
      status: answer.ok ? "done" : "failed",
      text: null,
      createdAt: iso(),
      updatedAt: iso(),
    });
    activity.set(agentTurn, steps);
    if (!answer.ok) throw Error(name + " " + answer.text);
    const { result } = JSON.parse(answer.text) as {
      result: { reading?: number; id?: string };
    };
    return result;
  }
  async function currentChat() {
    const found = await chats.chat(person);
    assert(found);
    return found;
  }
  async function begin(
    at: string | number,
    text: string,
    uploads: Paper[] = [],
    answer?: string,
  ): Promise<number> {
    clock = new Date(at);
    chat = await currentChat();
    const ids: string[] = [];
    for (const key of uploads) {
      const files = await Promise.all(
        papers[key].files.map(async (name) => ({
          name,
          bytes: await readFile(join(import.meta.dirname, "papers", name)),
        })),
      );
      const { added } = await docs.add(person, files, true, "chat");
      assert(added.length === 1 && added[0], "Unexpected upload " + key);
      doc[key] = added[0];
      ids.push(added[0]);
    }
    const pointers: Array<Parameters<typeof chipsOf>[2][number]> = ids.map(
      (id) => ({ type: "document", id }),
    );
    if (answer) pointers.push({ type: "question", id: answer, answer: 0 });
    const refs = await chipsOf(query, person, pointers, false, chat.id);
    const message = uuid();
    await query.transaction().execute(async (trx) => {
      await addRow(
        trx,
        chat,
        { id: message, origin: "person", text, refs, device: "desktop" },
        iso(),
      );
      await sendDocuments(trx, person, ids, iso());
    });
    if (!activity.size)
      db.prepare(
        "INSERT OR IGNORE INTO agent_owners(agent_id,person_id,chat_id,root,created_at) VALUES (?,?,?,1,?)",
      ).run("demo-" + person, person, chat.id, iso());
    agentTurn = uuid();
    await chats.startTurn(
      chat,
      agentTurn,
      { id: "demo-" + person, model: DEFAULT_MODEL },
      [message],
    );
    call = tools({ ...turnScope(chat, agentTurn), agent: "demo-" + person });
    for (const key of uploads) await read(key);
    const { seq } = await query
      .selectFrom("transcript_entries")
      .select("seq")
      .where("id", "=", message)
      .executeTakeFirstOrThrow();
    const prompts: Partial<Record<Paper, string>> = {
      B: "I found three results. Save them with your diary?",
      C: "Replace the September TSH and keep the original in history?",
      A: "I found eleven results, a prescription and a clinic letter. Save them with your updates?",
      E: "B12 now reads 568. Save the six current results and your updates?",
      H: "Save the three results and your allergy statement?",
    };
    const confirm = uploads[0] && prompts[uploads[0]];
    if (confirm) {
      await end(confirm);
      await begin(
        +clock + 60000,
        uploads[0] === "C" ? "Yes, replace it." : "Yes, save them.",
      );
    }
    // Save against the facts in the message that carried the documents,
    // even when the actual save runs in the subsequent confirmation turn.
    factual = seq;
    return seq;
  }
  async function end(reply = "") {
    tick();
    if (reply) await chats.appendReply(chat, agentTurn, uuid(), reply, true);
    await chats.endTurn(chat, agentTurn, { status: "completed" });
  }
  async function read(key: Paper) {
    const document = doc[key],
      pages = papers[key].pages;
    assert(document);
    const { reading } = await tool("save_reading", {
      document,
      pages: pages.map((p, i) => ({
        page: i + 1,
        copy: copy(key, p),
        outcome: key === "G" ? "unreadable" : "read",
        ...(key === "G" && { why: "Glare covers the writing." }),
      })),
    });
    assert(reading);
    const group = (kind: string, positions: number[]) => {
      assert(positions[0]);
      const p = pages[positions[0] - 1];
      assert(p);
      return {
        kind,
        pages: positions,
        ...description(key, positions[0]),
        ...(key !== "G" && {
          date: p.date,
          lab: p.issuer,
          report_number: p.no,
        }),
      };
    };
    const groups =
      key === "A"
        ? [
            group("lab_report", [1, 2]),
            group("prescription", [3]),
            group("letter", [4]),
          ]
        : [
            group(
              key === "D"
                ? "prescription"
                : key === "G"
                  ? "other"
                  : "lab_report",
              pages.map((_, i) => i + 1),
            ),
          ];
    assert(groups[0]);
    Object.assign(groups[0], { id: document });
    const drafts = pages.flatMap((p, i) =>
      rows(key, p).map(({ fields }) => ({
        ...fields,
        page: i + 1,
        reading,
        date: { label: "Collected", date: shown(p.date), iso: p.date },
      })),
    );
    if (key === "E") {
      // Asha fixes the misread B12 before saving the report.
      assert(drafts[0]);
      drafts[0].value_text = "56B";
      drafts[0].value_number = undefined;
    }
    await tool("sort_documents", {
      document,
      documents: groups,
      drafts,
      extracts: extracts(key, reading),
    });
    if (key === "E") {
      const view = await draft.view(person, document);
      const item = view?.items[0];
      assert(item);
      await draft.fix(person, document, item.id, {
        version: item.version,
        fields: { value_text: "568" },
      });
    }
  }
  async function save(
    changes: Change[],
    entries: { key: TestKey; fields: object; quote?: string }[] = [],
    paper?: Paper,
  ) {
    const added = new Map<TestKey, Change>();
    function test(k: TestKey) {
      const existing = testId(k);
      if (existing) return existing;
      const [name, section, unit] = tests[k];
      if (!added.has(k))
        added.set(
          k,
          add(
            "test",
            {
              name,
              section,
              category: k === "bp" || k === "wt" ? "measurement" : "lab",
              canonical_key:
                k === "bp"
                  ? "blood_pressure"
                  : k === "wt"
                    ? "weight"
                    : undefined,
              ...(unit && { unit }),
            },
            { ref: k },
          ),
        );
      return { ref: k };
    }
    const typed: Change[] = entries.map(({ key, fields, quote }) =>
      add("result", { ...fields, in_test: test(key) }, { quote }),
    );
    const items = [];
    if (paper) {
      const document = doc[paper];
      assert(document);
      const view = await draft.view(person, document);
      assert(view);
      const active = view.items.filter((i) => i.status === "pending");
      const printed = papers[paper].pages.flatMap((p) => rows(paper, p));
      for (const [i, item] of active.entries()) {
        const printedRow = printed[i];
        assert(printedRow);
        const { key, fields: r } = printedRow;
        const nums = r.comparator ? {} : { test_number: r.value_number };
        if (paper === "C") {
          const old = result("tsh", "2025-09-12");
          const versions = await recordVersions(query, person, [
            ref("result", old),
          ]);
          items.push({
            item: item.id,
            version: item.version,
            as: "correction",
            record: { id: old, version: versions.get("result:" + old) },
            ...nums,
          });
        } else
          items.push({
            item: item.id,
            version: item.version,
            as: "new",
            in_test: test(key),
            ...nums,
            ...(item.version > 1 && { value_number: r.value_number }),
          });
      }
    }
    const combined = [...added.values(), ...changes, ...typed].map((c) =>
      c.action === "link" || (c.kind === "visit" && c.from)
        ? c
        : { source: factual, ...c },
    );
    await tool("save_changes", {
      ...(combined.length && { changes: combined }),
      ...(items.length && { items }),
    });
  }
  async function brief(markdown: string, keys: TestKey[], extra: Link[]) {
    const cited = keys.flatMap((k) =>
      all(
        "SELECT id FROM results r WHERE person_id=? AND test_id=? AND NOT EXISTS(SELECT 1 FROM results n WHERE n.replaces_id=r.id)",
        person,
        savedTest(k),
      ).map((r) => ref("result", r.id)),
    );
    await tool("create_brief", {
      markdown,
      record_version: await recordVersion(query, person),
      cited: [...cited, ...extra],
      charts: keys.map((k) => ({ test_id: savedTest(k) })),
    });
  }
  const rxPage = (page: number) => {
    const row = one(
      "SELECT document_id FROM document_pages WHERE person_id=? AND file_name=? AND page_in_file=?",
      person,
      String(papers.A.files[0]),
      page,
    );
    assert(row);
    return { document: row.document_id, page };
  };
  const evidence = (key: "A" | "D", page: number, seq: number) => {
    const packet = doc[key];
    assert(packet);
    const row = one(
      `SELECT e.document_id,e.id,e.version FROM document_extracts e JOIN documents d ON e.person_id=d.person_id AND e.document_id=d.id WHERE e.person_id=? AND d.packet_id=? AND e.page=? AND e.seq=?`,
      person,
      packet,
      page,
      seq,
    );
    assert(row);
    return {
      document: row.document_id,
      page,
      extract: { id: row.id, version: row.version },
    };
  };
  const members = (table: string, kind: string, where = "1") =>
    all(`SELECT id FROM ${table} WHERE person_id=? AND ${where}`, person).map(
      (r) => ref(kind, r.id),
    );
  function readingFinished(line: string) {
    return chats.addEvent(chat, { kind: "reading_finished", line });
  }
  return {
    begin,
    end,
    save,
    brief,
    tool,
    id,
    result,
    medicine,
    ref,
    rxPage,
    evidence,
    members,
    readingFinished,
    savedTest,
    doc,
  };
}
