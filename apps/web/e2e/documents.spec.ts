// The Documents page on the real core: selecting and sending a PDF lists it,
// opens its document page, and opens the original preview dialog.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, FILE_WORK_MS, test } from "./rufi.ts";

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
  page.getByRole("row").filter({ hasNot: page.getByRole("columnheader") });

test("adding and sending a PDF lists it in Documents and opens its document page and original viewer", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    `DELETE FROM record_sources; DELETE FROM results; DELETE FROM reports;
     DELETE FROM document_pages; DELETE FROM documents;`,
  );
  await rufi.start();
  await page.goto(rufi.link());
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "My Health", exact: true })
    .click();
  await page
    .getByRole("main")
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

  await page.getByRole("link", { name: "lipid.pdf" }).click();
  await page.getByRole("button", { name: "View original" }).click();
  const popup = page.getByRole("dialog", { name: /lipid\.pdf/ });
  await expect(popup).toContainText("PDF · 1 page");
  const copy = popup.getByRole("link", { name: "Save a copy" });
  await expect(copy).toHaveAttribute("href", /^blob:/);
  await expect(copy).toHaveAttribute("download", "lipid.pdf");
});
