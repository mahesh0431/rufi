// Unified Calm Mac UI: Living Today (Day/Week/Month + Month Calendar + Apple
// Health Bento cards + honest empty state), Browse instant search, ⌘K search
// dialog, and toggleable ⌘J Chat Split pane (with Ask Rufi integration).
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "./rufi.ts";

function localIsoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

test("Living Today switches Day/Week/Month, jumps via Month Calendar, renders synced Apple Health metrics, and passes axe", async ({
  page,
  rufi,
}) => {
  const now = new Date();
  const today = localIsoDate(now);
  const yesterdayDate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
    12,
    0,
    0,
  );
  const yesterday = localIsoDate(yesterdayDate);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const todayStartMs = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
  ).getTime();
  const todayEndMs = todayStartMs + 86_400_000;
  const yesterdayStartMs = todayStartMs - 86_400_000;
  const sleepStartMs = todayStartMs - 60 * 60 * 1000; // 23:00 yesterday
  const sleepEndMs = todayStartMs + 6 * 60 * 60 * 1000 + 30 * 60 * 1000; // 06:30 today (7h 30m)
  const workoutStartMs = todayStartMs + 8 * 60 * 60 * 1000;
  const workoutEndMs = workoutStartMs + 1800 * 1000;

  await rufi.family(`
    INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone)
      VALUES ('src-asha-1', 'asha', 'apple_health', 'Asha''s iPhone', '2026-10-01T00:00:00.000Z', '${now.toISOString()}', '${zone}');
    INSERT INTO device_summaries (person_id, source_id, metric, grain, start_ms, end_ms, local_date, sum, avg) VALUES
      ('asha', 'src-asha-1', 'steps', 'day', ${String(todayStartMs)}, ${String(todayEndMs)}, '${today}', 8420, NULL),
      ('asha', 'src-asha-1', 'steps', 'day', ${String(yesterdayStartMs)}, ${String(todayStartMs)}, '${yesterday}', 11240, NULL),
      ('asha', 'src-asha-1', 'active_energy', 'day', ${String(todayStartMs)}, ${String(todayEndMs)}, '${today}', 460, NULL),
      ('asha', 'src-asha-1', 'resting_heart_rate', 'day', ${String(todayStartMs)}, ${String(todayEndMs)}, '${today}', NULL, 58);
    INSERT INTO device_readings (person_id, system, external_id, source_id, metric, start_ms, end_ms, label, producer_id, producer_name) VALUES
      ('asha', 'apple_health', 'slp-1', 'src-asha-1', 'sleep', ${String(sleepStartMs)}, ${String(sleepEndMs)}, 'core', 'com.apple.watch', 'Apple Watch');
    INSERT INTO device_workouts (person_id, system, external_id, source_id, activity, start_ms, end_ms, duration_s, producer_id, producer_name) VALUES
      ('asha', 'apple_health', 'wk-1', 'src-asha-1', 'running', ${String(workoutStartMs)}, ${String(workoutEndMs)}, 1800, 'com.apple.watch', 'Apple Watch');
  `);
  await rufi.start();
  await page.goto(rufi.link());

  await expect(
    page.getByRole("heading", { name: "Today", level: 1 }),
  ).toBeVisible();
  const metrics = page.getByRole("region", { name: "Health metrics" });
  await expect(metrics).toContainText("7h 30m");
  await expect(metrics).toContainText("58");
  await expect(metrics).toContainText("8,420");
  await expect(metrics).toContainText("460");
  await expect(metrics).toContainText("1 workout · Running");

  // Switch to Week mode and confirm 7-day average appears
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(metrics).toContainText("7-day avg");
  await expect(metrics).toContainText("9,830");

  // Switch to Month mode and click a day in the Month Calendar to jump to Day mode
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await expect(metrics).toContainText("Month avg");
  // Pick day 1 of the current month (always <= today)
  const dayOneLabel = new Date(
    now.getFullYear(),
    now.getMonth(),
    1,
    12,
    0,
    0,
  ).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const calendar = page.locator("[aria-label$='calendar']");
  await expect(calendar).toBeVisible();
  await calendar
    .getByRole("button", { name: dayOneLabel.replace(",", "") })
    .click();
  await expect(
    page.getByRole("button", { name: "Day", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  // If today isn't the 1st of the month, the Today jump button appears and returns to today
  if (now.getDate() > 1) {
    const todayJump = page.getByRole("button", { name: "Today", exact: true });
    await expect(todayJump).toBeVisible();
    await todayJump.click();
    await expect(metrics).toContainText("8,420");
  }

  // Axe accessibility on Living Today with Bento cards
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
});

test("Living Today shows Connect Apple Health card without fake numbers when no source is synced", async ({
  page,
  rufi,
}) => {
  await rufi.family();
  await rufi.start();
  await page.goto(rufi.link());

  await expect(
    page.getByRole("heading", { name: "Connect Apple Health on iPhone" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Health metrics" }),
  ).toHaveCount(0);
});

test("Browse search, ⌘K search dialog, and ⌘J Chat Split work cleanly across reading pages", async ({
  page,
  rufi,
}) => {
  await rufi.family();
  await rufi.start();
  await page.goto(rufi.link());

  // No floating Chat panel visible initially on Today
  await expect(page.getByRole("region", { name: "Chat" })).toHaveCount(0);

  // Toggle right Chat Split via button and keyboard shortcut
  const splitBtn = page.getByRole("button", { name: /Chat Split/ });
  await splitBtn.click();
  const chatRegion = page.getByRole("region", { name: "Chat" });
  await expect(chatRegion).toBeVisible();
  await expect(
    chatRegion.getByRole("heading", { name: "Rufi Chat" }),
  ).toBeVisible();
  await expect(splitBtn).toHaveAttribute("aria-pressed", "true");

  // Close Chat Split via ⌘J / Ctrl+J
  await page.keyboard.press("Control+j");
  await expect(chatRegion).toHaveCount(0);
  await expect(splitBtn).toHaveAttribute("aria-pressed", "false");

  // Ask Rufi on Latest Lab opens Chat Split with prompt prefilled
  await page
    .getByRole("region", { name: "Latest Lab" })
    .getByRole("button", { name: "Ask Rufi" })
    .click();
  await expect(chatRegion).toBeVisible();
  await expect(
    chatRegion.getByRole("textbox", { name: "Message to Rufi" }),
  ).toHaveValue(/latest lab results/i);
  await chatRegion.getByRole("button", { name: "Close chat split" }).click();
  await expect(chatRegion).toHaveCount(0);

  // Navigate to Browse and use instant search
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Browse", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Browse", level: 1 }),
  ).toBeVisible();
  const { violations: browseViolations } = await new AxeBuilder({
    page,
  }).analyze();
  expect(browseViolations.map((v) => v.id)).toEqual([]);

  const browseSearch = page.getByRole("searchbox", {
    name: "Search health records",
  });
  await browseSearch.fill("Metformin");
  const medHit = page
    .getByRole("region", { name: "Search results" })
    .getByRole("button", { name: /Metformin/i });
  await expect(medHit).toBeVisible();
  await medHit.click();
  await expect(page).toHaveURL(/\/people\/asha\/record\/medicine_use/);

  // Open ⌘K search dialog from anywhere and jump to a lab test
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search health record" });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("searchbox", { name: "Search health record" })
    .fill("TSH");
  await expect(dialog.getByRole("button", { name: /TSH/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/people\/asha\/tests\//);
  await expect(dialog).toHaveCount(0);
});
