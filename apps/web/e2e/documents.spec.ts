// The Documents page on the real core: selecting and sending a PDF lists it,
// opens its document page, and opens the original preview dialog.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { pdfWithPages } from "../../server/tests/fixtures/pdf.ts";
import { expect, FILE_WORK_MS, FIRST_TURN_MS, test } from "./rufi.ts";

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
