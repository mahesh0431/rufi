import { expect, FIRST_TURN_MS, test } from "./rufi.ts";

test("Focus shows a calm empty line instead of onboarding when clinical records exist and nothing is waiting today", async ({
  page,
  rufi,
}) => {
  await rufi.family(`
    UPDATE follow_ups SET status = 'done' WHERE person_id = 'asha';
    UPDATE medicine_uses SET status = 'stopped', times = NULL WHERE person_id = 'asha';
    UPDATE documents SET deleted_at = '2026-10-05T00:00:00Z' WHERE person_id = 'asha';
  `);
  await rufi.start();
  await page.goto(rufi.link());

  await expect(
    page.getByRole("heading", { name: "Focus", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Nothing waiting today")).toBeVisible();
  await expect(page.getByRole("region", { name: "Get started" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("region", { name: "Recent saves" })).toHaveCount(
    0,
  );
});

test("a native proposal can be cancelled, applied and undone while another Focus is open", async ({
  page,
  rufi,
  context,
}) => {
  await rufi.family();
  const proposal = (id: string) => ({
    id,
    tool: "propose_home",
    arguments: {
      base_revision: 0,
      blocks: [{ kind: "signal", metric: "weight", size: "wide" }],
    },
  });
  await rufi.start({
    scenario: {
      callsByText: {
        "Show weight": [proposal("preview")],
        "Try again": [proposal("again")],
      },
    },
  });
  const focus = await context.newPage();
  await focus.goto(rufi.link());
  await page.goto(rufi.link());
  await expect(
    page.getByRole("button", { name: /Customize|Add block/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Ask Rufi", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await expect(box).toHaveValue("Customize my Focus");
  await expect(box).toBeFocused();
  const card = page
    .getByRole("region", { name: "Focus layout preview" })
    .last();
  await box.fill("Show weight");
  await box.press("Enter");
  await expect(card).toContainText("Weight", { timeout: FIRST_TURN_MS });
  await expect(card).toContainText("Added");
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(card).toContainText("Cancelled");
  await box.fill("Try again");
  await box.press("Enter");
  await card
    .getByRole("button", { name: "Apply" })
    .click({ timeout: FIRST_TURN_MS });
  await expect(card).toContainText("Applied");
  const weight = focus.getByRole("link", { name: /Weight/ });
  await expect(weight).toBeVisible();
  await focus.reload();
  await expect(weight).toContainText("No data today");
  await page.reload();
  await card.getByRole("button", { name: "Undo" }).click();
  await expect(weight).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(0);
});
