import type { Tile } from "@rufi/contracts/record";
import { expect, it } from "vitest";
import { contextForTile } from "./tile-words.ts";

const allergies = (more: Partial<Tile> = {}): Tile => ({
  kind: "allergy",
  count: 0,
  now: 0,
  names: [],
  ...more,
});
const says = (tile: Tile | undefined) => contextForTile(tile, "None recorded");

it("says there are no allergies only when the person did", () => {
  // Not read yet, then read with nothing in it.
  expect(says(undefined)).toBe("");
  expect(says(allergies())).toBe("None recorded");
  expect(says(allergies({ noneKnown: "2026-10-04" }))).toBe(
    "None known · 4 Oct 2026",
  );
  // One whose state isn't known is no "0 active".
  expect(says(allergies({ count: 1 }))).toBe("1 recorded");
  expect(says(allergies({ count: 2, now: 1 }))).toBe("1 active");
});
