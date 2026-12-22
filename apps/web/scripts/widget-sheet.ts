// Contact sheets of widgets in light and dark, to look a design over in one
// go: `node apps/web/scripts/widget-sheet.ts <folder>`. Fictional data only.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import {
  compileWidgetSource,
  SIZES,
  validateRuntimeSpec,
  type WidgetSpec,
} from "@rufi/widgets";
import { crowded, sparse, usual } from "@rufi/widgets/samples";
import {
  type Card,
  drawCards,
  openPreview,
  widgetPictures,
} from "../e2e/widget-pictures.ts";

const ROOT = join(import.meta.dirname, "../../..");
const json = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(join(ROOT, path), "utf8"));

/** A widget from its short source, or its mistakes. */
async function fromSource(name: string, more = {}): Promise<WidgetSpec> {
  const source = await json(`packages/widgets/src/sources/${name}.json`);
  const made = compileWidgetSource(Object.assign({}, source, more));
  if (!made.ok) throw new Error(JSON.stringify(made.errors, null, 2));
  return made.spec;
}

/** A design the iPhone ships, as it is. */
async function shipped(name: string): Promise<WidgetSpec> {
  const checked = validateRuntimeSpec(
    await json(`apps/ios/RufiWidgetShared/WidgetDesigns/${name}.json`),
  );
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors, null, 2));
  return checked.spec;
}

interface Sheet {
  file: string;
  title: string;
  note: string;
  /** Each row's cards, with a caption under each. */
  rows: (Card & { caption: string })[][];
}

const STYLE = `
  body { background: #e9ebee; font: 13px/1.35 BlinkMacSystemFont, system-ui, sans-serif; color: #1d2126; -webkit-font-smoothing: antialiased; }
  main { width: max-content; padding: 36px 36px 40px; }
  h1 { margin: 0; font-size: 24px; letter-spacing: -.02em; }
  header p { margin: 4px 0 22px; color: #5b6470; }
  .sides { display: flex; gap: 22px; }
  .side { padding: 24px 28px 28px; border-radius: 28px; }
  .light { color-scheme: light; background: linear-gradient(150deg, #fbfbfc, #e7ebf0 60%, #dde3ea); }
  .dark { color-scheme: dark; background: linear-gradient(150deg, #24272d, #15171b 60%, #0c0d10); color: #e8eaed; }
  h2 { margin: 0 0 16px; font-size: 13px; font-weight: 600; opacity: .62; }
  .row { display: flex; gap: 22px; margin-bottom: 20px; }
  .row:last-child { margin-bottom: 0; }
  figure { margin: 0; }
  figcaption { margin-top: 9px; text-align: center; font-size: 11.5px; opacity: .62; }
  [data-card] { border-radius: 24px; }
  .light [data-card] { box-shadow: 0 1px 2px #1d212614, 0 12px 28px #1d21261f; }
  .dark [data-card] { box-shadow: 0 0 0 .5px #ffffff1f, 0 14px 32px #00000080; }
`;

/** How much an author writes, and how much is sent. */
async function weights(name: string, spec: WidgetSpec): Promise<string> {
  const bytes = (value: unknown) =>
    Buffer.byteLength(JSON.stringify(value)).toLocaleString("en-US");
  const source = await json(`packages/widgets/src/sources/${name}.json`);
  return `${bytes(source)} bytes of source, ${bytes(spec)} bytes of widget JSON`;
}

const a1c = await fromSource("hba1c-trend");
const signals = await fromSource("health-signals");
const minimal = { look: { style: "minimal", world: "lab" } };
const plainA1c = await fromSource("hba1c-trend", minimal);
const plainSignals = await fromSource("health-signals", minimal);
const sleep = await shipped("visual-sleep");
const doses = await shipped("minimal-doses-large");
const steps = { spec: signals, providers: usual };
const lab = { spec: a1c, providers: usual };

const SHEETS: Sheet[] = [
  {
    file: "01-mac-visual-signals-light-dark.png",
    title: "Health Signals",
    note: await weights("health-signals", signals),
    rows: [
      [
        { ...steps, size: "large", caption: "Large · Steps" },
        {
          ...steps,
          size: "large",
          localState: { tab: "sleep" },
          caption: "Large · Sleep",
        },
      ],
      [
        { ...steps, size: "medium", caption: "Medium · Steps" },
        {
          ...steps,
          size: "medium",
          localState: { tab: "sleep" },
          caption: "Medium · Sleep",
        },
      ],
      [
        {
          ...steps,
          size: "medium",
          localState: { tab: "resting_heart_rate" },
          caption: "Medium · Resting HR",
        },
        {
          ...steps,
          size: "medium",
          localState: { tab: "hrv_sdnn" },
          caption: "Medium · HRV",
        },
      ],
    ],
  },
  {
    file: "02-mac-hba1c-trend-light-dark.png",
    title: "HbA1c trend",
    note: `${await weights("hba1c-trend", a1c)}. Points spaced by date, on the range the report prints`,
    rows: [
      [
        { ...lab, size: "large", caption: "Large" },
        {
          ...lab,
          providers: crowded,
          size: "large",
          caption: "Large · two years",
        },
      ],
      [
        { ...lab, size: "medium", caption: "Medium" },
        { ...lab, size: "small", caption: "Small" },
        {
          ...lab,
          providers: sparse,
          size: "small",
          caption: "Small · printed as <5.7%",
        },
      ],
    ],
  },
  {
    file: "03-mac-bundled-ios-specs-light-dark.png",
    title: "The iPhone’s own designs",
    note: "visual-sleep.json and minimal-doses-large.json, unchanged, drawn on the Mac",
    rows: [
      [
        {
          spec: sleep,
          providers: usual,
          size: "medium",
          caption: "Sleep · Medium",
        },
        {
          spec: sleep,
          providers: usual,
          size: "small",
          caption: "Sleep · Small",
        },
        {
          spec: sleep,
          providers: sparse,
          size: "small",
          caption: "Small · one night",
        },
      ],
      [
        {
          spec: doses,
          providers: usual,
          size: "large",
          caption: "Today’s Doses · Large",
        },
        {
          spec: doses,
          providers: crowded,
          size: "large",
          caption: "Large · many doses",
        },
      ],
    ],
  },
  {
    file: "extra-minimal.png",
    title: "The minimal look",
    note: "The same two sources with another style",
    rows: [
      [
        {
          spec: plainSignals,
          providers: usual,
          size: "large",
          caption: "Health Signals · Large",
        },
        {
          spec: plainA1c,
          providers: usual,
          size: "large",
          caption: "HbA1c · Large",
        },
      ],
      [
        {
          spec: plainSignals,
          providers: usual,
          size: "medium",
          localState: { tab: "hrv_sdnn" },
          caption: "Health Signals · Medium",
        },
        {
          spec: plainA1c,
          providers: usual,
          size: "medium",
          caption: "HbA1c · Medium",
        },
      ],
    ],
  },
  // A design's awkward days, to look over; not a picture to keep.
  {
    file: "extra-awkward-days.png",
    title: "Awkward days",
    note: "Missing days, no doses, long names",
    rows: [
      ["steps", "sleep"].map((tab) => ({
        spec: signals,
        providers: sparse,
        size: "large",
        localState: { tab },
        caption: `Few readings · ${tab}`,
      })),
      ["resting_heart_rate", "hrv_sdnn"].map((tab) => ({
        spec: signals,
        providers: sparse,
        size: "medium",
        localState: { tab },
        caption: `None, or all zero · ${tab}`,
      })),
      [
        { spec: doses, providers: sparse, size: "large", caption: "No doses" },
        {
          spec: doses,
          providers: crowded,
          size: "large",
          localState: { page: "1" },
          caption: "Page 2",
        },
      ],
      [
        { spec: a1c, providers: {}, size: "medium", caption: "No data" },
        {
          spec: { ...a1c, v: 2 },
          providers: usual,
          size: "small",
          caption: "A newer format",
        },
        {
          spec: a1c,
          providers: crowded,
          size: "small",
          caption: "Two years",
        },
      ],
    ],
  },
];

const side = (sheet: Sheet, dark: boolean, from: number) => {
  let at = from;
  const rows = sheet.rows.map(
    (row) =>
      `<div class="row">${row
        .map(({ caption, size }) => {
          const { width } = SIZES[size];
          return `<figure style="width:${String(width)}px"><div data-card="${String(at++)}"></div><figcaption>${caption.replace("<", "&lt;")}</figcaption></figure>`;
        })
        .join("")}</div>`,
  );
  const name = dark ? "Dark" : "Light";
  return `<section class="side ${name.toLowerCase()}"><h2>${name}</h2>${rows.join("")}</section>`;
};

const folder = process.argv[2];
if (folder === undefined) throw new Error("Name a folder for the sheets.");
await mkdir(folder, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    deviceScaleFactor: 2,
    viewport: { width: 1700, height: 1200 },
  });
  for (const sheet of SHEETS) {
    const cards = sheet.rows.flat();
    await openPreview(
      page,
      `<style>${STYLE}</style><main><header><h1>${sheet.title}</h1><p>${sheet.note}</p></header><div class="sides">${side(sheet, false, 0)}${side(sheet, true, cards.length)}</div></main>`,
    );
    await drawCards(page, [...cards, ...cards]);
    await page
      .locator("main")
      .screenshot({ path: join(folder, sheet.file), animations: "disabled" });
  }
  // The same loop an AI gets: one picture per size and appearance.
  for (const { size, appearance, png } of await widgetPictures(
    page,
    a1c,
    usual,
  )) {
    await writeFile(
      join(folder, `extra-${a1c.id}-${size}-${appearance}.png`),
      png,
    );
  }
} finally {
  await browser.close();
}
