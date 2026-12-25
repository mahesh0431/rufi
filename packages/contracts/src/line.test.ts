import { expect, it } from "vitest";
import { isComparable } from "./line.ts";

it("compares a value only by a number in its test's unit and a calendar date", () => {
  for (const date of ["2026", "2026-08", "2026-08-12", "2026-08-12T09:30"]) {
    expect(isComparable(6.8, date)).toBe(true);
  }
  expect(isComparable(0, "2026-08-12")).toBe(true);
  for (const [number, date] of [
    [undefined, "2026-08-12"],
    [null, "2026-08-12"],
    [6.8, undefined],
    [6.8, null],
    [6.8, "2026 (date unclear)"],
    [6.8, "last summer"],
  ] as const) {
    expect(isComparable(number, date)).toBe(false);
  }
});
