import { expect, FIRST_TURN_MS, test } from "./rufi.ts";

test("editing includes conditional tiles and keeps the saved order, size and undo across reload", async ({
  page,
  rufi,
}) => {
  await rufi.family();
  await rufi.start();
  await page.goto(rufi.link());
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Customize").click();
  await button("Add block").click();
  await page.getByRole("menuitem", { name: "Weight", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Weight" });
  await row.getByRole("button", { name: "Move up" }).click();
  await row.getByRole("button", { name: "Make wide" }).click();
  await expect(button("Undo")).toBeEnabled();
  await page.reload();
  await expect(page.getByRole("link", { name: /Weight/ })).toContainText(
    "No data today",
  );
  await button("Customize Weight").click();
  await expect(
    page.getByRole("menuitem", { name: "Make compact" }),
  ).toBeVisible();
  await page.getByRole("menuitem", { name: "Hide" }).click();
  await expect(button("Customize Weight")).toHaveCount(0);
  await button("Customize").click();
  await button("Undo").click();
  await expect(row).toBeVisible();
  await expect(row.locator("xpath=following-sibling::li[1]")).toContainText(
    "Steps",
  );
  // Recent saves stays optional under Add block even though it is not in defaults.
  await button("Add block").click();
  await expect(
    page.getByRole("menuitem", { name: "Recent saves", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await button("Reset to default").click();
  await expect(row).toHaveCount(0);
  await expect(button("Reset to default")).toBeDisabled();
});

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
  await page.getByRole("button", { name: "Customize", exact: true }).click();
  await page.getByRole("button", { name: "Ask Rufi", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await expect(box).toHaveValue(/Focus/);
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
  await page.reload();
  await card.getByRole("button", { name: "Undo" }).click();
  await expect(weight).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("a competing edit wins over a stale save without losing the latest layout", async ({
  page,
  rufi,
  context,
}) => {
  await rufi.family();
  await rufi.start();
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.goto(rufi.link());
    await tab.getByRole("button", { name: "Customize", exact: true }).click();
  }
  await page.route("**/home-layout", async (route) => {
    if (route.request().method() === "PUT") {
      await other.getByRole("button", { name: "Add block" }).click();
      await other
        .getByRole("menuitem", { name: "Weight", exact: true })
        .click();
      await expect(
        other.getByRole("button", { name: "Undo", exact: true }),
      ).toBeEnabled();
    }
    await route.continue();
  });
  const steps = page.getByRole("listitem").filter({ hasText: "Steps" });
  await steps.getByRole("button", { name: "Hide" }).click();
  await expect(page.getByText("Focus updated elsewhere")).toBeVisible();
  await expect(steps).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Weight" }),
  ).toBeVisible();
});
