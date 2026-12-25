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
    page.getByRole("heading", { name: "Focus", level: 1 }),
  ).toBeVisible();
  expect(page.url()).not.toContain("launch");
  await expect(page.getByRole("complementary")).toContainText("Asha Fictional");

  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((violation) => violation.id)).toEqual([]);

  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Focus", level: 1 }),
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
    page.getByRole("heading", { name: "Focus", level: 1 }),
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

test("Rufi's mark follows the theme, moves in an empty chat, and holds still under reduced motion", async ({
  page,
  rufi,
}) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await rufi.family();
  await rufi.start();
  await page.goto(rufi.link());
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  // One in the sidebar, one over the empty chat: only the theme's drawing.
  const marks = page.getByRole("img", { name: "Rufi", exact: true });
  const shown = page.locator("[data-mark]:visible");
  await expect(marks).toHaveCount(2);
  await expect(shown.first()).toHaveAttribute("data-mark", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(shown.first()).toHaveAttribute("data-mark", "dark");
  await expect(marks).toHaveCount(2);

  const large = marks.last();
  const drawing = () => large.innerHTML();
  const still = await drawing();
  await page.mouse.move(5, 5);
  await page.mouse.move(600, 300);
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  expect(await drawing()).toBe(still);
  expect(
    await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            ({ effect }) =>
              effect instanceof KeyframeEffect &&
              effect.target?.closest("svg.rufi"),
          ).length,
    ),
  ).toBe(0);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(drawing).not.toBe(still);
});
