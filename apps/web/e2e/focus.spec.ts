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
  await expect(
    page.getByRole("button", { name: "Ask Rufi", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Edit Focus", exact: true }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page
    .getByRole("button", { name: "Ask Rufi to pin a lab or medicine" })
    .click();
  const box = page.getByRole("textbox", { name: "Message to Rufi" });
  await expect(box).toHaveValue("Pin a lab or medicine to my Focus");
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

test("Focus saves a drag across windows and opens a card-specific draft", async ({
  page,
  rufi,
  context,
}) => {
  await rufi.family(`
    UPDATE medicine_uses SET times = '["08:00"]' WHERE id = 'med-a1';
    INSERT INTO follow_ups (id, person_id, title, due, status)
      VALUES ('fu-focus', 'asha', 'Dental cleaning', '2020-03', 'open');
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
  await expect(firstCard).toHaveText("Today's doses");
  await needs.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit Focus" }).click();
  const tile = page.getByRole("button", {
    name: "Move Needs you",
    exact: true,
  });
  await tile.dragTo(
    page.getByRole("button", { name: "Move Today's doses", exact: true }),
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
  const remove = main.getByRole("button", { name: "Remove Today's doses" });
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
    main.getByRole("region", { name: "Today's doses" }),
  ).toBeVisible();
});

test("signal resizing saves from either control and rolls back a failed save", async ({
  page,
  rufi,
}) => {
  await rufi.family(`
    INSERT INTO home_layouts (person_id, revision, request_id, layout, origin, created_at)
    VALUES ('asha', 1, 'initial', '{"v":1,"blocks":[{"kind":"signal","metric":"steps"}]}', 'mac', '2026-10-05T00:00:00Z');
  `);
  await rufi.start();
  await page.goto(rufi.link());
  const steps = page.getByRole("link", { name: /Steps/ });
  await steps.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Make wide" }).click();
  const edit = page.getByRole("button", { name: "Edit Focus" });
  await edit.click();
  const compact = page.getByRole("button", { name: "Make compact, Steps" });
  const wide = page.getByRole("button", { name: "Make wide, Steps" });
  await expect(compact).toBeEnabled();
  await page.reload();
  await edit.click();
  const save = Promise.withResolvers<undefined>();
  await page.route("**/home-layout", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await save.promise;
    await route.fulfill({ status: 500, json: { error: "Failed" } });
  });
  await compact.click();
  try {
    await expect(wide).toBeDisabled();
  } finally {
    save.resolve(undefined);
  }
  await expect(compact).toBeEnabled();
  await expect(page.getByText("Couldn’t update Focus")).toBeVisible();
  await page.unroute("**/home-layout");
  await compact.click();
  await expect(wide).toBeEnabled();
  await page.reload();
  await steps.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Make wide" })).toBeVisible();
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
  expect(Math.round(stepsBox?.height ?? 0)).toBe(120);
  expect(Math.round(workoutBox?.height ?? 0)).toBe(120);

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
          return document.elementFromPoint(right - 16, bottom - 16) === element;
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

test("widget rows can be added, moved independently and removed across reloads", async ({
  page,
  rufi,
}) => {
  const custom = { kind: "widget", widgetId: "Hydration", style: "minimal" };
  const hidden = {
    kind: "signal",
    metric: "sleep",
    when: "available",
    size: "wide",
    style: "visual",
  };
  await rufi.family(`
    INSERT INTO home_layouts (person_id, revision, request_id, layout, origin, created_at)
      VALUES ('asha',1,'initial','${JSON.stringify({ v: 1, blocks: [custom, hidden] })}','mac','2026-12-21T00:00:00Z');
  `);
  await rufi.start();
  await page.goto(rufi.link());
  const main = page.getByRole("main");
  const button = (name: string) =>
    main.getByRole("button", { name, exact: true });
  await button("Edit Focus").click();
  for (const name of ["Morning Brief", "Health Signals"]) {
    await button("Add").click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name, exact: true })
      .click();
    await expect(button("Move " + name)).toBeEnabled();
  }
  await button("Move Health Signals").dragTo(button("Move Morning Brief"), {
    steps: 12,
  });
  await expect(button("Done")).toBeEnabled();
  await button("Done").click();
  const read = page.waitForResponse(
    (response) =>
      response.url().endsWith("/home-layout") &&
      response.request().method() === "GET",
  );
  await page.reload();
  expect(await (await read).json()).toMatchObject({
    layout: {
      blocks: [
        custom,
        hidden,
        { kind: "widget", widgetId: "signals" },
        { kind: "widget", widgetId: "morning-brief" },
      ],
    },
  });
  await expect(main.getByRole("region", { name: "Hydration" })).toContainText(
    "iPhone widget",
  );
  const widgets = main.getByRole("heading", {
    name: /Morning Brief|Health Signals/,
  });
  await expect(widgets).toHaveText(["Health Signals", "Morning Brief"]);
  await button("Edit Focus").click();
  await button("Remove Health Signals").click();
  await button("Done").click();
  await page.reload();
  await expect(widgets).toHaveText(["Morning Brief"]);
});
