// The app shell on the real core: launch link boot, single-use session guard,
// reload persistence, and baseline accessibility on the Overview shell.
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "./rufi.ts";

test("the link opens the Overview, leaves the address bar, keeps the session on reload, and passes axe", async ({
  page,
  rufi,
}) => {
  await rufi.family();
  await rufi.start();
  await page.goto(rufi.link());
  await expect(
    page.getByRole("heading", {
      name: /^Good (morning|afternoon|evening), Asha Fictional$/,
    }),
  ).toBeVisible();
  expect(page.url()).not.toContain("launch");
  await expect(page.getByRole("complementary")).toContainText("Asha Fictional");

  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((violation) => violation.id)).toEqual([]);

  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Health record" }),
  ).toBeVisible();
});

test("a launch link works once, and visiting without a link is refused", async ({
  context,
  page,
  rufi,
}) => {
  await rufi.family();
  const core = await rufi.start();
  const link = rufi.link();
  await page.goto(link);
  await expect(
    page.getByRole("heading", { name: "Health record" }),
  ).toBeVisible();

  const reused = await context.newPage();
  await reused.goto(link);
  await expect(
    reused.getByRole("heading", { name: "This session has ended" }),
  ).toBeVisible();

  const unauthenticated = await context.newPage();
  await unauthenticated.goto(`http://127.0.0.1:${String(core.port)}/settings`);
  await expect(
    unauthenticated.getByRole("heading", { name: "This session has ended" }),
  ).toBeVisible();
});
