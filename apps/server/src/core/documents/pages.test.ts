// Page rendering and get_documents: person scope + unsent-draft hiding
// (ADR 0006), and broken-page fault isolation.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { forAgent } from "../tools/tools.ts";
import { documents, type NewFile } from "./documents.ts";
import { pages, type PageView } from "./pages.ts";
import { addSent } from "../../../tests/sent.ts";
import {
  FONT,
  pageOf,
  pdfOf,
  pdfWithPages,
} from "../../../tests/fixtures/pdf.ts";

const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/documents");
const fixture = async (file: string): Promise<NewFile> => ({
  name: file,
  bytes: new Uint8Array(await readFile(join(FIXTURES, file))),
});

/** Two pages, the second one missing. */
const brokenPdf = (): NewFile => ({
  name: "broken.pdf",
  bytes: pdfOf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R 9 0 R] /Count 2 >>",
    FONT,
    ...pageOf("Fictional page one", 3, 5),
  ]),
});

let home: string;
let store: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-pages-"));
  store = openWritable(databasePath(home));
  store.db.exec(`INSERT INTO people (id, display_name) VALUES
    ('asha', 'Asha Fictional'), ('ravi', 'Ravi Fictional')`);
  return () => {
    store.close();
  };
});

const add = async (personId: string, ...files: NewFile[]) =>
  (await addSent(documents(store, home), store, personId, files, false)).added;

const ok = (view: PageView | undefined) => {
  if (!view?.ok) throw new Error(`not a page: ${JSON.stringify(view)}`);
  return view;
};

describe("document pages", () => {
  it("enforces person scope and hides unsent chat-box drafts from the AI", async () => {
    const [id = ""] = await add("asha", await fixture("ravi-lipid-panel.pdf"));
    const {
      added: [unsent = ""],
    } = await documents(store, home).add(
      "asha",
      [await fixture("sunrise-labs-august.pdf")],
      true,
    );

    const service = pages(store, home);
    expect(await service.page("ravi", id, 1)).toBeUndefined();
    expect(await service.count("ravi", id)).toBe(0);

    const call = async (personId: string, input: unknown) => {
      const answer = await forAgent(
        () => ({ store, pages: service, personId }),
        () => undefined,
      ).call("get_documents", input);
      return {
        ...answer,
        body: JSON.parse(answer.text) as Record<string, unknown>,
      };
    };

    expect(
      (
        (await call("asha", {})).body["result"] as {
          documents: { id: string }[];
        }
      ).documents.map((d) => d.id),
    ).toEqual([id]);
    for (const [person, input] of [
      ["ravi", { document: id }],
      ["ravi", { document: id, page: 1 }],
      ["asha", { document: unsent }],
      ["asha", { document: unsent, page: 1 }],
    ] as const) {
      const refused = await call(person, input);
      expect(refused.ok).toBe(false);
      expect(refused.images).toBeUndefined();
    }
  });

  it("returns couldnt_prepare for a broken PDF page while valid pages still render", async () => {
    const [id = ""] = await add("asha", brokenPdf());
    const service = pages(store, home);
    expect(ok(await service.page("asha", id, 1)).text).toBe(
      "Fictional page one",
    );
    expect(await service.page("asha", id, 2)).toEqual({
      position: 2,
      pages: 2,
      fileName: "broken.pdf",
      ok: false,
      reason: "couldnt_prepare",
    });
  });

  it("gives each part of a split upload its own pages, and an old step the page it named", async () => {
    const lines = ["one", "two", "three", "four"].map(
      (word) => `Fictional page ${word}`,
    );
    const [first = ""] = await add("asha", {
      name: "both.pdf",
      bytes: pdfWithPages(lines),
    });
    store.db.exec(`
      INSERT INTO documents (id, person_id, added_at, added_from, sent_at, from_document)
        SELECT 'second', person_id, added_at, added_from, sent_at, id FROM documents WHERE id = '${first}';
      UPDATE document_pages SET document_id = 'second' WHERE position > 2;`);
    const service = pages(store, home);
    for (const [document, position, line] of [
      [first, 1, lines[0]],
      [first, 2, lines[1]],
      ["second", 3, lines[2]],
      ["second", 4, lines[3]],
    ] as const) {
      expect(await service.holder("asha", document, position)).toEqual({
        document,
      });
      const page = ok(await service.page("asha", document, position));
      expect(page).toMatchObject({ position, pages: 2, text: line });
    }
    // The second part has no page 1 of its own: only the upload does, which a
    // step from before the split names.
    expect(await service.page("asha", "second", 1)).toBeUndefined();
    expect(await service.holder("asha", "second", 1)).toEqual({
      document: first,
    });
    expect(await service.holder("ravi", "second", 3)).toBeUndefined();
  });
});
