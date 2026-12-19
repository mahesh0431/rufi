import { expect, it } from "vitest";
import { moveFocus } from "./focus-order.ts";

it("moves visible cards in both directions while retaining conditional slots and signal settings", () => {
  const doses = { kind: "doses" } as const;
  const hidden = {
    kind: "signal",
    metric: "sleep",
    when: "available",
  } as const;
  const steps = { kind: "signal", metric: "steps", size: "wide" } as const;
  const needs = { kind: "needs" } as const;
  const blocks = [doses, hidden, needs, steps];
  const moved = moveFocus(blocks, [doses, needs, steps], "steps", "doses");
  expect(moved).toEqual([steps, hidden, doses, needs]);
  expect(
    moveFocus(moved ?? [], [steps, doses, needs], "steps", "needs"),
  ).toEqual(blocks);
});
