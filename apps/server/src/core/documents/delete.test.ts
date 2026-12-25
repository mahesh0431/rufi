// Document deletion: saved-result choice safety (ADR 0005), cross-person shared
// file preservation, stale-preview refusal, and orphan byte sweep.
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { familyFiles } from "../../../tests/fixtures/golden.ts";
import {
  transcripts as openTranscripts,
  type ChatRow,
  type Transcripts,
} from "../chat/transcript.ts";
import { recordViews } from "../record/views.ts";
import { rufiCaller } from "../tools/tools.ts";
import { turnScope } from "../../../tests/scope.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../store/database.ts";
import { deletions, NoChoice, StalePreview, sweepFiles } from "./delete.ts";
import { documents, type Documents } from "./documents.ts";
import { fileGate, type FileGate } from "./gate.ts";
import { displayPath, originalPath, pagePath } from "./originals.ts";
import { pages } from "./pages.ts";
import { readings } from "./reading.ts";
import { saveReading } from "./save-reading.ts";
import { addSent } from "../../../tests/sent.ts";

const family = await readFile(
  new URL("../../../tests/fixtures/fictional-family.sql", import.meta.url),
  "utf8",
);
const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/documents");
const NOW = "2026-10-11T09:00:00.000Z";
const AUG = "doc-asha-aug";
const AUG_FILE =
  "7f4a70ccb858d23ee1cce44693bc2c009abb14604f0f3dbd48470639d6928b54";
const SEP_FILE =
  "a2d64c4aa2a3101f1fc2ee893451ca0f43f547ca48ba5a1ce625c42d52e23562";
const RAVI_FILE =
  "f7d7c195033e1719e2c191970b14e52478e02faf51f1d61e57b517674fbc9c45";

let home: string;
let store: Store;
let reader: Store;
let transcripts: Transcripts;
let chat: ChatRow;
let gate: FileGate;
let docs: Documents;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-delete-"));
  store = openWritable(databasePath(home));
  store.db.exec(family);
  await familyFiles(home);
  reader = openReadOnly(databasePath(home)) as Store;
  transcripts = openTranscripts(store, () => NOW);
  chat = (await transcripts.chat("asha")) as ChatRow;
  gate = fileGate();
  docs = documents(store, home, () => NOW, readings(store), gate);
  await transcripts.startTurn(chat, "t-1", {
    id: "thread-1",
    model: "gpt-6.1-sol",
  });
  return () => {
    reader.close();
    store.close();
  };
});

const deleting = (over: { gate?: FileGate } = {}) =>
  deletions({
    store,
    home,
    gate: over.gate ?? gate,
    event: async (personId, event, write) => {
      const to = await transcripts.chat(personId);
      if (!to) throw new Error("No chat.");
      await transcripts.addEvent(to, event, write);
    },
    changed: () => undefined,
    log: () => undefined,
    now: () => NOW,
  });

const rows = (sql: string, ...params: string[]) =>
  store.db
    .prepare(sql)
    .all(...params)
    .map((row) => ({ ...row }));

const there = (path: string) =>
  readFile(path).then(
    () => true,
    () => false,
  );

async function add(personId: string, file: string, name = file) {
  const bytes = new Uint8Array(await readFile(join(FIXTURES, file)));
  const { added } = await addSent(docs, store, personId, [{ name, bytes }]);
  return added[0] ?? "";
}

describe("document deletion", () => {
  it("keeps the Activity labels without retaining the deleted page in the steps", async () => {
    const document = await add("asha", "ravi-lipid-panel.pdf", "lipid.pdf");
    const copy = "Private page text belonging to another person";
    const reading = { document, pages: [{ page: 1, outcome: "read", copy }] };
    store.db
      .prepare("INSERT INTO agent_owners VALUES ('root','asha',?,1,?)")
      .run(chat.id, NOW);
    const saved = await rufiCaller(
      reader,
      transcripts,
      () => undefined,
      undefined,
      undefined,
      undefined,
      { run: saveReading(() => NOW), done: () => undefined },
    )(turnScope(chat, "t-1"))("save_reading", reading, "read");
    expect(saved.ok).toBe(true);
    expect(
      rows(
        "SELECT copy_markdown FROM document_pages WHERE document_id=? AND position=1",
        document,
      ),
    ).toEqual([{ copy_markdown: copy }]);
    transcripts.readSteps({
      of: () =>
        new Map([
          [
            "t-1",
            ["save_reading", "sort_documents"].map((title, i) => ({
              id: title,
              position: i + 1,
              type: "step" as const,
              kind: "tool",
              title,
              detail: JSON.stringify(
                i === 0 ? reading : { document, drafts: [{ quote: copy }] },
              ),
              status: "done",
              text: null,
              createdAt: NOW,
              updatedAt: NOW,
            })),
          ],
        ]),
      details: () => undefined,
    });
    await transcripts.endTurn(chat, "t-1", { status: "completed" });
    const remove = deleting();
    const preview = await remove.preview("asha", document);
    await remove.remove("asha", document, preview?.version ?? "");
    const summary = JSON.stringify(
      rows("SELECT activity_summary FROM turns WHERE person_id='asha'"),
    );
    expect(summary).toContain("save_reading");
    expect(summary).not.toContain(copy);
    const steps = (await transcripts.page(chat)).entries.filter(
      (e) => e.kind === "activity",
    );
    expect(steps.map((e) => e.text)).toEqual([
      "save_reading",
      "sort_documents",
    ]);
    expect(JSON.stringify(steps)).not.toContain(copy);
  });

  it("requires a choice when saved results exist; keep preserves records and remove leaves records untouched until chat yes", async () => {
    store.db
      .exec(`UPDATE documents SET title='Private title',summary='Private summary' WHERE id='${AUG}';
    UPDATE document_pages SET copy_markdown='Private copy',copied_at='${NOW}',copy_version=1 WHERE document_id='${AUG}';
    UPDATE record_sources SET quote='Private words',bbox='[0,0,1,1]' WHERE document_id='${AUG}';
    INSERT INTO document_extracts (id,person_id,document_id,page,seq,copy_version,kind,fields,original,created_at) VALUES ('private','asha','${AUG}',1,1,1,'visit','{}','{}','${NOW}');`);
    const remover = deleting();
    const preview = await remover.preview("asha", AUG);
    expect(preview?.saved.map((r) => r.id)).toEqual([
      "res-a1",
      "res-a2",
      "res-a3",
      "res-a4",
    ]);

    const before = rows("SELECT * FROM documents");
    await expect(
      remover.remove("asha", AUG, preview?.version ?? ""),
    ).rejects.toBeInstanceOf(NoChoice);
    expect(rows("SELECT * FROM documents")).toEqual(before);
    expect(await there(originalPath(home, AUG_FILE))).toBe(true);

    // "remove" deletes the document file and notifies chat, without silently deleting records.
    await remover.remove("asha", AUG, preview?.version ?? "", "remove");
    expect(rows("SELECT deleted_at FROM documents WHERE id = ?", AUG)).toEqual([
      { deleted_at: NOW },
    ]);
    expect(await there(originalPath(home, AUG_FILE))).toBe(false);
    const kept = await recordViews(reader, () => new Date(NOW)).detail(
      "asha",
      "result",
      "res-a1",
    );
    expect(rows("SELECT title,summary FROM documents WHERE id=?", AUG)).toEqual(
      [{ title: null, summary: null }],
    );
    expect(
      rows(
        "SELECT copy_markdown FROM document_pages WHERE document_id=? AND copy_markdown IS NOT NULL",
        AUG,
      ),
    ).toEqual([]);
    expect(
      rows("SELECT id FROM document_extracts WHERE document_id=?", AUG),
    ).toEqual([]);
    expect(
      rows(
        "SELECT quote,bbox FROM record_sources WHERE document_id=? AND (quote IS NOT NULL OR bbox IS NOT NULL)",
        AUG,
      ),
    ).toEqual([]);
    expect(kept?.removed).toBe(false);
    expect(kept?.sources[0]).toMatchObject({ document: AUG, deleted: true });
    expect(
      rows("SELECT origin FROM chat_queue WHERE origin = 'rufi'"),
    ).toHaveLength(1);
    const note = (
      rows("SELECT text FROM chat_queue WHERE origin = 'rufi'") as {
        text: string;
      }[]
    )[0]?.text;
    expect(note).toContain("single atomic save_changes call");
    expect(note).not.toContain("each in a save_changes call of its own");

    // Verify a multi-page remove_source works in a single atomic save_changes call.
    store.db.exec(
      `INSERT INTO record_sources (person_id, kind, record_id, type, document_id, page)
       VALUES ('asha', 'result', 'res-a1', 'document_page', '${AUG}', 2)`,
    );
    await transcripts.addMessage(chat, {
      id: "msg-del-yes",
      kind: "message",
      text: "Yes, take both pages off res-a1",
      agentTurnId: "t-1",
    });
    const unlinked = await rufiCaller(
      reader,
      transcripts,
      () => undefined,
    )(turnScope(chat, "t-1"))(
      "save_changes",
      {
        changes: [
          {
            kind: "result",
            action: "remove_source",
            id: "res-a1",
            from: [
              { document: AUG, page: 1 },
              { document: AUG, page: 2 },
            ],
          },
        ],
      },
      "call-unlink-both",
    );
    expect(unlinked.ok).toBe(true);
    expect(
      rows(
        "SELECT page FROM record_sources WHERE record_id = 'res-a1' AND document_id = ? AND removed_by IS NULL",
        AUG,
      ),
    ).toEqual([]);
  });

  it("preserves shared file bytes when another person's document uses the hash", async () => {
    const mistake = await add("asha", "ravi-lipid-panel.pdf", "lipid.pdf");
    const remover = deleting();
    await remover.remove(
      "asha",
      mistake,
      (await remover.preview("asha", mistake))?.version ?? "",
    );

    expect(rows("SELECT id FROM files WHERE id = ?", RAVI_FILE)).toHaveLength(
      1,
    );
    expect(await there(originalPath(home, RAVI_FILE))).toBe(true);
    expect(
      (await pages(store, home, gate).page("ravi", "doc-ravi-jul", 1))?.ok,
    ).toBe(true);
    expect(
      await pages(store, home, gate).page("asha", mistake, 1),
    ).toBeUndefined();
  });

  it("refuses a stale preview version without modifying anything", async () => {
    const id = await add("asha", "ravi-lipid-panel.pdf", "lipid.pdf");
    const remover = deleting();
    const first = await remover.preview("asha", id);
    store.db.exec(
      `INSERT INTO record_sources (person_id, kind, record_id, type, document_id, page) VALUES ('asha', 'result', 'res-a7', 'document_page', '${id}', 1)`,
    );

    await expect(
      remover.remove("asha", id, first?.version ?? ""),
    ).rejects.toBeInstanceOf(StalePreview);
    expect(rows("SELECT deleted_at FROM documents WHERE id = ?", id)).toEqual([
      { deleted_at: null },
    ]);
  });

  it("sweepFiles removes orphaned originals and caches of a committed delete while preserving live files", async () => {
    store.db.exec(
      "UPDATE results SET removed = 1 WHERE document_id = 'doc-asha-aug'",
    );
    const heic = await add("asha", "sideways.heic", "sideways.heic");
    const [{ file_id: heicFile = "" } = {}] = rows(
      "SELECT file_id FROM document_pages WHERE document_id = ?",
      heic,
    ) as { file_id?: string }[];
    const service = pages(store, home, gate);
    await service.page("asha", AUG, 1);
    await service.page("ravi", "doc-ravi-jul", 1);
    await writeFile(join(home, "files", "notes.txt"), "not Rufi's");

    const stopping: FileGate = {
      ...fileGate(),
      exclusive: () => Promise.reject(new Error("Rufi stopped.")),
    };
    const remover = deleting({ gate: stopping });
    for (const document of [AUG, heic]) {
      await remover.remove(
        "asha",
        document,
        (await remover.preview("asha", document))?.version ?? "",
      );
    }
    expect(await there(originalPath(home, AUG_FILE))).toBe(true);

    await sweepFiles(store, home);

    for (const path of [
      originalPath(home, AUG_FILE),
      pagePath(home, AUG_FILE, 1),
      originalPath(home, heicFile),
      displayPath(home, heicFile),
    ]) {
      expect(await there(path)).toBe(false);
    }
    expect(await there(originalPath(home, RAVI_FILE))).toBe(true);
    expect(await there(pagePath(home, RAVI_FILE, 1))).toBe(true);
    expect((await readdir(join(home, "files"))).sort()).toEqual(
      [SEP_FILE, RAVI_FILE, "notes.txt"].sort(),
    );
  });
});
