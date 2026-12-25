// Focus · Rufi · My Health Mac UI: Focus (anchored to today & coming up, Today's
// pulse linking to Signals), Signals (Day/Week/Month + Month Calendar + Apple
// Health metrics + honest empty state), My Health (grouped Health Record +
// Signals previews + Visit briefs + legacy /browse redirect + instant search),
// flat MY HEALTH › sidebar sections with active subpage highlighting, ⌘K search
// dialog, ChatDock, and 4-tab Settings.
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "./rufi.ts";

function localIsoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

test("Focus opens signal details and Signals shows Day/Week/Month, Month Calendar, and axe", async ({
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

  // Focus is anchored to today: no historical Day/Week/Month scrubber here.
  await expect(
    page.getByRole("heading", { name: "Focus", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "Time range" })).toHaveCount(0);
  const pulse = page.getByRole("main");
  await expect(pulse).toContainText("7h 30m");
  await expect(pulse.getByRole("link", { name: /Resting HR/ })).toHaveCount(0);
  await expect(pulse).toContainText("8,420");
  await expect(pulse.getByRole("link", { name: /Active energy/ })).toHaveCount(
    0,
  );

  const { violations: focusViolations } = await new AxeBuilder({
    page,
  }).analyze();
  expect(focusViolations.map((v) => v.id)).toEqual([]);

  const edit = pulse.getByRole("button", { name: "Edit Focus", exact: true });
  const add = pulse.getByRole("button", { name: "Add", exact: true });
  const done = pulse.getByRole("button", { name: "Done", exact: true });
  await edit.click();
  await add.click();
  const gallery = page.getByRole("dialog", { name: "Add to Focus" });
  await expect(
    gallery.getByRole("button", { name: /Steps|Add Sleep|Weight/ }),
  ).toHaveCount(0);
  await expect(
    gallery.getByRole("button", { name: /Active energy/ }),
  ).toContainText("460");
  await gallery
    .getByRole("button", { name: /Workouts.*30m · Running/ })
    .click();
  await done.click();
  await page.reload();
  const workouts = pulse.getByRole("link", { name: /Workouts/ });
  await expect(workouts).toContainText("30m · Running");
  await workouts.click();
  await expect(page).toHaveURL(/\/people\/asha\/signals\/workout$/);
  await page.goBack();
  await edit.click();
  await pulse.getByRole("button", { name: "Remove Workouts" }).click();
  await done.click();
  await expect(pulse.getByRole("link", { name: /Workouts/ })).toHaveCount(0);

  await pulse.getByRole("link", { name: "Open Sleep" }).click();
  await expect(page).toHaveURL(/\/people\/asha\/signals\/sleep$/);
  await expect(
    page.getByRole("heading", { name: "Sleep", level: 1 }),
  ).toBeVisible();

  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Signals", exact: true })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/signals$/);
  await expect(
    page.getByRole("heading", { name: "Signals", level: 1 }),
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

  // Axe accessibility on Signals
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
});

test("Focus stays calm without devices, and Signals shows Connect Apple Health when no source is synced", async ({
  page,
  rufi,
}) => {
  await rufi.family();
  await rufi.start();
  await page.goto(rufi.link());

  await expect(
    page.getByRole("heading", { name: "Focus", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Open Sleep|Steps/ }),
  ).toHaveCount(0);

  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Signals", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Connect Apple Health on iPhone" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Health metrics" }),
  ).toHaveCount(0);
});

test("My Health, Visit briefs, flat sidebar sections, ⌘K search, ChatDock, and Settings work cleanly", async ({
  page,
  rufi,
}) => {
  await rufi.family(`
    INSERT INTO care_events (id, person_id, type, name, status, date) VALUES
      ('proc-1', 'asha', 'procedure', 'Knee arthroscopy', 'done', '2026-10-02'),
      ('vax-1', 'asha', 'immunisation', 'Flu vaccine', 'done', '2026-10-05');
    INSERT INTO transcript_entries (id, person_id, chat_id, seq, kind, text, revision, created_at, updated_at)
      VALUES ('brief-check-1', 'asha', 'c-asha', 99, 'brief', 'Visit brief', 1, '2026-10-04T09:00:00Z', '2026-10-04T09:00:00Z');
    INSERT INTO briefs (id, person_id, chat_id, call_id, markdown, record_version, cited, created_at)
      VALUES ('brief-check-1', 'asha', 'c-asha', 'call-e2e', '## Endocrinology visit prep\n\nRecent HbA1c summary.', 0, '[]', '2026-10-04T09:00:00Z');
  `);
  await rufi.start();
  await page.goto(rufi.link());

  // ChatDock ("chat everywhere") is present on Focus and opens/closes with ⌘J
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

  // Sidebar shows one clickable MY HEALTH › heading, all 8 clinical categories + Signals,
  // and Documents / Visit briefs / Follow-ups below a divider with no collapse disclosure.
  const sidebar = page.getByRole("complementary");
  await expect(
    sidebar.getByRole("button", { name: /Health Record/ }),
  ).toHaveCount(0);
  await expect(
    sidebar.getByRole("link", { name: "My Health", exact: true }),
  ).toBeVisible();
  for (const label of [
    /^Labs/,
    /^Vitals/,
    /^Medicines/,
    /^Visits/,
    /^Conditions/,
    /^Allergies/,
    /^Symptoms/,
    /^Care events/,
    /^Signals$/,
    /^Documents/,
    /^Visit briefs/,
    /^Follow-ups/,
  ]) {
    await expect(sidebar.getByRole("link", { name: label })).toBeVisible();
  }
  await expect(sidebar.locator("hr")).toHaveCount(1);

  // Legacy /browse redirects cleanly to /health
  const origin = new URL(page.url()).origin;
  await page.goto(`${origin}/people/asha/browse`);
  await expect(page).toHaveURL(/\/people\/asha\/health$/);
  await expect(
    page.getByRole("heading", { name: "My Health", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Health history", level: 2 }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Activity & Sleep", level: 2 }),
  ).toHaveCount(0);

  const { violations: healthViolations } = await new AxeBuilder({
    page,
  }).analyze();
  expect(healthViolations.map((v) => v.id)).toEqual([]);

  await page
    .getByRole("main")
    .getByRole("link", { name: /^Procedures/ })
    .click();
  await expect(page.getByRole("main")).toContainText("Knee arthroscopy");
  await expect(page.getByRole("main")).not.toContainText("Flu vaccine");
  await sidebar.getByRole("link", { name: "My Health", exact: true }).click();

  // Open Visit briefs list from My Health › Files and open the brief
  await page
    .getByRole("main")
    .getByRole("link", { name: /^Visit briefs/ })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/briefs$/);
  await expect(
    page.getByRole("heading", { name: "Visit briefs", level: 1 }),
  ).toBeVisible();
  await page.getByRole("link", { name: /Endocrinology visit prep/ }).click();
  await expect(page).toHaveURL(/\/people\/asha\/briefs\/brief-check-1$/);
  await expect(
    sidebar.getByRole("link", { name: /^Visit briefs/ }),
  ).toHaveAttribute("aria-current", "page");

  // Navigate back to My Health via the MY HEALTH › heading and use instant search
  await sidebar.getByRole("link", { name: "My Health", exact: true }).click();
  await expect(
    sidebar.getByRole("link", { name: "My Health", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const healthSearch = page.getByRole("searchbox", {
    name: "Search health records",
  });
  await healthSearch.fill("Metformin");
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
  // Active row highlighting stays on Labs for a test detail subpage.
  await expect(sidebar.getByRole("link", { name: /^Labs/ })).toHaveAttribute(
    "aria-current",
    "page",
  );

  // Open 4-tab vertical Mac Settings dialog
  await sidebar.getByRole("link", { name: "Settings" }).click();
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
  await expect(settings.getByText("Text size")).toHaveCount(0);
  await expect(settings.getByText("Rufi's replies")).toHaveCount(0);
  await expect(settings.getByText("Profile history")).toHaveCount(0);

  const { violations: settingsViolations } = await new AxeBuilder({
    page,
  }).analyze();
  expect(settingsViolations.map((v) => v.id)).toEqual([]);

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

  await settings.getByRole("tab", { name: "iPhone & Health" }).click();
  await expect(
    settings.getByRole("heading", { name: "iPhone & Health" }),
  ).toBeVisible();

  await settings.getByRole("tab", { name: "Data & Advanced" }).click();
  await expect(settings.getByText("Automatic backups")).toBeVisible();
  await expect(settings.getByText("Export everything")).toBeVisible();
  await expect(settings.getByText("Data folder")).toBeVisible();
  await settings.getByText("System prompt overrides").click();
  await expect(
    settings.getByRole("textbox", { name: "Core health instructions" }),
  ).toBeVisible();

  // Legacy ?settings=chat query param maps gracefully to AI & Chat
  await page.goto(`${origin}/?settings=chat`);
  await expect(
    page
      .getByRole("dialog", { name: "Settings" })
      .getByRole("tab", { name: "AI & Chat", selected: true }),
  ).toBeVisible();
});

test("clean top bar hides empty header on pages with own heading, floats notifications, and keeps title bar on sub-pages", async ({
  page,
  rufi,
}) => {
  await rufi.family(`
    INSERT INTO follow_ups (id, person_id, title, due_kind, due_date, status)
      VALUES ('fu-check-1', 'asha', 'Repeat thyroid panel', 'date', '2026-12-20', 'open');
  `);
  await rufi.start();
  await page.goto(rufi.link());

  const toolbar = page.locator("header[data-toolbar]");
  // Focus renders its own <h1>, so no empty 48px header bar or bottom border appears.
  await expect(toolbar).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByRole("complementary")).not.toContainText(
    "iPhone synced",
  );

  // Open follow-ups still surface as a quiet floating top-right notification bell
  const notifyButton = page.getByRole("button", {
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

  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);

  await notifyButton.click();
  await popover.getByRole("link", { name: /open follow-up/i }).click();
  await expect(page).toHaveURL(/\/people\/asha\/follow-ups$/);
  await expect(popover).toHaveCount(0);
  // Sub-pages without their own <h1> keep the title header bar.
  await expect(toolbar).toBeVisible();
  await expect(
    toolbar.getByRole("heading", { name: "Follow-ups", level: 1 }),
  ).toBeVisible();

  // Rufi chat page owns its title, so no empty header bar appears
  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Rufi", exact: true })
    .click();
  await expect(toolbar).toHaveCount(0);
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

  await expect(page.locator("header[data-toolbar]")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Focus", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /notification/i })).toHaveCount(
    0,
  );
});

test("Recorded signals, Sources, 15m intraday, filtered links, Workouts, Ask Rufi, and ⌘K search", async ({
  page,
  rufi,
}) => {
  const now = new Date();
  const today = localIsoDate(now);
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
  // Align a 15-minute bucket on a 900_000 ms UTC boundary inside today
  const bucketStartMs =
    Math.ceil((todayStartMs + 8 * 3_600_000) / 900_000) * 900_000;
  const bucketEndMs = bucketStartMs + 900_000;
  const bp1Ms = todayStartMs + 7 * 3_600_000;
  const bp2Ms = todayStartMs + 9 * 3_600_000;
  const wkStartMs = todayStartMs + 6 * 3_600_000;
  const wkEndMs = wkStartMs + 2400_000;

  await rufi.family(`
    INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone) VALUES
      ('src-new', 'asha', 'apple_health', 'Asha''s iPhone', '2026-10-01T00:00:00.000Z', '${now.toISOString()}', '${zone}'),
      ('src-old', 'asha', 'apple_health', 'Spare Phone', '2026-09-01T00:00:00.000Z', '2026-10-02T08:00:00.000Z', '${zone}');
    INSERT INTO device_summaries (person_id, source_id, metric, grain, start_ms, end_ms, local_date, sum, avg) VALUES
      ('asha', 'src-new', 'steps', 'day', ${String(todayStartMs)}, ${String(todayEndMs)}, '${today}', 7250, NULL),
      ('asha', 'src-new', 'steps', '15m', ${String(bucketStartMs)}, ${String(bucketEndMs)}, NULL, 415, NULL),
      ('asha', 'src-new', 'spo2', 'day', ${String(todayStartMs)}, ${String(todayEndMs)}, '${today}', NULL, 98);
    INSERT INTO device_readings (person_id, system, external_id, source_id, metric, start_ms, end_ms, value, value2, label, producer_id, producer_name, device) VALUES
      ('asha', 'apple_health', 'bp-cuff', 'src-new', 'blood_pressure', ${String(bp2Ms)}, ${String(bp2Ms)}, 122, 78, NULL, 'com.omron', 'Omron Cuff', 'HEM-7361T'),
      ('asha', 'apple_health', 'bp-manual', 'src-old', 'blood_pressure', ${String(bp1Ms)}, ${String(bp1Ms)}, 118, 74, NULL, 'com.apple.health', 'Apple Health', NULL),
      ('asha', 'apple_health', 'wt-old', 'src-new', 'weight', ${String(bp1Ms - 60000)}, ${String(bp1Ms - 60000)}, 64.1, NULL, NULL, 'old.scale', 'Withings Scale', NULL),
      ('asha', 'apple_health', 'wt-1', 'src-new', 'weight', ${String(bp1Ms)}, ${String(bp1Ms)}, 64.2, NULL, NULL, 'com.withings', 'Withings Scale', NULL);
    INSERT INTO device_workouts (person_id, system, external_id, source_id, activity, start_ms, end_ms, duration_s, distance_m, active_energy_kcal, avg_hr, max_hr, indoor, producer_id, producer_name) VALUES
      ('asha', 'apple_health', 'wk-run', 'src-new', 'running', ${String(wkStartMs)}, ${String(wkEndMs)}, 2400, 6200, 390, 148, 171, 0, 'com.apple.watch', 'Apple Watch');
  `);
  await rufi.start();
  await page.goto(rufi.link());

  await page.getByRole("link", { name: "My Health", exact: true }).click();
  const health = page.getByRole("main");
  await expect(health.getByRole("heading", { level: 2 })).toHaveText([
    "Results",
    "Care",
    "Health history",
    "Activity & Sleep",
    "Heart & Vitals",
    "Body",
    "Files",
  ]);
  await expect(
    health.getByRole("link", { name: /^Blood pressure/ }),
  ).toContainText("122/78");
  await expect(
    health.getByRole("link", { name: /Blood glucose|Sleep|Active Energy/ }),
  ).toHaveCount(0);
  const search = health.getByRole("searchbox");
  await search.fill("blood glucose");
  await expect(
    health.getByRole("button", { name: /Blood glucose.*Signal/ }),
  ).toHaveCount(0);
  await search.fill("weight");
  await expect(
    health.getByRole("button", { name: /Body weight|Weight/ }),
  ).toBeVisible();

  await page
    .getByRole("complementary")
    .getByRole("link", { name: "Signals", exact: true })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/signals$/);

  // Synced groups show prominently with latest values and source/producer badges
  await expect(
    page.getByRole("heading", { name: "Vitals & Breathing", level: 2 }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Body", level: 2 }),
  ).toBeVisible();
  await expect(page.getByRole("main")).toContainText("122/78");
  await expect(page.getByRole("main")).toContainText("Omron Cuff");
  await expect(page.getByRole("main")).toContainText("64.2");
  await expect(page.getByRole("main")).toContainText("Withings Scale");

  await expect(page.getByRole("button", { name: /More signals/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole("link", { name: "Blood glucose" })).toHaveCount(
    0,
  );

  // Sources drawer lists connections, producers, and sync settings link
  await page.getByRole("button", { name: /Sources/ }).click();
  const sourcesDialog = page.getByRole("dialog", { name: "Sources" });
  await expect(sourcesDialog).toBeVisible();
  await expect(sourcesDialog).toContainText("Asha's iPhone");
  await expect(sourcesDialog).toContainText("Spare Phone");
  await expect(sourcesDialog).toContainText("Omron Cuff");
  await expect(
    sourcesDialog.getByText("Withings Scale", { exact: true }),
  ).toHaveCount(1);
  await sourcesDialog.getByRole("button", { name: "Close sources" }).click();
  await expect(sourcesDialog).toHaveCount(0);

  // Open Blood pressure detail (defaults to Year), verify monthly breakdown (both systolic/diastolic, empty months omitted)
  await page
    .getByRole("main")
    .getByRole("link", { name: /Blood pressure/ })
    .click();
  await expect(page).toHaveURL(/\/people\/asha\/signals\/blood_pressure/);
  await expect(
    page.getByRole("heading", { name: "Blood pressure", level: 1 }),
  ).toBeVisible();
  const bpBreakdown = page.getByRole("region", { name: "Monthly breakdown" });
  await expect(bpBreakdown).toBeVisible();
  await expect(bpBreakdown).toContainText("120/76 mmHg");
  await expect(bpBreakdown).toContainText("2 readings");
  await expect(bpBreakdown.getByRole("listitem")).toHaveCount(1);
  const readings = page.getByRole("region", { name: "Readings" });
  await expect(readings).toContainText("122/78");
  await expect(readings).toContainText("118/74");

  await expect(
    page.getByRole("group", { name: "Filter by source" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Sources/ })).toHaveCount(0);
  await page.goto(`${page.url()}?source=src-new&producer=com.omron`);
  await expect(readings).toContainText("122/78");
  await expect(readings).not.toContainText("118/74");

  // Ask Rufi puts an editable draft in the ChatDock without auto-sending
  await page.getByRole("button", { name: "Ask Rufi", exact: true }).click();
  const chatRegion = page.getByRole("region", { name: "Chat" });
  const chatBox = chatRegion.getByRole("textbox", { name: "Message to Rufi" });
  await expect(chatBox).toBeVisible();
  await expect(chatBox).toHaveValue(/blood pressure/i);
  await page.keyboard.press("Control+j");
  await expect(
    chatRegion.getByRole("button", { name: /Open the chat/ }),
  ).toBeVisible();

  const { violations: bpViolations } = await new AxeBuilder({ page }).analyze();
  expect(bpViolations.map((v) => v.id)).toEqual([]);

  // ⌘K jumps straight to Steps and supports Day (15m) | Week | Month | Year
  await page.keyboard.press("Control+k");
  const searchDialog = page.getByRole("dialog", {
    name: "Search health record",
  });
  await searchDialog
    .getByRole("searchbox", { name: "Search health record" })
    .fill("Steps");
  await searchDialog.getByRole("button", { name: /^Steps/ }).click();
  await expect(page).toHaveURL(/\/people\/asha\/signals\/steps$/);
  const rangeGroup = page.getByRole("group", { name: "Detail range" });
  await expect(rangeGroup.getByRole("button")).toHaveText([
    "Day",
    "Week",
    "Month",
    "Year",
  ]);
  await rangeGroup.getByRole("button", { name: "Day", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "15-minute intervals" }),
  ).toContainText("415");

  // Year view renders 12 monthly buckets, Average / Min / Max cards, and year stepping
  const currentYear = String(now.getFullYear());
  const prevYear = String(now.getFullYear() - 1);
  await rangeGroup.getByRole("button", { name: "Year", exact: true }).click();
  await expect(page.getByRole("main")).toContainText(currentYear);
  await expect(
    page.getByRole("button", { name: "Next period" }),
  ).toBeDisabled();
  const yearSummary = page.getByRole("region", { name: "Year summary" });
  await expect(yearSummary).toContainText("Average");
  await expect(yearSummary).toContainText("Min");
  await expect(yearSummary).toContainText("Max");
  await expect(yearSummary).toContainText("7,250");
  await page.getByRole("button", { name: "Previous period" }).click();
  await expect(page.getByRole("main")).toContainText(prevYear);
  await expect(
    page.getByRole("button", { name: "This year", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "This year", exact: true }).click();
  await expect(page.getByRole("main")).toContainText(currentYear);

  // ⌘K jumps straight to Workouts detail with monthly totals and full session stats (and single-producer cleanup)
  await page.keyboard.press("Control+k");
  await searchDialog
    .getByRole("searchbox", { name: "Search health record" })
    .fill("Workouts");
  await searchDialog.getByRole("button", { name: /^Workouts/ }).click();
  await expect(page).toHaveURL(/\/people\/asha\/signals\/workout$/);
  await expect(
    page.getByRole("group", { name: "Filter by source" }),
  ).toHaveCount(0);
  const workoutBreakdown = page.getByRole("region", {
    name: "Monthly breakdown",
  });
  await expect(workoutBreakdown).toBeVisible();
  await expect(workoutBreakdown).toContainText("40m");
  await expect(workoutBreakdown).toContainText("1 session");
  await expect(workoutBreakdown.getByRole("listitem")).toHaveCount(1);
  const sessions = page.getByRole("region", { name: "Workout sessions" });
  await expect(sessions).toContainText("Running");
  await expect(sessions).toContainText("6.20 km");
  await expect(sessions).toContainText("Avg 148 bpm");
  await expect(sessions).toContainText("Max 171 bpm");
});

test("single-source SignalDetailPage hides redundant Sources button, filter pills, and Source coverage box, and keeps floating bell clear of Ask Rufi at 800 px pane width", async ({
  page,
  rufi,
}) => {
  const now = new Date();
  const today = localIsoDate(now);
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

  await rufi.family(`
    INSERT INTO follow_ups (id, person_id, title, due_kind, due_date, status)
      VALUES ('fu-bell-800', 'asha', 'Check iron levels', 'date', '2026-12-25', 'open');
    INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone)
      VALUES ('src-only', 'asha', 'apple_health', 'Asha''s iPhone', '2026-10-01T00:00:00.000Z', '${now.toISOString()}', '${zone}');
    INSERT INTO device_summaries (person_id, source_id, metric, grain, start_ms, end_ms, local_date, sum, avg)
      VALUES ('asha', 'src-only', 'steps', 'day', ${String(todayStartMs)}, ${String(todayEndMs)}, '${today}', 6100, NULL);
  `);
  await rufi.start();
  // 212 px sidebar + 800 px content pane = 1012 px total viewport width
  await page.setViewportSize({ width: 1012, height: 800 });
  await page.goto(rufi.link());
  const pencil = page.getByRole("button", { name: "Edit Focus" });
  const bell = page.getByRole("button", { name: /notification/i });
  await expect(bell).toBeVisible();
  await expect(pencil).toBeVisible();
  const pencilBox = await pencil.boundingBox();
  const focusBellBox = await bell.boundingBox();
  expect(
    pencilBox &&
      focusBellBox &&
      pencilBox.x + pencilBox.width <= focusBellBox.x,
  ).toBe(true);
  await pencil.click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  const origin = new URL(page.url()).origin;
  await page.goto(`${origin}/people/asha/signals/steps`);

  await expect(
    page.getByRole("heading", { name: "Steps", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("main")).toContainText("6,100");
  await expect(page.getByRole("button", { name: /^Sources/ })).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "Filter by source" }),
  ).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Sync coverage" })).toHaveCount(
    0,
  );

  // Floating Notifications bell must not overlap the top-right Ask Rufi button at 800 px pane width
  const askButton = page.getByRole("button", { name: "Ask Rufi", exact: true });
  await expect(bell).toBeVisible();
  await expect(askButton).toBeVisible();
  const bellBox = await bell.boundingBox();
  const askBox = await askButton.boundingBox();
  expect(bellBox).not.toBeNull();
  expect(askBox).not.toBeNull();
  if (bellBox && askBox) {
    const overlapsHorizontally =
      askBox.x < bellBox.x + bellBox.width &&
      askBox.x + askBox.width > bellBox.x;
    const overlapsVertically =
      askBox.y < bellBox.y + bellBox.height &&
      askBox.y + askBox.height > bellBox.y;
    expect(overlapsHorizontally && overlapsVertically).toBe(false);
  }
});
