import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, FIRST_TURN_MS, test } from "./rufi.ts";

/** Asha's Focus with these cards. */
const layout = (blocks: readonly object[]) => `
  INSERT INTO home_layouts (person_id, revision, request_id, layout, origin, created_at)
    VALUES ('asha', 1, 'initial', '${JSON.stringify({ v: 1, blocks })}', 'mac', '2026-10-05T00:00:00Z');
`;

/** Loads Focus again and gives the cards as the core has them. */
async function savedBlocks(page: Page): Promise<unknown> {
  // Once the new page is there, no read of the one before it is left.
  await page.reload({ waitUntil: "commit" });
  const read = await page.waitForResponse(
    (response) =>
      response.url().endsWith("/home-layout") &&
      response.request().method() === "GET",
  );
  const saved = (await read.json()) as { layout: { blocks: unknown } };
  return saved.layout.blocks;
}

/** A synced week that ends today: steps each day, sleep and heart rate today. */
function syncedWeek(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day = (back: number) => {
    const at = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - back,
    );
    const start = at.getTime();
    const date = `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
    return {
      start,
      row: `'day', ${String(start)}, ${String(start + 86_400_000)}, '${date}'`,
    };
  };
  const steps = [0, 1, 2, 3, 4, 5, 6].map(
    (back) =>
      `('asha', 'src-1', 'steps', ${day(back).row}, ${back === 0 ? "8400" : "6000"}, NULL)`,
  );
  const { start, row } = day(0);
  return `
    INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone)
      VALUES ('src-1', 'asha', 'apple_health', 'Asha''s iPhone', '${now.toISOString()}', '${now.toISOString()}', '${zone}');
    INSERT INTO device_summaries (person_id, source_id, metric, grain, start_ms, end_ms, local_date, sum, avg)
      VALUES ${steps.join(", ")}, ('asha', 'src-1', 'resting_heart_rate', ${row}, NULL, 58);
    INSERT INTO device_readings (person_id, system, external_id, source_id, metric, start_ms, end_ms, label, producer_id, producer_name)
      VALUES ('asha', 'apple_health', 'night-1', 'src-1', 'sleep', ${String(start - 3_600_000)}, ${String(start + 6.5 * 3_600_000)}, 'core', 'com.apple.watch', 'Apple Watch');
  `;
}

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

test("a Focus without its dose card never says nothing is waiting while a dose is", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    `UPDATE follow_ups SET status = 'done' WHERE person_id = 'asha';
     UPDATE documents SET deleted_at = '2026-10-05T00:00:00Z' WHERE person_id = 'asha';`,
    metforminAt("08:00"),
    layout([{ kind: "recent" }]),
  );
  await rufi.start();
  const read = page.waitForResponse((answer) =>
    answer.url().endsWith("/people/asha/today"),
  );
  await page.goto(rufi.link());
  await read;
  const edit = page.getByRole("button", { name: "Edit Focus" });
  await expect(edit).toBeVisible();
  await expect(page.getByText("Nothing waiting today")).toHaveCount(0);

  await open(page, "record/medicine_use");
  await page
    .getByRole("region", { name: /^Today/ })
    .getByRole("button", { name: "Take" })
    .click();
  await page.goBack();
  await expect(page.getByText("Nothing waiting today")).toBeVisible();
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
      blocks: [
        { kind: "signal", metric: "weight", size: "wide" },
        { kind: "doses", size: "large", style: "visual" },
      ],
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
  await expect(
    page.getByRole("button", { name: "Ask Rufi", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Rufi", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  const card = page
    .getByRole("region", { name: "Focus layout preview" })
    .last();
  await box.fill("Show weight");
  await box.press("Enter");
  await expect(card).toContainText("Weight", { timeout: FIRST_TURN_MS });
  await expect(card).toContainText("Added");
  await expect(card).toContainText("Large");
  await expect(card).toContainText("Visual");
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

test("Focus saves a drag across windows and opens a card-specific draft", async ({
  page,
  rufi,
  context,
}) => {
  await rufi.family(`
    UPDATE medicine_uses SET times = '["08:00"]' WHERE id = 'med-a1';
    INSERT INTO follow_ups (id, person_id, title, due_kind, due_date, status)
      VALUES ('fu-focus', 'asha', 'Dental cleaning', 'date', '2020-03', 'open');
  `);
  await rufi.start();
  const other = await context.newPage();
  await other.goto(rufi.link());
  await page.goto(rufi.link());
  const needs = page.getByRole("heading", { name: "Needs you" });
  const firstCard = other
    .getByRole("main")
    .getByRole("heading", { level: 2 })
    .first();
  await expect(firstCard).toHaveText("Today’s Doses");
  await needs.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit Focus" }).click();
  const tile = page.getByRole("button", {
    name: "Move Needs you",
    exact: true,
  });
  await tile.dragTo(
    page.getByRole("button", { name: "Move Today’s Doses", exact: true }),
    {
      steps: 12,
    },
  );
  await expect(firstCard).toHaveText("Needs you");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("main").getByRole("heading", { level: 2 }).first(),
  ).toHaveText("Needs you");
  await needs.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ask Rufi to change this" }).click();
  await expect(
    page.getByRole("textbox", { name: "Message to Rufi" }),
  ).toHaveValue("Change Needs you on my Focus");
});

test("a stale removal restores the saved card and Done clears the conflict", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    `UPDATE medicine_uses SET times = '["08:00"]' WHERE id = 'med-a1';`,
  );
  await rufi.start();
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Edit Focus", exact: true }).click();
  await main.getByRole("button", { name: "Add", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Recent saves/ })
    .click();
  const remove = main.getByRole("button", { name: "Remove Today’s Doses" });
  await expect(remove).toBeEnabled();
  // Submit the next write against the revision before the addition.
  await page.route("**/home-layout", async (route) => {
    const request = route.request();
    if (request.method() !== "PUT") {
      await route.continue();
      return;
    }
    const change = request.postDataJSON() as Record<string, unknown>;
    await route.continue({
      postData: JSON.stringify({ ...change, baseRevision: 0 }),
    });
  });
  await remove.click();
  const notice = main.getByText("Focus updated elsewhere");
  await expect(notice).toBeVisible();
  await expect(remove).toBeEnabled();
  await main.getByRole("button", { name: "Done", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(
    main.getByRole("region", { name: "Today’s Doses" }),
  ).toBeVisible();
});

test("size and style save from either menu, keep what is stored and roll back a failed save", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    layout([
      { kind: "signal", metric: "sleep", style: "standard" },
      { kind: "widget", widgetId: "morning-brief" },
    ]),
  );
  await rufi.start();
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const drawn = (id: string) => main.locator(`[data-widget="${id}"]`);
  const choose = (name: string) =>
    page.getByRole("menuitemradio", { name, exact: true }).click();
  // An earlier style is flat; a summary without one is Visual.
  const card = main.getByRole("link", { name: /^Sleep/ });
  await expect(card).toBeVisible();
  await expect(drawn("visual-morning-brief-medium")).toBeVisible();

  await card.click({ button: "right" });
  await expect(
    page.getByRole("menuitemradio", { name: "Large", exact: true }),
  ).toHaveCount(0);
  await choose("Medium");
  const edit = main.getByRole("button", { name: "Edit Focus", exact: true });
  await edit.click();
  const sleep = main.getByRole("button", { name: /^Size and style, Sleep/ });
  const morning = main.getByRole("button", {
    name: /^Size and style, Morning Brief/,
  });
  await expect(sleep).toHaveAccessibleName("Size and style, Sleep: Medium");
  await expect(morning).toBeEnabled();
  await morning.click();
  await choose("Large");
  await expect(drawn("visual-morning-brief-large")).toBeVisible();
  await expect(morning).toBeEnabled();
  await morning.click();
  await choose("Minimal");
  await expect(drawn("minimal-morning-brief-large")).toBeVisible();
  await expect(morning).toBeEnabled();
  expect(await savedBlocks(page)).toEqual([
    { kind: "signal", metric: "sleep", style: "standard", size: "wide" },
    {
      kind: "widget",
      widgetId: "morning-brief",
      size: "large",
      style: "minimal",
    },
  ]);
  await expect(drawn("minimal-morning-brief-large")).toBeVisible();

  await edit.click();
  const save = Promise.withResolvers<undefined>();
  await page.route("**/home-layout", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await save.promise;
    await route.fulfill({ status: 500, json: { error: "Failed" } });
  });
  await sleep.click();
  await choose("Small");
  try {
    await expect(sleep).toHaveAccessibleName("Size and style, Sleep: Small");
    await expect(sleep).toBeDisabled();
  } finally {
    save.resolve(undefined);
  }
  await expect(sleep).toHaveAccessibleName("Size and style, Sleep: Medium");
  await expect(page.getByText("Couldn’t update Focus")).toBeVisible();
});

test("Mac Focus edit wrapper keeps transform un-transitioned and keeps long signal cards uniform height", async ({
  page,
  rufi,
}) => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const today = `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const startMs = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    8,
    0,
    0,
  ).getTime();
  await rufi.family(`
    INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone)
      VALUES ('src-mac-1', 'asha', 'apple_health', 'Asha''s iPhone', '${now.toISOString()}', '${now.toISOString()}', '${zone}');
    INSERT INTO device_summaries (person_id, source_id, metric, grain, start_ms, end_ms, local_date, sum, avg)
      VALUES ('asha', 'src-mac-1', 'steps', 'day', ${String(startMs)}, ${String(startMs + 3_600_000)}, '${today}', 8420, NULL);
    INSERT INTO device_workouts (person_id, system, external_id, source_id, activity, start_ms, end_ms, duration_s, producer_id, producer_name)
      VALUES ('asha', 'apple_health', 'wk-long', 'src-mac-1', 'functional_strength', ${String(startMs)}, ${String(startMs + 2700_000)}, 2700, 'com.apple.watch', 'Apple Watch');
    INSERT INTO home_layouts (person_id, revision, request_id, layout, origin, created_at)
      VALUES ('asha', 1, 'initial', '{"v":1,"blocks":[{"kind":"signal","metric":"steps"},{"kind":"signal","metric":"workout"}]}', 'mac', '2026-10-05T00:00:00Z');
  `);
  await rufi.start();
  await page.goto(rufi.link());

  const stepsBox = await page
    .getByRole("link", { name: /Steps/ })
    .boundingBox();
  const workoutBox = await page
    .getByRole("link", { name: /Workouts/ })
    .boundingBox();
  expect(stepsBox?.height).toBeGreaterThan(0);
  expect(workoutBox?.height).toBe(stepsBox?.height);

  await page.getByRole("button", { name: "Edit Focus", exact: true }).click();
  const handle = page.getByRole("button", { name: "Move Steps", exact: true });
  const cards = page.locator(".focus-edit-card");
  expect(
    await cards.evaluateAll((items) =>
      items.some((item) =>
        item
          .getAnimations({ subtree: true })
          .some(
            (animation) =>
              animation.effect?.getTiming().iterations === Infinity,
          ),
      ),
    ),
  ).toBe(false);
  const handleBox = await handle.boundingBox();
  const cx = (handleBox?.x ?? 0) + (handleBox?.width ?? 0) / 2;
  const cy = (handleBox?.y ?? 0) + (handleBox?.height ?? 0) / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 16, cy, { steps: 3 });
  const activeCard = page.locator('.focus-edit-card[data-dragging="true"]');
  await expect(activeCard).toHaveCount(1);
  const transitionProp = await activeCard.evaluate(
    (el) => getComputedStyle(el).transitionProperty,
  );
  await page.mouse.up();
  expect(transitionProp).toBe("box-shadow");
});

for (const [rate, qualifier, bpm, motion] of [
  ["low", "Low HR", "NULL", "no-preference"],
  ["high", "High HR", "135", "reduce"],
] as const) {
  test(`adding an ECG reveals the card and keeps ${qualifier} visible at Larger text`, async ({
    page,
    rufi,
  }) => {
    const now = new Date();
    const ms = String(now.getTime());
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const blocks = [
      "steps",
      "weight",
      "resting_heart_rate",
      "heart_rate",
      "spo2",
      "body_fat",
      "active_energy",
      "exercise_minutes",
    ].map((metric) => ({ kind: "signal", metric }));
    await rufi.family(`
      INSERT INTO settings (key, value) VALUES ('text_size', 'larger');
      INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone)
        VALUES ('watch', 'asha', 'apple_health', 'iPhone', '${now.toISOString()}', '${now.toISOString()}', '${zone}');
      INSERT INTO device_readings (person_id, system, external_id, source_id, metric, start_ms, end_ms, value, label, producer_id, producer_name)
        VALUES ('asha', 'apple_health', 'ecg-1', 'watch', 'ecg', ${ms}, ${ms}, ${bpm}, 'inconclusive_${rate}_heart_rate', 'com.apple.watch', 'Apple Watch');
      INSERT INTO home_layouts (person_id, revision, request_id, layout, origin, created_at)
        VALUES ('asha', 1, 'initial', '${JSON.stringify({ v: 1, blocks })}', 'mac', '${now.toISOString()}');
    `);
    await rufi.start();
    await page.setViewportSize({ width: 920, height: 550 });
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto(rufi.link());
    await expect(page.locator("html")).toHaveAttribute(
      "data-text-size",
      "larger",
    );
    await page.getByRole("button", { name: "Edit Focus" }).click();
    await expect(
      page.getByRole("button", { name: "Move Exercise minutes", exact: true }),
    ).not.toBeInViewport();
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const gallery = page.getByRole("dialog");
    const preview = gallery.getByRole("button", { name: /ECG/ });
    const label = page.getByText(qualifier, { exact: true });
    await expect(preview).toContainText("Inconclusive");
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await preview.click();
    const move = page.getByRole("button", { name: "Move ECG", exact: true });
    const card = move.locator("..");
    await expect(card).toHaveClass(/ring-2/);
    await expect(gallery).toHaveCount(0);
    // A card can be in the viewport with its bottom still behind the chat bar.
    await expect
      .poll(() =>
        move.evaluate((element) => {
          const { right, bottom } = element.getBoundingClientRect();
          const seen = document.elementFromPoint(right - 16, bottom - 16);
          return element.parentElement?.contains(seen);
        }),
      )
      .toBe(true);
    await expect(card).toContainText("Inconclusive");
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await expect(card).not.toHaveClass(/ring-2/);
    await expect(
      page.getByRole("button", { name: "Done", exact: true }),
    ).toBeEnabled();
  });
}

test("widgets are added as previewed, updated, moved and removed, and a newer one is never lost", async ({
  page,
  rufi,
}) => {
  const newer = {
    kind: "widget",
    widgetId: "hydration",
    size: "large",
    style: "minimal",
  };
  const hidden = {
    kind: "signal",
    metric: "sleep",
    when: "available",
    size: "wide",
    style: "visual",
  };
  await rufi.family(layout([newer, hidden]));
  await rufi.start();
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const button = (name: string) =>
    main.getByRole("button", { name, exact: true });
  const gallery = page.getByRole("dialog", { name: "Add to Focus" });
  const choice = (name: string) =>
    gallery.getByRole("region", { name, exact: true });
  await button("Edit Focus").click();

  await button("Add").click();
  // Nothing is recorded, so its values are said to be made up.
  await expect(choice("Health Signals")).toContainText("Example");
  const morning = choice("Morning Brief");
  await morning.getByRole("radio", { name: "Large" }).check();
  await morning.getByRole("radio", { name: "Minimal" }).check();
  await expect(
    morning.locator('[data-widget="minimal-morning-brief-large"]'),
  ).toBeVisible();
  await morning.getByRole("button", { name: "Add Morning Brief" }).click();
  await expect(button("Move Morning Brief")).toBeEnabled();
  await button("Add").click();
  await gallery.getByRole("button", { name: "Add Health Signals" }).click();
  await expect(button("Move Health Signals")).toBeEnabled();

  await button("Add").click();
  await expect(morning).toContainText("On Focus");
  await morning.getByRole("radio", { name: "Medium" }).check();
  await morning.getByRole("button", { name: "Update Morning Brief" }).click();
  await expect(button("Move Morning Brief")).toBeEnabled();
  await button("Move Health Signals").dragTo(button("Move Morning Brief"), {
    steps: 12,
  });
  await expect(button("Done")).toBeEnabled();
  expect(await savedBlocks(page)).toEqual([
    newer,
    hidden,
    { kind: "widget", widgetId: "signals", size: "wide", style: "visual" },
    {
      kind: "widget",
      widgetId: "morning-brief",
      size: "wide",
      style: "minimal",
    },
  ]);
  await expect(main.getByRole("region", { name: "hydration" })).toBeVisible();
  const widgets = main.getByRole("heading", {
    name: /Morning Brief|Health Signals/,
  });
  await expect(widgets).toHaveText(["Health Signals", "Morning Brief"]);
  await button("Edit Focus").click();
  await button("Remove Health Signals").click();
  await expect(button("Done")).toBeEnabled();
  await button("Done").click();
  await page.reload();
  await expect(widgets).toHaveText(["Morning Brief"]);
});

test("widgets show what the record has today, and their tabs and links work", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    syncedWeek(),
    `UPDATE medicine_uses SET times = NULL WHERE person_id = 'asha';`,
    layout([
      { kind: "widget", widgetId: "morning-brief", size: "large" },
      { kind: "widget", widgetId: "signals", style: "minimal" },
      { kind: "signal", metric: "sleep", size: "wide", style: "visual" },
    ]),
  );
  await rufi.start();
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const region = (name: string) => main.getByRole("region", { name });
  const [morning, signals, sleep] = [
    region("Morning Brief"),
    region("Health Signals"),
    region("Sleep"),
  ];
  await expect(sleep.getByText("7h 30m", { exact: true })).toBeVisible();
  await expect(morning.getByText("8,400", { exact: true })).toBeVisible();
  await expect(signals.getByText("8,400", { exact: true })).toBeVisible();
  // Steps, six days of 6,000 before today's.
  await expect(signals).toContainText("+32%");
  // No heart rate variability came: a dash, never a zero.
  await signals.getByRole("button", { name: "HRV", exact: true }).click();
  await expect(signals.getByText("8,400", { exact: true })).toHaveCount(0);
  await expect(signals).not.toContainText("0 ms");
  await signals
    .getByRole("button", { name: "Resting HR", exact: true })
    .click();
  await expect(signals).toContainText("58 bpm");

  for (const theme of ["light", "dark"]) {
    await page.evaluate((name) => {
      document.documentElement.dataset["theme"] = name;
    }, theme);
    const { violations } = await new AxeBuilder({ page })
      .include("main")
      .analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
  }

  await sleep.getByRole("link", { name: "Open Sleep" }).press("Enter");
  await expect(page).toHaveURL(/\/people\/asha\/signals\/sleep$/);
  await page.goBack();
  await signals
    .getByRole("link", { name: "Open Health Signals" })
    .press("Enter");
  await expect(page).toHaveURL(/\/people\/asha\/signals$/);
  await page.goBack();
  // Already on Focus, so Morning Brief itself leads nowhere; Ask drafts.
  await expect(
    morning.getByRole("link", { name: "Open Morning Brief" }),
  ).toHaveCount(0);
  await morning.getByRole("link", { name: "Ask" }).click();
  await expect(page).toHaveURL(/\/people\/asha\/chat$/);
  await expect(
    page.getByRole("textbox", { name: "Message to Rufi" }),
  ).toHaveValue("Morning brief");
});

/** Asha takes Metformin at these times, and nothing else. */
const metforminAt = (...times: string[]) => `
  UPDATE medicine_uses SET times = NULL WHERE person_id = 'asha';
  UPDATE medicine_uses SET times = '${JSON.stringify(times)}' WHERE id = 'med-a1';
`;

/** Every dose log the page sends, as it was sent. */
function sentLogs(page: Page): { doseAt: string; state: string }[] {
  const logs: { doseAt: string; state: string }[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/doses")) {
      logs.push(request.postDataJSON() as (typeof logs)[number]);
    }
  });
  return logs;
}

/** Opens a page of Asha's, once signed in. */
const open = (page: Page, path: string) =>
  page.goto(new URL(`/people/asha/${path}`, page.url()).href);

/**
 * Today as the page would still have it from the day before, with that day's
 * first dose alone, while `day.past`.
 */
async function yesterdayFirst(page: Page) {
  const day = { past: true, yesterday: "", today: "" };
  await page.route("**/api/people/asha/today", async (route) => {
    if (!day.past) return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as { day: string; doses: object[] };
    day.today = body.day;
    day.yesterday = new Date(Date.parse(body.day) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    return route.fulfill({
      response,
      json: { ...body, day: day.yesterday, doses: body.doses.slice(0, 1) },
    });
  });
  return day;
}

test("Take and Undo log the dose shown, for every widget and Medicines", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    `UPDATE medicine_uses SET times = NULL WHERE person_id = 'asha';
     UPDATE medicine_uses SET times = '["08:00","20:00"]' WHERE id = 'med-a1';`,
    layout([
      { kind: "doses", size: "large", style: "visual" },
      { kind: "widget", widgetId: "morning-brief" },
    ]),
  );
  await rufi.start();
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const doses = main.getByRole("region", { name: "Today’s Doses" });
  const morning = main.getByRole("region", { name: "Morning Brief" });
  const first = (where: typeof doses, word: string) =>
    where.getByRole("button", {
      name: `Metformin 500 mg · 1 tablet, 08:00, ${word}`,
    });
  const logs: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/doses")) {
      logs.push(request.postDataJSON());
    }
  });

  // Pressed twice, it is logged once, and the next dose never slips under.
  await first(morning, "Take").dblclick();
  await expect(first(morning, "Undo")).toBeVisible();
  await expect(first(doses, "Undo")).toBeVisible();
  await expect(doses).toContainText("1/2");
  expect(logs).toEqual([
    expect.objectContaining({
      medicineUseId: "med-a1",
      doseAt: expect.stringMatching(/T08:00$/),
      state: "taken",
    }),
  ]);
  await doses.getByRole("link", { name: "Open Today’s Doses" }).press("Enter");
  await expect(page).toHaveURL(/\/record\/medicine_use$/);
  await expect(
    page.getByRole("region", { name: /^Today/ }).getByText(/^Taken \d/),
  ).toHaveCount(1);
  await page.goBack();
  await first(doses, "Undo").click();
  await expect(first(doses, "Take")).toBeVisible();
  await expect(first(morning, "Take")).toBeVisible();
});

test("a dose whose answer is lost says so on Focus, and Try again logs it once", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    `UPDATE medicine_uses SET times = NULL WHERE person_id = 'asha';
     UPDATE medicine_uses SET times = '["08:00"]' WHERE id = 'med-a1';`,
    layout([{ kind: "doses" }]),
  );
  await rufi.start();
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const ids: string[] = [];
  await page.route("**/doses", async (route) => {
    ids.push((route.request().postDataJSON() as { id: string }).id);
    if (ids.length === 1) return route.abort();
    return route.continue();
  });
  await main.getByRole("button", { name: /08:00, Take$/ }).click();
  await expect(main.getByRole("alert")).toHaveText(
    "08:00 Metformin · Not sure it was logged",
  );
  await expect(main.getByRole("region")).toContainText("Pending");
  await page.reload();
  await main.getByRole("button", { name: "Try again" }).click();
  await expect(
    main.getByRole("button", { name: /08:00, Undo$/ }),
  ).toBeVisible();
  await expect(main.getByRole("alert")).toHaveCount(0);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

test("a press after midnight, before the new day is read, logs nothing until it is chosen again", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    metforminAt("08:00", "20:00"),
    layout([{ kind: "doses", size: "large", style: "visual" }]),
  );
  await rufi.start();
  const logs = sentLogs(page);
  const day = await yesterdayFirst(page);
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const dose = (name: string) =>
    main.getByRole("button", { name: new RegExp(`${name}$`) });
  await expect(dose("08:00, Take")).toBeVisible();
  day.past = false;
  await dose("08:00, Take").click();
  // The press read the new day, which has the evening's dose too.
  await expect(dose("20:00, Take")).toBeVisible();
  await expect(dose("08:00, Take")).toBeEnabled();
  expect(logs).toEqual([]);
  await dose("08:00, Take").click();
  await expect(dose("08:00, Undo")).toBeVisible();
  expect(logs.map(({ doseAt }) => doseAt)).toEqual([`${day.today}T08:00`]);

  // The same on Medicines.
  day.past = true;
  await open(page, "record/medicine_use");
  const today = page.getByRole("region", { name: /^Today/ });
  await expect(today.getByRole("listitem")).toHaveCount(1);
  day.past = false;
  await today.getByRole("button", { name: "Undo" }).click();
  await expect(today.getByRole("listitem")).toHaveCount(2);
  await expect(today.getByRole("button", { name: "Undo" })).toBeEnabled();
  expect(logs).toHaveLength(1);
});

test("the second click of a double one never undoes the first, also once it is logged", async ({
  page,
  rufi,
}) => {
  await rufi.family(metforminAt("08:00"), layout([{ kind: "doses" }]));
  await rufi.start();
  const logs = sentLogs(page);
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const states = () => logs.map(({ state }) => state);
  const press = async (clickCount: number) => {
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
  };

  const dose = (word: string) =>
    main.getByRole("button", { name: new RegExp(`08:00, ${word}$`) });
  await dose("Take").hover();
  await press(1);
  // The answer came between the clicks, and Undo is under the second one.
  await dose("Undo").hover();
  await press(2);
  // A press of its own undoes, so nothing of the second click was waiting.
  await expect(dose("Undo")).toBeEnabled();
  expect(states()).toEqual(["taken"]);
  await press(1);
  await dose("Take").hover();
  await press(2);
  await expect(dose("Take")).toBeEnabled();
  expect(states()).toEqual(["taken", "cleared"]);

  // On Medicines, Undo comes where Skipped was.
  await open(page, "record/medicine_use");
  const today = page.getByRole("region", { name: /^Today/ });
  await today.getByRole("button", { name: "Skip" }).hover();
  await press(1);
  await today.getByRole("button", { name: "Undo" }).hover();
  await press(2);
  await expect(today).toContainText("Skipped");
  expect(states()).toEqual(["taken", "cleared", "skipped"]);
});

test("a logged dose whose Today can't be read again offers no dose until it can", async ({
  page,
  rufi,
}) => {
  await rufi.family(
    metforminAt("08:00", "20:00"),
    layout([{ kind: "doses", size: "large", style: "visual" }]),
  );
  await rufi.start();
  const logs = sentLogs(page);
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const doses = main.getByRole("button", { name: /Metformin/ });
  await expect(doses).toHaveCount(2);
  let down = true;
  await page.route("**/api/people/asha/today", (route) =>
    down
      ? route.fulfill({ status: 500, json: { error: "Today can't be read" } })
      : route.continue(),
  );
  await doses.first().click();
  const retry = main.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  await expect(doses).toHaveCount(0);
  await expect(main).not.toContainText("0/2");
  await expect(main).not.toContainText("Nothing waiting today");
  // Nothing kept to stand in for it.
  await page.reload();
  await expect(retry).toBeVisible();
  await expect(main).not.toContainText("Nothing waiting today");

  await open(page, "record/medicine_use");
  const today = page.getByRole("region", { name: /^Today/ });
  await expect(retry).toBeVisible();
  await expect(today).toHaveCount(0);
  down = false;
  await retry.click();
  await expect(today.getByText(/^Taken \d/)).toHaveCount(1);
  // The same on Medicines, with a day already read.
  down = true;
  await today.getByRole("button", { name: "Undo" }).click();
  await expect(retry).toBeVisible();
  await expect(today).toHaveCount(0);

  await page.goto(rufi.link());
  await expect(retry).toBeVisible();
  down = false;
  await retry.click();
  await expect(
    main.getByRole("button", { name: /08:00, Take$/ }),
  ).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(logs.map(({ state }) => state)).toEqual(["taken", "cleared"]);
});

/** Holds the requests to a path while `shut()`, until `open()`. */
async function gate(page: Page, path: string) {
  let opened = Promise.resolve();
  let open = () => {};
  await page.route(path, async (route) => {
    await opened;
    return route.fallback();
  });
  return {
    shut: () => {
      opened = new Promise((resolve) => {
        open = resolve;
      });
    },
    open: () => {
      open();
    },
  };
}

test("a dose still being logged stays so on Medicines, and once logged is never offered or sent again", async ({
  page,
  rufi,
}) => {
  await rufi.family(metforminAt("08:00"), layout([{ kind: "doses" }]));
  await rufi.start();
  const logs = sentLogs(page);
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const today = page.getByRole("region", { name: /^Today/ });
  const button = (name: string) => today.getByRole("button", { name });
  let down = false;
  await page.route("**/api/people/asha/today", (route) =>
    down
      ? route.fulfill({ status: 500, json: { error: "Today can't be read" } })
      : route.continue(),
  );
  const post = await gate(page, "**/api/people/asha/doses");
  post.shut();
  await main.getByRole("button", { name: /08:00, Take$/ }).click();
  await main.getByRole("link", { name: "Open Today’s Doses" }).press("Enter");
  await expect(button("Take")).toBeDisabled();
  await expect(button("Skip")).toBeDisabled();
  await expect(main.getByRole("alert")).toHaveCount(0);

  // It is logged, and only Today is missing.
  down = true;
  post.open();
  const retry = main.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  await expect(today).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Try again" })).toHaveCount(0);
  down = false;
  await retry.click();
  await expect(button("Undo")).toBeEnabled();
  expect(logs.map(({ state }) => state)).toEqual(["taken"]);
});

test("a logged dose waits for Today on every page, also when none was reading it", async ({
  page,
  rufi,
}) => {
  await rufi.family(metforminAt("08:00"), layout([{ kind: "doses" }]));
  await rufi.start();
  const logs = sentLogs(page);
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const today = page.getByRole("region", { name: /^Today/ });
  const button = (name: string) => today.getByRole("button", { name });
  const read = await gate(page, "**/api/people/asha/today");
  const post = await gate(page, "**/api/people/asha/doses");
  const answered = () => page.waitForResponse("**/api/people/asha/doses");
  const take = main.getByRole("button", { name: /08:00, Take$/ });
  await expect(take).toBeVisible();

  read.shut();
  const taken = answered();
  await take.click();
  await taken;
  await main.getByRole("link", { name: "Open Today’s Doses" }).press("Enter");
  await expect(button("Take")).toBeDisabled();
  await expect(button("Skip")).toBeDisabled();
  await expect(main.getByRole("alert")).toHaveCount(0);
  read.open();
  await expect(button("Undo")).toBeEnabled();

  // Logged while a page without doses is open: nothing reads Today then.
  post.shut();
  const cleared = answered();
  await button("Undo").click();
  await page.getByRole("link", { name: "Follow-ups" }).click();
  await expect(today).toHaveCount(0);
  read.shut();
  post.open();
  await cleared;
  await page.getByRole("link", { name: "Focus", exact: true }).click();
  await expect(main.getByRole("region")).toContainText("Pending");
  await expect(main.getByRole("button", { name: /08:00/ })).toHaveCount(0);
  read.open();
  await expect(take).toBeEnabled();
  expect(logs.map(({ state }) => state)).toEqual(["taken", "cleared"]);
});

test("a dose left unanswered says its day once its time changes, also the same day", async ({
  page,
  rufi,
}) => {
  await rufi.family(metforminAt("08:00"), layout([{ kind: "doses" }]));
  await rufi.start();
  const logs = sentLogs(page);
  await page.route("**/doses", (route) => route.abort());
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  await main.getByRole("button", { name: /08:00, Take$/ }).click();
  await expect(main.getByRole("alert")).toHaveText(
    "08:00 Metformin · Not sure it was logged",
  );
  await page.unroute("**/doses");
  await page.route("**/api/people/asha/today", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { doses: object[] };
    const doses = body.doses.map((dose) => ({ ...dose, at: "14:00" }));
    await route.fulfill({ response, json: { ...body, doses } });
  });
  await page.reload();
  const day = Number(logs[0]?.doseAt.slice(8, 10));
  const dated = new RegExp(
    `^${String(day)} .*, 08:00 Metformin · Not sure it was logged$`,
  );
  await expect(main.getByRole("alert")).toHaveText(dated);
  await expect(
    main.getByRole("button", { name: /14:00, Take$/ }),
  ).toBeEnabled();
  await main.getByRole("link", { name: "Open Today’s Doses" }).press("Enter");
  await expect(main.getByRole("alert")).toHaveText(dated);
  await expect(
    page
      .getByRole("region", { name: /^Today/ })
      .getByRole("button", { name: "Take" }),
  ).toBeEnabled();
});

test("a dose left unanswered can be sent again the next day, and leaves that day's dose alone", async ({
  page,
  rufi,
}) => {
  await rufi.family(metforminAt("08:00"), layout([{ kind: "doses" }]));
  await rufi.start();
  const logs = sentLogs(page);
  const day = await yesterdayFirst(page);
  let lost = true;
  await page.route("**/doses", (route) =>
    lost ? route.abort() : route.continue(),
  );
  await page.clock.setFixedTime(Date.now() - 86_400_000);
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const take = main.getByRole("button", { name: /08:00, Take$/ });
  await take.click();
  await expect(main.getByRole("alert")).toHaveText(
    "08:00 Metformin · Not sure it was logged",
  );

  day.past = false;
  lost = false;
  await page.clock.setFixedTime(Date.now());
  const yesterdays = new RegExp(
    `^${String(Number(day.yesterday.slice(8)))} .*, 08:00 Metformin · Not sure it was logged$`,
  );
  await page.reload();
  await expect(main.getByRole("alert")).toHaveText(yesterdays);
  await expect(take).toBeVisible();
  await open(page, "record/medicine_use");
  await expect(main.getByRole("alert")).toHaveText(yesterdays);
  const taken = page
    .getByRole("region", { name: /^Today/ })
    .getByRole("button", { name: "Take" });
  await expect(taken).toBeEnabled();

  await page.goto(rufi.link());
  await main.getByRole("button", { name: "Try again" }).click();
  await expect(main.getByRole("alert")).toHaveCount(0);
  await expect(take).toBeVisible();
  expect(logs).toHaveLength(2);
  expect(logs[1]).toEqual(logs[0]);
  expect(logs[0]).toMatchObject({
    doseAt: `${day.yesterday}T08:00`,
    state: "taken",
  });
});

test("a style picked in Add to Focus keeps a size changed elsewhere, and the keyboard goes on from the card", async ({
  page,
  rufi,
  context,
}) => {
  await rufi.family(
    layout([
      {
        kind: "widget",
        widgetId: "morning-brief",
        size: "wide",
        style: "visual",
      },
    ]),
  );
  await rufi.start();
  const other = await context.newPage();
  await other.goto(rufi.link());
  await page.goto(rufi.link());
  const button = (name: string, on = page) =>
    on.getByRole("main").getByRole("button", { name, exact: true });
  const morning = page
    .getByRole("dialog")
    .getByRole("region", { name: "Morning Brief" });
  const update = morning.getByRole("button", { name: "Update Morning Brief" });
  await button("Edit Focus").click();
  await button("Add").click();
  await morning.getByRole("radio", { name: "Minimal" }).check();

  await button("Edit Focus", other).click();
  await button("Size and style, Morning Brief: Medium", other).click();
  await other.getByRole("menuitemradio", { name: "Large" }).click();
  await expect(morning.getByRole("radio", { name: "Large" })).toBeChecked();
  await expect(morning.getByRole("radio", { name: "Minimal" })).toBeChecked();
  await update.press("Enter");
  await expect(button("Move Morning Brief")).toBeFocused();

  // A save that fails leaves the keyboard on Add.
  await page.route("**/home-layout", (route) =>
    route.request().method() === "PUT" ? route.abort() : route.continue(),
  );
  await button("Add").press("Enter");
  await morning.getByRole("radio", { name: "Medium" }).check();
  await update.press("Enter");
  await expect(button("Add")).toBeFocused();
  await page.unroute("**/home-layout");
  expect(await savedBlocks(page)).toEqual([
    {
      kind: "widget",
      widgetId: "morning-brief",
      size: "large",
      style: "minimal",
    },
  ]);
});

test("a planned visit opens from Coming up without a blank doctor's note", async ({
  page,
  rufi,
}) => {
  await rufi.family(`
    INSERT INTO visits(id,person_id,status,date,doctor,place)
    VALUES('future','asha','planned',date('now','localtime','+4 day')||'T10:30','Dr Iyer','Fern Arch');
    ${layout([{ kind: "upcoming" }])}
  `);
  await rufi.start();
  await page.goto(rufi.link());
  await expect(page.getByRole("heading", { name: "Coming up" })).toBeVisible();
  await page.getByRole("link", { name: "Dr Iyer · Fern Arch" }).click();
  const visit = page.getByRole("region", { name: "Dr Iyer · Fern Arch" });
  await expect(visit.getByRole("definition")).toHaveText([/10:30$/, "Planned"]);
  await expect(
    page.getByRole("heading", { name: "The doctor's words" }),
  ).toHaveCount(0);
});
