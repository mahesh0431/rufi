// A widget on the Mac, from the short source an AI writes to the pictures it
// looks at, and what a person can press on it.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import {
  compileWidgetSource,
  SIZES,
  validateRuntimeSpec,
  type WidgetNode,
  type WidgetSpec,
} from "@rufi/widgets";
import { DOSES, dosesData, sparse, usual } from "@rufi/widgets/samples";
import {
  type Card,
  drawCards,
  openPreview,
  widgetPictures,
} from "./widget-pictures.ts";

/** What was pressed, kept on the page for the test to read. */
declare const pressed: string[];

test.use({ deviceScaleFactor: 2 });

const ROOT = join(import.meta.dirname, "../../..");
const json = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(join(ROOT, path), "utf8"));

async function fromSource(name: string): Promise<WidgetSpec> {
  const made = compileWidgetSource(
    await json(`packages/widgets/src/sources/${name}.json`),
  );
  if (!made.ok) throw new Error(JSON.stringify(made.errors));
  return made.spec;
}
async function shipped(name: string): Promise<WidgetSpec> {
  const checked = validateRuntimeSpec(
    await json(`apps/ios/RufiWidgetShared/WidgetDesigns/${name}.json`),
  );
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  return checked.spec;
}

/** Draws cards one under another, in one appearance. */
async function draw(page: Page, cards: Card[], appearance = "light") {
  const places = cards
    .map((_, at) => `<div data-card="${String(at)}"></div>`)
    .join("");
  await openPreview(
    page,
    `<main style="color-scheme:${appearance}">${places}</main>`,
  );
  await drawCards(page, cards);
}

test("a tab shows its own signal, and only it", async ({ page }) => {
  const spec = await fromSource("health-signals");
  await draw(page, [{ spec, size: "medium", providers: usual }]);
  const steps = page.getByRole("button", { name: "Steps" });
  const sleep = page.getByRole("button", { name: "Sleep" });
  await expect(steps).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("8,432", { exact: true })).toBeVisible();
  await sleep.click();
  await expect(sleep).toHaveAttribute("aria-pressed", "true");
  await expect(steps).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("7h 38m", { exact: true })).toBeVisible();
  await expect(page.getByText("8,432", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: "7-day Sleep · latest 7h 38m" }),
  ).toBeVisible();
});

test("Take, Undo, pages and links tell who draws the widget", async ({
  page,
}) => {
  const doses = await shipped("minimal-doses-large");
  await openPreview(page, `<div data-card="0"></div>`);
  // Plays the record: a dose pressed is a dose changed.
  const taken = DOSES.map((dose) =>
    dose.name === "Calcium" ? { ...dose, state: "taken" as const } : dose,
  );
  const card: Card = { spec: doses, size: "large", providers: usual };
  const after = { ...usual, "doses.today": dosesData(taken) };
  await page.evaluate(
    ([drawn, changed]) => {
      const first = JSON.parse(drawn) as Card;
      const next = JSON.parse(changed) as Card["providers"];
      const all: string[] = [];
      Object.assign(globalThis, { pressed: all });
      const element = document.querySelector("[data-card]");
      if (!element) throw new Error("No place for the widget");
      const redraw = rufiWidgets.show(element, first, {
        onDose: ({ medicineId, time }, state) => {
          all.push(`${medicineId}@${time} ${state}`);
          redraw(state === "taken" ? next : first.providers);
        },
        onNavigate: (url) => all.push(url),
      });
    },
    [JSON.stringify(card), JSON.stringify(after)] as const,
  );
  const calcium = page.locator('[data-dose="calcium@13:00"]');
  await calcium.getByRole("button", { name: /Take$/ }).click();
  await calcium.getByRole("button", { name: /Undo$/ }).click();
  await expect(calcium.getByRole("button")).toHaveText("Take");
  // The empty part of the widget leads to its own page.
  await page.getByRole("link", { name: /^Open/ }).click({
    position: { x: 169, y: 340 },
  });
  expect(await page.evaluate(() => pressed)).toEqual([
    "calcium@13:00 taken",
    "calcium@13:00 cleared",
    "rufi://medicines",
  ]);
});

/** Draws one widget, and keeps what is pressed on it for `pressedOn`. */
async function drawToPress(page: Page, card: Card) {
  await openPreview(page, `<div data-card="0"></div>`);
  await page.evaluate((drawn) => {
    const all: string[] = [];
    Object.assign(globalThis, { pressed: all });
    const element = document.querySelector("[data-card]");
    if (!element) throw new Error("No place for the widget");
    rufiWidgets.show(element, JSON.parse(drawn) as Card, {
      onDose: ({ medicineId, time }, state) =>
        all.push(`${medicineId}@${time} ${state}`),
      onNavigate: (url) => all.push(url),
    });
  }, JSON.stringify(card));
}
const pressedOn = (page: Page) => page.evaluate(() => pressed);

test("a dose is only logged from a row that can be read", async ({ page }) => {
  const doses: WidgetNode = {
    type: "forEach",
    source: "$doses.today.items",
    filter: "$item.open",
    limit: 1,
    overflowFilter: "false",
    child: { type: "doseAction" },
  };
  const words: WidgetNode = { type: "text", content: "Vitamin D 08:00" };
  const card = (width: number, height: number): WidgetNode => ({
    type: "card",
    width,
    height,
    fill: { color: "surface" },
    child: words,
  });
  const when = (expr: string, child: WidgetNode): WidgetNode => ({
    type: "when",
    expr,
    child,
  });
  const zstack = (...children: WidgetNode[]): WidgetNode => ({
    type: "zstack",
    alignment: "top",
    children,
  });
  const spec = (root: WidgetNode): WidgetSpec => ({
    id: "unreadable",
    title: "Unreadable",
    root,
  });
  // Some are refused before they are drawn; drawn all the same, none may
  // log the dose whose name can't be seen.
  const unreadable: [name: string, problem: string | null, WidgetNode][] = [
    ["covered whole", "covers_dose", zstack(doses, card(314, 40))],
    [
      "covered when two conditions look different",
      "covers_dose",
      zstack(
        when("$medium == true", doses),
        when("$medium == 1", card(314, 40)),
      ),
    ],
    [
      "its name under what spills from a low part",
      null,
      {
        type: "vstack",
        alignment: "leading",
        spacing: 0,
        children: [
          doses,
          {
            type: "vstack",
            alignment: "leading",
            height: 2,
            children: [card(210, 90)],
          },
        ],
      },
    ],
    [
      "its name squeezed out beside other words",
      "narrow_dose",
      {
        type: "hstack",
        children: [words, { type: "vstack", width: 65, children: [doses] }],
      },
    ],
    [
      "cut off by a low part around it",
      null,
      { type: "vstack", height: 14, children: [doses] },
    ],
  ];
  for (const [name, problem, root] of unreadable) {
    await test.step(name, async () => {
      const checked = validateRuntimeSpec(spec(root));
      expect(checked.ok ? null : checked.errors[0]?.problem).toBe(problem);
      await drawToPress(page, {
        spec: spec(root),
        size: "medium",
        providers: usual,
      });
      const take = page.locator("[data-part=dose-control]");
      await expect(take).toHaveCount(1);
      await expect(take).toBeDisabled();
      const box = await take.boundingBox();
      if (!box) throw new Error("The button is drawn");
      for (const x of [3, box.width / 2, box.width - 3]) {
        await page.mouse.click(box.x + x, box.y + box.height / 2);
      }
      await take.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      expect(await pressedOn(page)).toEqual([]);
    });
  }
  await test.step("a row that can be read", async () => {
    await drawToPress(page, {
      spec: spec(zstack(card(314, 60), doses)),
      size: "medium",
      providers: usual,
    });
    await page.getByRole("button", { name: /Take$/ }).click();
    await page.keyboard.press("Enter");
    expect(await pressedOn(page)).toEqual([
      "calcium@13:00 taken",
      "calcium@13:00 taken",
    ]);
  });
});

test("what is painted over a button takes the press, and leads where the widget does", async ({
  page,
}) => {
  const root: WidgetNode = {
    type: "zstack",
    children: [
      {
        type: "link",
        url: "rufi://signals",
        child: { type: "text", content: "Signals", size: 40 },
      },
      {
        type: "card",
        width: 300,
        height: 100,
        fill: { color: "surface" },
        child: { type: "text", content: "Weekly overview" },
      },
    ],
  };
  const spec = { id: "over", title: "Over", widgetURL: "rufi://focus", root };
  await drawToPress(page, { spec, size: "medium", providers: usual });
  await page.mouse.click(169, 60);
  expect(await pressedOn(page)).toEqual(["rufi://focus"]);
});

test("a link that is only an icon says where it leads", async ({ page }) => {
  const link = (url: string, name: string): WidgetNode => ({
    type: "link",
    url,
    child: { type: "icon", name, decorative: false },
  });
  const spec: WidgetSpec = {
    id: "links",
    title: "Links",
    root: {
      type: "hstack",
      children: [
        link("rufi://signals", "figure.walk"),
        link("rufi://signal/sleep", "moon.fill"),
        link("rufi://chat?prompt=Hi", "bubble.left.fill"),
        {
          type: "link",
          url: "rufi://medicines",
          child: { type: "text", content: "Today’s doses" },
        },
      ],
    },
  };
  expect(validateRuntimeSpec(spec)).toMatchObject({ ok: true });
  await draw(page, [{ spec, size: "medium", providers: usual }]);
  await expect(page.locator("section")).toMatchAriaSnapshot(`
    - region "Links":
      - link "Open Signals"
      - link "Open Sleep"
      - link "Open Chat"
      - link "Today’s doses"
  `);
});

test("a missing reading is a dash and never a zero", async ({ page }) => {
  const spec = await fromSource("health-signals");
  const localState = { tab: "resting_heart_rate" };
  const card = { size: "medium", providers: sparse } as const;
  const lab = await fromSource("hba1c-trend");
  await draw(page, [
    { ...card, spec, localState },
    { ...card, spec: lab },
    { ...card, spec: lab, providers: {} },
    { ...card, spec: { ...lab, v: 2 } },
  ]);
  const at = (place: number) => page.locator(`[data-card="${String(place)}"]`);
  await expect(at(0).getByText("—", { exact: true })).toBeVisible();
  await expect(at(0).locator('[data-part="gap"]')).toHaveCount(7);
  await expect(at(0).getByText("0", { exact: true })).toHaveCount(0);
  // Printed as "<5.7%": those words, with no point of its own.
  await expect(at(1).getByText("<5.7%", { exact: true })).toHaveCount(2);
  await expect(at(1).locator('[data-part="point"]')).toHaveCount(1);
  await expect(at(2)).toContainText("No data");
  await expect(at(3)).toHaveText("Update Rufi");
});

test("an older result is never marked as the latest, with or without dates", async ({
  page,
}) => {
  const chart = (series: string, dates?: string): WidgetSpec => ({
    id: "chart",
    title: "Chart",
    root: {
      type: "sparkChart",
      series,
      colors: ["accent"],
      accentLast: true,
      ...(dates === undefined ? {} : { dates }),
    },
  });
  const lab = (dates?: string) => chart("$data.a1c.values", dates);
  const size = "medium";
  await draw(page, [
    // The last result is printed as "<5.7%", so it has no number.
    { spec: lab("$data.a1c.dates"), size, providers: sparse },
    { spec: lab(), size, providers: sparse },
    { spec: lab("$data.a1c.dates"), size, providers: usual },
    { spec: lab(), size, providers: usual },
    // A signal's week shows Friday's reading, and says so beside it.
    { spec: chart("$signals.today.stepsWeek"), size, providers: sparse },
  ]);
  for (const [at, marks] of [0, 0, 1, 1, 1].entries()) {
    const card = page.locator(`[data-card="${String(at)}"]`);
    // Marks are drawn once the chart knows its size.
    await expect(card.locator("svg")).not.toHaveAttribute("width", "0");
    await expect(card.locator("[data-part=latest]")).toHaveCount(marks);
  }
});

test("a widget is readable and named, in light and dark", async ({ page }) => {
  const cards: Card[] = [
    {
      spec: await fromSource("health-signals"),
      size: "large",
      providers: usual,
    },
    { spec: await fromSource("hba1c-trend"), size: "large", providers: usual },
    {
      spec: await shipped("minimal-doses-large"),
      size: "large",
      providers: usual,
    },
  ];
  for (const appearance of ["light", "dark"]) {
    await draw(page, cards, appearance);
    const { violations } = await new AxeBuilder({ page })
      .include("main")
      .analyze();
    expect(violations.map(({ id, nodes }) => [id, nodes[0]?.html])).toEqual([]);
  }
});

test("an AI gets a picture of every size, in light and dark, at twice the pixels", async ({
  page,
}, info) => {
  const spec = await fromSource("hba1c-trend");
  const pictures = await widgetPictures(page, spec, usual);
  expect(
    pictures.map(({ size, appearance }) => `${size} ${appearance}`),
  ).toEqual([
    "small light",
    "small dark",
    "medium light",
    "medium dark",
    "large light",
    "large dark",
  ]);
  for (const { size, appearance, png } of pictures) {
    // A PNG's width and height are its first numbers.
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
      SIZES[size].width * 2,
      SIZES[size].height * 2,
    ]);
    await info.attach(`${size}-${appearance}.png`, {
      body: png,
      contentType: "image/png",
    });
  }
  const [light, dark] = pictures;
  expect(light?.png.equals(dark?.png ?? Buffer.alloc(0))).toBe(false);
});
