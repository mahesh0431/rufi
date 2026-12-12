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

test("Browse search, ⌘K search dialog, ChatDock, and 4-tab Settings work cleanly", async ({
  page,
  rufi,
}) => {
  await rufi.family();
  await rufi.start();
  await page.goto(rufi.link());

  // ChatDock ("chat everywhere") is present on Today and opens/closes with ⌘J
  const chatRegion = page.getByRole("region", { name: "Chat" });
  await expect(
    chatRegion.getByRole("button", { name: "Open the chat" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Chat Split/ })).toHaveCount(0);

  await page.keyboard.press("Control+j");
  await expect(
    chatRegion.getByRole("textbox", { name: "Message to Rufi" }),
  ).toBeVisible();
  await page.keyboard.press("Control+j");
  await expect(
    chatRegion.getByRole("button", { name: "Open the chat" }),
  ).toBeVisible();

  // Ask Rufi on Latest Lab appends into ChatDock's box
  await page
    .getByRole("region", { name: "Latest Lab" })
    .getByRole("button", { name: "Ask Rufi" })
    .click();
  await chatRegion.getByRole("button", { name: "Open the chat" }).click();
  await expect(
    chatRegion.getByRole("textbox", { name: "Message to Rufi" }),
  ).toHaveValue(/latest lab results/i);
  await page.keyboard.press("Escape");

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
  const searchDialog = page.getByRole("dialog", {
    name: "Search health record",
  });
  await expect(searchDialog).toBeVisible();
  await searchDialog
    .getByRole("searchbox", { name: "Search health record" })
    .fill("TSH");
  await expect(searchDialog.getByRole("button", { name: /TSH/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/people\/asha\/tests\//);
  await expect(searchDialog).toHaveCount(0);

  // Open revamped 4-tab vertical Mac Settings dialog
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Settings" })
    .click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole("tab")).toHaveText([
    "General",
    "AI & Chat",
    "iPhone & Health",
    "Data & Advanced",
  ]);
  await expect(
    settings.getByRole("tab", { name: "General", selected: true }),
  ).toBeVisible();
  // Cut controls are gone from General
  await expect(settings.getByText("Text size")).toHaveCount(0);
  await expect(settings.getByText("Rufi's replies")).toHaveCount(0);
  // Profile history is tucked behind a disclosure
  await expect(settings.getByText("Profile history")).toBeVisible();

  const { violations: settingsViolations } = await new AxeBuilder({
    page,
  }).analyze();
  expect(settingsViolations.map((v) => v.id)).toEqual([]);

  // AI & Chat tab: providers, Reply style, Your own instructions, AI access, More chat options
  await settings.getByRole("tab", { name: "AI & Chat" }).click();
  await expect(
    settings.getByText("ChatGPT (Codex)", { exact: true }),
  ).toBeVisible();
  await expect(
    settings.getByText("Reply style", { exact: true }),
  ).toBeVisible();
  await expect(settings.getByLabel("Your own instructions")).toBeVisible();
  await expect(settings.getByText("AI access", { exact: true })).toBeVisible();
  await expect(
    settings.getByText("More chat options", { exact: true }),
  ).toBeVisible();
  await expect(settings.getByText("While Rufi writes")).toHaveCount(0);
  await expect(settings.getByText("After a restart")).toHaveCount(0);

  // iPhone & Health tab: iPhone pairing + Apple Health device data together
  await settings.getByRole("tab", { name: "iPhone & Health" }).click();
  await expect(
    settings.getByRole("heading", { name: "iPhone & Health" }),
  ).toBeVisible();

  // Data & Advanced tab: backups, export, data folder, System prompt overrides (no duplicate words/wordsIntro)
  await settings.getByRole("tab", { name: "Data & Advanced" }).click();
  await expect(settings.getByText("Automatic backups")).toBeVisible();
  await expect(settings.getByText("Export everything")).toBeVisible();
  await expect(settings.getByText("Data folder")).toBeVisible();
  await settings.getByText("System prompt overrides").click();
  await expect(
    settings.getByRole("textbox", { name: "Core health instructions" }),
  ).toBeVisible();
  await expect(settings.getByLabel("Your own words")).toHaveCount(0);
  await expect(settings.getByLabel("Before your own words")).toHaveCount(0);

  // Legacy ?settings=chat query param maps gracefully to AI & Chat
  const origin = new URL(page.url()).origin;
  await page.goto(`${origin}/?settings=chat`);
  await expect(
    page
      .getByRole("dialog", { name: "Settings" })
      .getByRole("tab", { name: "AI & Chat", selected: true }),
  ).toBeVisible();
});

test("header bar renders on every page without double headings, and notifications open when actionable", async ({
  page,
  rufi,
}) => {
  await rufi.family(`
    INSERT INTO follow_ups (id, person_id, title, due, status)
      VALUES ('fu-check-1', 'asha', 'Repeat thyroid panel', '2026-12-20', 'open');
  `);
  await rufi.start();
  await page.goto(rufi.link());

  const toolbar = page.locator("header[data-toolbar]");
  await expect(toolbar).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByRole("complementary")).not.toContainText(
    "iPhone synced",
  );

  // Open follow-ups surface as a calm header notification popover
  const notifyButton = toolbar.getByRole("button", {
    name: /notification/i,
  });
  await expect(notifyButton).toBeVisible();
  await notifyButton.click();
  const popover = page.getByRole("dialog", { name: "Notifications" });
  await expect(popover).toBeVisible();
  await expect(
    popover.getByRole("link", { name: /open follow-up/i }),
  ).toBeVisible();

  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  // Escape dismisses the popover
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);

  // Clicking the follow-up item opens Follow-ups and closes the popover
  await notifyButton.click();
  await popover.getByRole("link", { name: /open follow-up/i }).click();
  await expect(page).toHaveURL(/\/people\/asha\/follow-ups$/);
  await expect(popover).toHaveCount(0);
  await expect(
    toolbar.getByRole("heading", { name: "Follow-ups", level: 1 }),
  ).toBeVisible();

  // Chat page keeps the header bar without repeating an <h1> inside the bar
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Chat", exact: true })
    .click();
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole("heading")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
});

test("header notifications render nothing at rest when nothing needs attention", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    "UPDATE follow_ups SET status = 'done' WHERE person_id = 'asha';",
  );
  await rufi.start();
  await page.goto(rufi.link());

  const toolbar = page.locator("header[data-toolbar]");
  await expect(toolbar).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Today", level: 1 }),
  ).toBeVisible();
  await expect(
    toolbar.getByRole("button", { name: /notification/i }),
  ).toHaveCount(0);
});
