// The pictures an AI looks at before a person sees its widget: any widget,
// at every size it is for, in light and dark, at twice the pixels. The
// renderer is built in memory and drawn in a blank page, so nothing runs
// beside it: no server, no record.
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
  type Providers,
  SIZES,
  type WidgetSize,
  type WidgetSpec,
} from "@rufi/widgets";
import { build } from "vite";

/** What the built preview (src/widgets/preview.tsx) puts on the page. */
declare global {
  const rufiWidgets: {
    show: (
      element: Element,
      card: Card,
      handlers?: {
        onDose?: (
          dose: { medicineId: string; time: string },
          state: "taken" | "cleared",
        ) => void;
        onNavigate?: (url: string) => void;
      },
    ) => (providers: Providers) => void;
  };
}

type Appearance = "light" | "dark";

export interface Card {
  spec: WidgetSpec;
  size: WidgetSize;
  providers: Providers;
  localState?: Record<string, string>;
}

let script: Promise<string> | undefined;

/** The renderer as one script, built once for all the pictures of a run. */
const previewScript = () =>
  (script ??= (async () => {
    const built = await build({
      configFile: false,
      publicDir: false,
      logLevel: "error",
      define: { "process.env.NODE_ENV": '"production"' },
      build: {
        write: false,
        lib: {
          entry: join(import.meta.dirname, "../src/widgets/preview.tsx"),
          formats: ["iife"],
          name: "rufiWidgets",
        },
      },
    });
    const [output] = (Array.isArray(built) ? built : [built]).flatMap(
      (result) => ("output" in result ? result.output : []),
    );
    if (output?.type !== "chunk") {
      throw new Error("The widget preview didn't build.");
    }
    return output.code;
  })());

/** A page with this body, and the renderer ready to draw in it. */
export async function openPreview(page: Page, body: string): Promise<void> {
  await page.setContent(
    `<!doctype html><html lang="en"><title>Widgets</title><style>body{margin:0}</style><body>${body}</body></html>`,
  );
  await page.addScriptTag({ content: await previewScript() });
}

/** Draws each card into the element with its place in the list as `data-card`. */
export const drawCards = (page: Page, cards: readonly Card[]) =>
  page.evaluate((all) => {
    for (const [at, card] of (JSON.parse(all) as Card[]).entries()) {
      const element = document.querySelector(`[data-card="${String(at)}"]`);
      if (!element) throw new Error(`No place for card ${String(at)}`);
      rufiWidgets.show(element, card);
    }
  }, JSON.stringify(cards));

export interface Picture {
  size: WidgetSize;
  appearance: Appearance;
  png: Buffer;
}

/**
 * One picture for each size and appearance. The page needs a
 * `deviceScaleFactor` of 2.
 */
export async function widgetPictures(
  page: Page,
  spec: WidgetSpec,
  providers: Providers,
): Promise<Picture[]> {
  const sizes = spec.sizes ?? (Object.keys(SIZES) as WidgetSize[]);
  const all = sizes.flatMap((size) =>
    (["light", "dark"] as const).map((appearance) => ({ size, appearance })),
  );
  await openPreview(
    page,
    all
      .map(
        ({ appearance }, at) =>
          `<div data-card="${String(at)}" style="color-scheme:${appearance};width:max-content"></div>`,
      )
      .join(""),
  );
  await drawCards(
    page,
    all.map(({ size }) => ({ spec, size, providers })),
  );
  const pictures: Picture[] = [];
  for (const [at, one] of all.entries()) {
    const png = await page
      .locator(`[data-card="${String(at)}"]`)
      .screenshot({ omitBackground: true });
    pictures.push({ ...one, png });
  }
  return pictures;
}
