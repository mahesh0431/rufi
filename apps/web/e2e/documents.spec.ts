// The Documents page on the real core: selecting and sending a PDF lists it,
// opens its document page, and opens the original preview dialog.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
  databasePath,
  openWritable,
} from "../../server/src/core/store/database.ts";
import { pdfWithPages } from "../../server/tests/fixtures/pdf.ts";
import {
  expect,
  FILE_WORK_MS,
  FIRST_TURN_MS,
  type Rufi,
  test,
} from "./rufi.ts";

const FIXTURES = join(
  import.meta.dirname,
  "../../server/tests/fixtures/documents",
);

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    const refused: string[] = [];
    Object.assign(globalThis, { refused });
    (globalThis as unknown as EventTarget).addEventListener(
      "securitypolicyviolation",
      (event) => {
        const { violatedDirective, blockedURI } = event as Event & {
          violatedDirective: string;
          blockedURI: string;
        };
        refused.push(`${violatedDirective} ${blockedURI}`);
      },
    );
  });
});
test.afterEach(async ({ page }) => {
  expect(
    await page.evaluate(
      () => (globalThis as unknown as { refused: string[] }).refused,
    ),
  ).toEqual([]);
});

const chat = (page: Page) => page.getByRole("region", { name: "Chat" });
const rows = (page: Page) =>
  page.getByRole("main").getByRole("region").getByRole("listitem");

test("adding and sending a PDF lists it in Documents and opens its document page and original viewer", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    `DELETE FROM record_sources; DELETE FROM results;
     DELETE FROM document_pages; DELETE FROM documents;`,
  );
  await rufi.start();
  await page.goto(rufi.link());
  await page
    .getByRole("complementary")
    .getByRole("link", { name: /^Documents/ })
    .click();
  await expect(page.getByText("No documents yet")).toBeVisible();

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add…" }).first().click();
  const picked = await chooser;
  await picked.setFiles([
    {
      name: "lipid.pdf",
      mimeType: "application/pdf",
      buffer: await readFile(join(FIXTURES, "ravi-lipid-panel.pdf")),
    },
  ]);
  await expect(
    chat(page)
      .locator("form")
      .getByRole("list", { name: "Added to this message" })
      .getByRole("listitem"),
  ).toHaveText(["lipid.pdf"], { timeout: FILE_WORK_MS });

  await chat(page).getByRole("button", { name: "Send" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).filter({ hasText: "lipid.pdf" })).toContainText(
    "1 page",
  );

  await rows(page).getByRole("link", { name: "lipid.pdf" }).click();
  await page.getByRole("button", { name: "View original" }).click();
  const popup = page.getByRole("dialog", { name: /lipid\.pdf/ });
  await expect(popup).toContainText("PDF · 1 page");
  const copy = popup.getByRole("link", { name: "Save a copy" });
  await expect(copy).toHaveAttribute("href", /^blob:/);
  await expect(copy).toHaveAttribute("download", "lipid.pdf");
});

test("each document of a split upload opens on its own first page, image and labels alike", async ({
  page,
  rufi,
}) => {
  const bytes = pdfWithPages(["one", "two", "three", "four"]);
  const file = createHash("sha256").update(bytes).digest("hex");
  const at = "2026-10-04T09:00:00Z";
  await rufi.family(`
    INSERT INTO files (id, size, media_type, created_at)
      VALUES ('${file}', ${String(bytes.length)}, 'application/pdf', '${at}');
    INSERT INTO documents (id, person_id, added_at, added_from, sent_at, packet_id) VALUES
      ('part-1', 'asha', '${at}', 'documents_page', '${at}', 'part-1'),
      ('part-2', 'asha', '${at}', 'documents_page', '${at}', 'part-1');
    INSERT INTO document_pages (person_id, document_id, position, file_id, page_in_file, file_name) VALUES
      ('asha', 'part-1', 1, '${file}', 1, 'both.pdf'),
      ('asha', 'part-1', 2, '${file}', 2, 'both.pdf'),
      ('asha', 'part-2', 3, '${file}', 3, 'both.pdf'),
      ('asha', 'part-2', 4, '${file}', 4, 'both.pdf');
    INSERT INTO record_sources (person_id, kind, record_id, type, document_id, page)
      VALUES ('asha', 'medicine_use', 'med-a1', 'document_page', 'part-2', 4);`);
  await writeFile(join(rufi.home, "files", file), bytes);
  await rufi.start();
  const asked: string[] = [];
  page.on("request", (request) => {
    const image = /documents\/(part-\d)\/pages\/(\d+)/.exec(request.url());
    if (image) asked.push(`${String(image[1])} ${String(image[2])}`);
  });
  await page.goto(rufi.link());
  const view = page.getByRole("region", { name: "Page", exact: true });
  const shows = async (words: string, position: number, alt: string) => {
    await expect(view).toContainText(
      `${words} (page ${String(position)} of 4 in the file)`,
    );
    await expect(
      view.getByRole("group", { name: `Page ${String(position)}` }),
    ).toBeVisible();
    await expect(view.getByRole("img", { name: alt })).toBeVisible({
      timeout: FILE_WORK_MS,
    });
  };
  const open = (id: string) =>
    page.goto(`${new URL(page.url()).origin}/people/asha/documents/${id}`);

  await open("part-2");
  await shows("Page 1 of 2", 3, "Page 1 of 2");
  await view.getByRole("button", { name: "Next page" }).click();
  await shows("Page 2 of 2", 4, "Page 2 of 2");
  expect(new Set(asked)).toEqual(new Set(["part-2 3", "part-2 4"]));

  // A record's source opens on the page it cites.
  await page.goto(
    `${new URL(page.url()).origin}/people/asha/record/medicine_use?open=med-a1`,
  );
  await page
    .getByRole("region", { name: "Proof" })
    .getByRole("link", { name: "both.pdf · p4" })
    .click();
  await shows("Page 2 of 2", 4, "Page 2 of 2");

  await open("part-1");
  await shows("Page 1 of 2", 1, "Page 1 of 2");
  await view.getByRole("button", { name: "Next page" }).click();
  await shows("Page 2 of 2", 2, "Page 2 of 2");
});

const signedIn = async (page: Page, rufi: Rufi) => {
  await page.goto(rufi.link());
  await expect(page.getByRole("complementary")).toBeVisible();
};

const PAPER_AT = "2026-10-04T09:00:00Z";
/** Asha's document `id`, read and sorted: pages 3 to 5 of a file of 5. */
async function paper(
  rufi: Rufi,
  { id, kind, more = "" }: { id: string; kind: string; more?: string },
) {
  const bytes = pdfWithPages(["one", "two", "three", "four", "five"]);
  const file = createHash("sha256").update(bytes).digest("hex");
  await rufi.family(`
    INSERT INTO files (id, size, media_type, created_at)
      VALUES ('${file}', ${String(bytes.length)}, 'application/pdf', '${PAPER_AT}');
    INSERT INTO documents (id, person_id, added_at, added_from, sent_at, packet_id, title, kind, extraction_state, version) VALUES
      ('add', 'asha', '${PAPER_AT}', 'documents_page', '${PAPER_AT}', 'add', 'Lab report', 'lab_report', 'sorted', 1),
      ('${id}', 'asha', '${PAPER_AT}', 'documents_page', '${PAPER_AT}', 'add', 'Clinic letter', '${kind}', 'sorted', 1);
    INSERT INTO document_pages (person_id, document_id, position, file_id, page_in_file, file_name, state, copy_markdown, copy_version, copied_at, sorted_at) VALUES
      ${[1, 2, 3, 4, 5]
        .map(
          (page) =>
            `('asha', '${page < 3 ? "add" : id}', ${String(page)}, '${file}', ${String(page)}, 'pile.pdf', 'read', 'Words of page ${String(page)}', 1, '${PAPER_AT}', '${PAPER_AT}')`,
        )
        .join(",\n      ")};
    ${more}`);
  await writeFile(join(rufi.home, "files", file), bytes);
}

test("a document cited in the chat opens on its page beside it: the sidebar makes room, and comes back with what was being typed kept", async ({
  page,
  rufi,
}) => {
  const bytes = pdfWithPages(["one", "two"]);
  const file = createHash("sha256").update(bytes).digest("hex");
  const at = "2026-10-04T09:00:00Z";
  await rufi.family(`
    INSERT INTO files (id, size, media_type, created_at)
      VALUES ('${file}', ${String(bytes.length)}, 'application/pdf', '${at}');
    INSERT INTO documents (id, person_id, added_at, added_from, sent_at, packet_id, title)
      VALUES ('cited', 'asha', '${at}', 'documents_page', '${at}', 'cited', 'Clinic letter');
    INSERT INTO document_pages (person_id, document_id, position, file_id, page_in_file, file_name) VALUES
      ('asha', 'cited', 1, '${file}', 1, 'letter.pdf'),
      ('asha', 'cited', 2, '${file}', 2, 'letter.pdf');`);
  await writeFile(join(rufi.home, "files", file), bytes);
  await rufi.start();
  await page.goto(rufi.link());
  const sidebar = page.getByRole("complementary").filter({ hasText: "Focus" });
  await sidebar.getByRole("link", { name: "Rufi", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await box.fill("[the letter](rufi:/documents/cited?page=2)");
  await box.press("Enter");
  const chip = page.getByRole("button", { name: "Clinic letter · p2" });
  await expect(chip).toBeVisible({ timeout: FIRST_TURN_MS });
  await box.fill("What about");

  const source = page.getByRole("complementary", { name: "Source" });
  for (const close of ["Escape", "Close"]) {
    await chip.click();
    await expect(source.getByRole("img", { name: "Page 2 of 2" })).toBeVisible({
      timeout: FILE_WORK_MS,
    });
    // Two panes, never three.
    await expect(sidebar).not.toBeInViewport();
    if (close === "Escape") await page.keyboard.press("Escape");
    else await source.getByRole("button", { name: "Close" }).click();
    await expect(source).toHaveCount(0);
    await expect(sidebar).toBeInViewport();
    await expect(box).toHaveValue("What about");
  }
});

test("pressing the same citation again goes back to its page, and a page that isn't there is said", async ({
  page,
  rufi,
}) => {
  await paper(rufi, { id: "cited", kind: "letter" });
  await rufi.start();
  await page.goto(rufi.link());
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await box.fill(
    "[one](rufi:/documents/cited?page=4) [two](rufi:/documents/cited?page=9)",
  );
  await box.press("Enter");
  const chip = page.getByRole("button", { name: "Clinic letter · p4" });
  await expect(chip).toBeVisible({ timeout: FIRST_TURN_MS });
  const source = page.getByRole("complementary", { name: "Source" });
  const shows = (position: number) =>
    expect(
      source.getByRole("group", { name: `Page ${String(position)}` }),
    ).toBeVisible({ timeout: FILE_WORK_MS });

  await chip.click();
  await shows(4);
  await source.getByRole("button", { name: "Next page" }).click();
  await shows(5);
  await chip.click();
  await shows(4);
  await expect(source.getByRole("link", { name: "Open" })).toHaveAttribute(
    "href",
    /page=4/,
  );
  const missing = source.getByText("isn't in this document");
  await expect(missing).toHaveCount(0);

  await page.getByRole("button", { name: "Clinic letter · p9" }).click();
  await expect(missing).toHaveText("Page 9 isn't in this document.");
});

const result = (
  document: string,
  id: string,
  value: string,
  unsure: string,
) => {
  const fields = `{"test_name":"${id}","value_text":"${value}","unit":"mmHg"}`;
  return `INSERT INTO document_extracts (id, person_id, document_id, page, seq, copy_version, kind, fields, original, unsure, created_at)
    VALUES ('${id}', 'asha', '${document}', 3, 1, 1, 'result', '${fields}', '${fields}', '${unsure}', '${PAPER_AT}');`;
};

test("a prescription with a blood pressure keeps its words, before the reading is decided and after", async ({
  page,
  rufi,
}) => {
  await paper(rufi, {
    id: "rx",
    kind: "prescription",
    more: result("rx", "Blood pressure", "134/84", "[]"),
  });
  await rufi.start();
  await signedIn(page, rufi);
  const open = () =>
    page.goto(`${new URL(page.url()).origin}/people/asha/documents/rx`);
  const says = page.getByRole("region", { name: "What it says" });
  await open();
  await expect(
    says.getByRole("listitem", { name: "Blood pressure" }),
  ).toContainText("134/84");
  await expect(says.getByText("Words of page 5")).toBeVisible();

  const store = openWritable(databasePath(rufi.home));
  store.db.exec(
    "UPDATE document_extracts SET status = 'dismissed', dismissed_by = 'c' WHERE id = 'Blood pressure'",
  );
  store.close();
  await open();
  await expect(says.getByRole("region", { name: "Set aside" })).toBeVisible();
  await expect(says.getByText("Words of page 5")).toBeVisible();
});

test("a value to check follows a fix made in another window, and never over what is being typed", async ({
  page,
  context,
  rufi,
}) => {
  await paper(rufi, {
    id: "labs",
    kind: "lab_report",
    more: result("labs", "LDL", "98", '["The last digit is faint."]'),
  });
  await rufi.start();
  const other = await context.newPage();
  const value = (on: Page) => on.getByRole("textbox", { name: "LDL value" });
  const save = (on: Page) => on.getByRole("button", { name: "Save fix" });
  for (const each of [page, other]) {
    await signedIn(each, rufi);
    await each.goto(`${new URL(each.url()).origin}/people/asha/documents/labs`);
    await expect(value(each)).toHaveValue("98");
  }
  await value(other).fill("93");
  await save(other).click();
  await expect(value(page)).toHaveValue("93");
  await expect(save(page)).toBeDisabled();

  await value(page).fill("95");
  await value(other).fill("96");
  await save(other).click();
  await expect(save(other)).toBeDisabled();
  await expect(value(page)).toHaveValue("95");
  await save(page).click();
  await expect(page.getByRole("alert")).toContainText("changed in another tab");
  await expect(value(page)).toHaveValue("95");
});

test("Replace photo puts nothing in the message until the new photo is in", async ({
  page,
  rufi,
}) => {
  const words = "This photo replaces the one that couldn't be read.";
  await rufi.family(`
    UPDATE document_pages SET state = 'unreadable', state_why = 'Glare covers the writing.'
      WHERE person_id = 'asha' AND document_id = 'doc-asha-sep';
    UPDATE documents SET title = 'Referral', kind = 'referral', extraction_state = 'failed'
      WHERE id = 'doc-asha-sep';`);
  await rufi.start();
  await page.goto(rufi.link());
  await page
    .getByRole("complementary")
    .getByRole("link", { name: /^Documents/ })
    .click();
  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  const chips = chat(page)
    .locator("form")
    .getByRole("list", { name: "Added to this message" })
    .getByRole("listitem");
  const log = page.getByRole("log", { name: "Messages" });
  const photo = await readFile(join(FIXTURES, "thyroid-recheck.jpg"));
  const replace = async (name: string, buffer: Buffer) => {
    const chooser = page.waitForEvent("filechooser");
    await page
      .getByRole("listitem")
      .filter({ hasText: "Referral" })
      .getByRole("button", { name: "Replace photo" })
      .click();
    await (await chooser).setFiles([{ name, mimeType: "image/jpeg", buffer }]);
  };

  // A file Rufi can't take leaves nothing behind.
  await replace("broken.jpg", Buffer.from("not a photo"));
  await expect(chat(page).getByRole("alert")).toBeVisible({
    timeout: FILE_WORK_MS,
  });
  await expect(box).toHaveValue("");
  await expect(chips).toHaveCount(0);
  await page.keyboard.press("Escape");

  // While the photo is on its way, Send takes only what the person wrote,
  // and a message being sent when it arrives doesn't lose it.
  const held = () => {
    let letGo: () => void = () => undefined;
    const until = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    return { until, letGo };
  };
  const upload = held();
  const send = held();
  await page.route("**/api/people/asha/documents", async (route) => {
    if (route.request().method() === "POST") await upload.until;
    await route.continue();
  });
  await page.route("**/messages", async (route) => {
    if (route.request().method() === "POST") await send.until;
    await route.continue();
  });
  await page.getByRole("button", { name: /^Open the chat/ }).click();
  await box.fill("Good morning");
  await page.keyboard.press("Escape");
  // The same photo, a byte longer: another file.
  await replace("clearer.jpg", Buffer.concat([photo, Buffer.from([0])]));
  await expect(chat(page).getByText("Adding clearer.jpg…")).toBeVisible();
  await expect(box).toHaveValue("Good morning");
  await expect(chips).toHaveCount(0);
  await box.press("Enter");
  const added = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/api/people/asha/documents"),
  );
  upload.letGo();
  await added;
  await expect(chips).toHaveCount(0);
  send.letGo();

  await expect(box).toHaveValue(words, { timeout: FIRST_TURN_MS });
  await expect(chips).toHaveText(["thyroid recheck.jpg", "clearer.jpg"]);
  await expect(log).toContainText("Good morning");
  await expect(log).not.toContainText(words);
});
