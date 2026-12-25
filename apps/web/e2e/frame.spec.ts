// The app shell on the real core: launch link boot, single-use session guard,
// reload persistence, and baseline accessibility on the Overview shell.
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, FIRST_TURN_MS, test } from "./rufi.ts";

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

/** The large mark behind the empty chat's box, on the chat's page. */
const emptyChat = async (page: Page) => {
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  return page.getByRole("img", { name: "Rufi", exact: true });
};
const twoFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );

test("one Rufi peeks behind an empty chat's box, follows the theme, moves, and holds still under reduced motion", async ({
  page,
  rufi,
}) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await rufi.family();
  await rufi.start();
  await page.goto(rufi.link());
  const marks = await emptyChat(page);
  const shown = page.locator("[data-mark]:visible");
  await expect(marks).toHaveCount(1);
  await expect(shown).toHaveAttribute("data-mark", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(shown).toHaveAttribute("data-mark", "dark");
  await expect(marks).toHaveCount(1);

  const drawing = () => marks.innerHTML();
  await twoFrames(page);
  const still = await drawing();
  await page.mouse.move(5, 5);
  await page.mouse.move(600, 300);
  await twoFrames(page);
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

test("Rufi rises while it works, ducks when you scroll up to read, and tucks down with your draft kept when it can't be reached", async ({
  page,
  rufi,
}) => {
  await page.setViewportSize({ width: 1100, height: 560 });
  await rufi.family();
  await rufi.start({
    scenario: { answer: "A line of the reply.\n\n".repeat(30) },
  });
  await page.goto(rufi.link());
  await emptyChat(page);
  const peek = page.locator("[data-peek]");
  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await box.fill("How is my HbA1c since May?");
  await box.press("Enter");
  const log = page.getByRole("log", { name: "Messages" });
  await expect(log.locator("[data-reply]")).toBeVisible({
    timeout: FIRST_TURN_MS,
  });
  // Your words have the space once the reply is there.
  await expect(peek).toHaveCount(0);

  await box.fill("hang on");
  await box.press("Enter");
  await expect(peek).toHaveAttribute("data-peek", "scanning");
  // The chat's end stays above Rufi.
  const last = log.locator(":scope > *").last();
  const drawn = peek.locator("[data-mark]:visible .sheet");
  await expect
    .poll(async () => {
      const words = await last.boundingBox();
      const rufi = await drawn.boundingBox();
      return words && rufi ? words.y + words.height <= rufi.y : false;
    })
    .toBe(true);
  await log.hover();
  await page.mouse.wheel(0, -400);
  await expect(peek).toHaveCount(0);
  await page.mouse.wheel(0, 4000);
  await expect(peek).toHaveAttribute("data-peek", "scanning");

  await box.fill("And my vitamin D?");
  await rufi.close();
  await expect(page.getByText("Can't reach Rufi", { exact: true })).toBeVisible(
    { timeout: 30_000 },
  );
  await expect(peek).toHaveAttribute("data-peek", "tucked");
  await expect(box).toHaveValue("And my vitamin D?");
});
