import { validateRuntimeSpec } from "@rufi/widgets";
import { expect, it } from "vitest";
import {
  RICH_BLOCKS,
  type RichWidget,
  sizesOf,
  STYLES,
} from "../focus-look.ts";
import { designFor, DESIGNS } from "./designs.ts";
import { placeOf } from "./routes.ts";

it("has one of the iPhone's designs for every size and style on Focus", () => {
  const used = new Set<string>();
  for (const widget of Object.keys(RICH_BLOCKS) as RichWidget[]) {
    for (const size of sizesOf(RICH_BLOCKS[widget])) {
      for (const style of STYLES) {
        const spec = designFor(widget, size, style);
        expect(validateRuntimeSpec(spec)).toMatchObject({ ok: true });
        if (spec) used.add(spec.id);
      }
    }
  }
  expect([...used].toSorted()).toEqual([...DESIGNS.keys()].toSorted());
});

it("knows a page for every link in them", () => {
  const links = [
    ...JSON.stringify([...DESIGNS.values()]).matchAll(/"(rufi:[^"]*)"/g),
  ].map(([, link = ""]) => link);
  expect(links.length).toBeGreaterThan(0);
  expect(links.filter((link) => placeOf(link) === null)).toEqual([]);
});
