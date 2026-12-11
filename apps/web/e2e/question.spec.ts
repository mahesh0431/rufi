// Rufi AI's open question (docs/adr/0036) on the real core: the ask tool swaps
// in the question panel, clicking an answer sends the quoted reply, and the
// chat box comes back with its draft.
import type { Page } from "@playwright/test";
import { NOTE } from "../../server/tests/fake-model.ts";
import { expect, FIRST_TURN_MS, test } from "./rufi.ts";

const log = (page: Page) => page.getByRole("log", { name: "Messages" });
const box = (page: Page) =>
  page.getByRole("textbox", { name: "Message to Rufi" });
const panelOf = (page: Page, key: string) =>
  page.getByRole("region", { name: `Rufi asks · ${key}` });
const quoteOf = (page: Page, key: string) =>
  log(page).getByRole("button", { name: key, exact: true });

test("Rufi AI asks with ask: the card takes the box's place, clicking an answer quotes it, and the box returns with its draft", async ({
  page,
  rufi,
}) => {
  await rufi.family();
  await rufi.start({
    scenario: {
      callsByText: {
        "Where can I get my scan": [
          {
            id: "call-ask",
            tool: "ask",
            arguments: {
              key: "Ultrasound clinic",
              details:
                "- City Clinic, Tue 20 Oct\n- Lakeside Clinic, Thu 22 Oct",
              question: "Which clinic suits you?",
              answers: [
                { label: "City Clinic" },
                {
                  label: "Lakeside Clinic",
                  description: "Closer to home",
                },
                { label: "Not now" },
              ],
            },
          },
        ],
      },
    },
  });
  await page.goto(rufi.link());
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Chat", exact: true })
    .click();
  await box(page).fill("Where can I get my scan? note first");
  await box(page).press("Enter");
  await box(page).fill("Also, my ferritin");

  const asked = panelOf(page, "Ultrasound clinic");
  await expect(asked).toContainText("Which clinic suits you?", {
    timeout: FIRST_TURN_MS,
  });
  await expect(asked).toContainText("Closer to home");
  await expect(box(page)).toHaveCount(0);
  await expect(asked).not.toContainText("Recommended");
  await expect(page.locator(".reply").last()).toContainText("ok:");
  await expect(page.locator(".reply", { hasText: NOTE })).toBeVisible();
  await expect(log(page)).not.toContainText("Which clinic suits you?");

  await asked.getByRole("button", { name: "Lakeside Clinic" }).click();
  await expect(asked).toHaveCount(0);
  await expect(quoteOf(page, "Ultrasound clinic")).toBeVisible();
  await expect(box(page)).toHaveValue("Also, my ferritin");
});
