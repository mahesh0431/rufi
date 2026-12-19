// The health record on the real core: Lab results by section, opening a Test
// page (trend and values), and a chat save updating Overview and Lab results.
import type { Page } from "@playwright/test";
import { expect, FIRST_TURN_MS, test } from "./rufi.ts";

const sidebar = (page: Page) => page.getByRole("complementary");
const chat = (page: Page) => page.getByRole("region", { name: "Chat" });

test("Lab results render by section, a Test page shows its trend and values, and a chat save updates Overview and Lab results", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    `INSERT INTO tests (id, person_id, name, section, unit) VALUES ('tst-ferritin', 'asha', 'Ferritin', 'Iron', 'µg/L');
     INSERT INTO results (id, person_id, report_id, category, test_name, value_text, value_number, unit, reference_range, flag_text, measured_at, entered_at, test_id, test_number) VALUES
       ('fer-1', 'asha', NULL, 'lab', 'Ferritin', '31', 31, 'µg/L', '30 - 400', NULL, '2025-10-12', '2026-10-01T10:00:00Z', 'tst-ferritin', 31),
       ('fer-2', 'asha', 'rep-asha-sep', 'lab', 'Ferritin', '18', 18, 'µg/L', '30 - 400', 'Low', '2026-03-04', '2026-10-01T10:00:00Z', 'tst-ferritin', 18);`,
  );
  await rufi.start({
    scenario: {
      calls: [
        {
          tool: "save_changes",
          arguments: {
            changes: [{ kind: "result", action: "remove", id: "res-a3" }],
          },
        },
      ],
    },
  });
  await page.goto(rufi.link());
  await sidebar(page)
    .getByRole("link", { name: "My Health", exact: true })
    .click();
  await expect(
    page.getByRole("main").getByRole("link", { name: /^Labs 8/ }),
  ).toBeVisible();

  await page
    .getByRole("main")
    .getByRole("link", { name: /^Labs 8/ })
    .click();
  await expect(page.getByRole("main").locator("section > h2")).toHaveText([
    "Inflammation",
    "Iron",
    "Sugar",
    "Thyroid",
    "Vitamins",
    "Other tests",
  ]);
  await expect(
    page.getByRole("link", { name: "CRP", exact: true }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Ferritin", exact: true }).click();
  await expect(page).toHaveURL(/\/people\/asha\/tests\/tst-ferritin$/);
  await expect(page.getByRole("heading", { level: 2 })).toContainText(
    "Ferritin",
  );
  await expect(
    page.getByRole("img", { name: /^Ferritin \(µg\/L\) over time:/ }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "2 values" })).toContainText(
    "18 µg/L",
  );

  // Save a removal from chat and verify Focus, My Health, and Labs reflect it.
  await sidebar(page).getByRole("link", { name: "Focus", exact: true }).click();
  await chat(page).getByRole("button", { name: "Open the chat" }).click();
  const box = chat(page).getByRole("textbox", { name: "Message to Rufi" });
  await box.fill("Remove the CRP result");
  await box.press("Enter");
  await expect(chat(page).locator(".receipt")).toContainText("CRP", {
    timeout: FIRST_TURN_MS,
  });
  await page.keyboard.press("Escape");

  await expect(
    page.getByRole("region", { name: "Recent saves" }),
  ).toContainText("Removed result CRP");

  await sidebar(page)
    .getByRole("link", { name: "My Health", exact: true })
    .click();
  await expect(
    page.getByRole("main").getByRole("link", { name: /^Labs 7/ }),
  ).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("link", { name: /^Labs 7/ })
    .click();
  await expect(
    page.getByRole("link", { name: "CRP", exact: true }),
  ).toHaveCount(0);
});
