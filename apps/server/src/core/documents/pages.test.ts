// Page rendering and get_documents: person scope + unsent-draft hiding
// (ADR 0006), and broken-page fault isolation.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import type { ToolContext } from "../tools/registry.ts";
import { forAgent } from "../tools/tools.ts";
import { documents, type NewFile } from "./documents.ts";
import { pages, type PageView } from "./pages.ts";
import { addSent } from "../../../tests/sent.ts";

const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/documents");
const fixture = async (file: string): Promise<NewFile> => ({
  name: file,
  bytes: new Uint8Array(await readFile(join(FIXTURES, file))),
});

function brokenPdf(): NewFile {
  const content = "BT /F1 12 Tf 40 800 Td (Fictional page one) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 9 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`,
  ];
  let text = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(text.length);
    text += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  }
  const xref = text.length;
  text += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${offsets
    .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return { name: "broken.pdf", bytes: new TextEncoder().encode(text) };
}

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
        () => ({ store, pages: service, personId }) as ToolContext,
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
});
