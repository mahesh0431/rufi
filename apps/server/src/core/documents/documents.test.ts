// Adding and serving documents: person/document/traversal file-serving guard,
// verbatim content-addressed storage with per-person dedup, and atomic bad-file
// refusal with no orphan files.
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { beforeEach, describe, expect, it } from "vitest";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import {
  documents,
  documentStatus,
  NotADocument,
  type NewFile,
} from "./documents.ts";
import { filesPath } from "./originals.ts";
import { addSent } from "../../../tests/sent.ts";

const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/documents");
const fixture = async (file: string, name = file): Promise<NewFile> => ({
  name,
  bytes: new Uint8Array(await readFile(join(FIXTURES, file))),
});

const photo = async (name: string, shade: string): Promise<NewFile> => {
  const canvas = createCanvas(30, 40);
  const context = canvas.getContext("2d");
  context.fillStyle = shade;
  context.fillRect(0, 0, 30, 40);
  return { name, bytes: new Uint8Array(await canvas.encode("png")) };
};

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-documents-"));
  store = openWritable(databasePath(home));
  store.db.exec(`INSERT INTO people (id, display_name) VALUES
    ('asha', 'Asha Fictional'), ('ravi', 'Ravi Fictional')`);
  return () => {
    store.close();
  };
});

describe("documents", () => {
  it("stores originals verbatim and deduplicates per person, not across people", async () => {
    const docs = documents(store, home);
    const pdf = await fixture("sunrise-labs-august.pdf", "Sunrise August.pdf");
    const first = await addSent(docs, store, "asha", [pdf]);
    const fileId = (await docs.list("asha"))[0]?.files[0]?.id ?? "";
    expect(await readFile(join(filesPath(home), fileId))).toEqual(
      Buffer.from(pdf.bytes),
    );

    const dup = await addSent(docs, store, "asha", [
      await fixture("sunrise-labs-august.pdf", "renamed.pdf"),
    ]);
    expect(dup.added).toEqual([]);
    expect(dup.already).toEqual([
      { name: "renamed.pdf", documentId: first.added[0] },
    ]);

    await addSent(docs, store, "ravi", [pdf]);
    expect(await docs.list("ravi")).toHaveLength(1);
    expect(await docs.list("asha")).toHaveLength(1);
  });

  it.each([
    [
      "a text file",
      { name: "notes.pdf", bytes: new TextEncoder().encode("Fictional notes") },
      "not_accepted",
    ],
    ["a PDF with a password", "locked.pdf", "locked"],
    [
      "a broken PDF",
      {
        name: "cut.pdf",
        bytes: new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<"),
      },
      "broken",
    ],
  ] as const)(
    "refuses %s atomically, leaving no orphan files",
    async (_what, refused, reason) => {
      const docs = documents(store, home);
      const file =
        typeof refused === "string" ? await fixture(refused) : refused;
      const adding = docs.add(
        "asha",
        [await fixture("sideways.heic"), file],
        true,
      );

      await expect(adding).rejects.toThrow(NotADocument);
      await expect(adding).rejects.toMatchObject({ file: file.name, reason });
      expect(await docs.list("asha")).toEqual([]);
      expect(
        (await readdir(home)).filter((name) => !name.startsWith("rufi.sqlite")),
      ).toEqual([]);
    },
  );

  it("enforces person and document ownership on file serving and rejects path traversal", async () => {
    const docs = documents(store, home);
    const { added } = await addSent(
      docs,
      store,
      "asha",
      [await fixture("thyroid-recheck.jpg")],
      true,
    );
    const other = await addSent(
      docs,
      store,
      "asha",
      [await photo("other.png", "#111111")],
      true,
    );
    const [, document] = await docs.list("asha");
    const id = document?.files[0]?.id ?? "";

    expect(await docs.file("asha", added[0] ?? "", id, false)).toEqual({
      path: join(filesPath(home), id),
      mediaType: "image/jpeg",
    });
    expect(await docs.file("ravi", added[0] ?? "", id, false)).toBeUndefined();
    expect(
      await docs.file("asha", other.added[0] ?? "", id, false),
    ).toBeUndefined();
    expect(
      await docs.file("asha", added[0] ?? "", "../rufi.sqlite", false),
    ).toBeUndefined();
  });

  it("returns server-computed statusLabel and canRetry in list()", async () => {
    const docs = documents(store, home);
    await addSent(docs, store, "asha", [await fixture("thyroid-recheck.jpg")]);
    const [document] = await docs.list("asha");
    expect(document?.status).toBe("not_read");
    expect(document?.statusLabel).toBe("Not read yet");
    expect(document?.canRetry).toBe(true);
  });
});

describe("documentStatus", () => {
  const reading = (
    over: Partial<
      NonNullable<Parameters<typeof documentStatus>[0]["reading"]>
    > = {},
  ) => ({
    saved: 2,
    of: 2,
    results: 0,
    toCheck: 0,
    hasPending: false,
    itemsSaved: 0,
    itemsSetAside: 0,
    canRetry: false,
    error: null,
    ...over,
  });

  it.each([
    [
      "active reader at work",
      {
        status: "reading" as const,
        reader: "agent-1",
        notSorted: false,
        reading: reading({ saved: 0, of: 2, canRetry: true }),
      },
      { statusLabel: "Reading", canRetry: false },
    ],
    [
      "older reading in progress",
      {
        status: "reading" as const,
        reader: null,
        notSorted: false,
        reading: reading({ saved: 1, of: 3 }),
      },
      { statusLabel: "Reading · read 1 of 3", canRetry: false },
    ],
    [
      "not read yet",
      {
        status: "not_read" as const,
        reader: null,
        notSorted: false,
        reading: null,
      },
      { statusLabel: "Not read yet", canRetry: true },
    ],
    [
      "not sorted yet",
      {
        status: "done" as const,
        reader: null,
        notSorted: true,
        reading: reading({ canRetry: false }),
      },
      { statusLabel: "Not sorted yet", canRetry: false },
    ],
    [
      "pending current results (singular)",
      {
        status: "done" as const,
        reader: null,
        notSorted: false,
        reading: reading({ hasPending: true, results: 1 }),
      },
      { statusLabel: "Not saved · 1 result", canRetry: false },
    ],
    [
      "pending earlier-only results",
      {
        status: "done" as const,
        reader: null,
        notSorted: false,
        reading: reading({ hasPending: true, results: 0, canRetry: true }),
      },
      { statusLabel: "Not saved", canRetry: true },
    ],
    [
      "done with retryable pages and no pending items",
      {
        status: "done" as const,
        reader: null,
        notSorted: false,
        reading: reading({ canRetry: true }),
      },
      { statusLabel: "To check", canRetry: true },
    ],
    [
      "saved items",
      {
        status: "done" as const,
        reader: null,
        notSorted: false,
        reading: reading({ itemsSaved: 3 }),
      },
      { statusLabel: "Saved · 3 results", canRetry: false },
    ],
    [
      "set aside items",
      {
        status: "done" as const,
        reader: null,
        notSorted: false,
        reading: reading({ itemsSetAside: 1 }),
      },
      { statusLabel: "Set aside · 1 result", canRetry: false },
    ],
    [
      "nothing to save",
      {
        status: "done" as const,
        reader: null,
        notSorted: false,
        reading: reading(),
      },
      { statusLabel: "Nothing to save", canRetry: false },
    ],
  ])("derives label and canRetry for %s", (_name, input, expected) => {
    expect(documentStatus(input)).toEqual(expected);
  });
});
