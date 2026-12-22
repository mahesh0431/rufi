import { expect, it } from "vitest";
import { availableFocus, moveFocus } from "./focus-order.ts";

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

it("offers recorded signals and essentials once, excluding pinned conditional tiles", () => {
  const gallery = availableFocus(
    [{ kind: "signal", metric: "sleep", when: "available" }, { kind: "doses" }],
    ["sleep", "blood_pressure", "workout"],
  );
  expect(gallery.signals).toEqual([
    { kind: "signal", metric: "blood_pressure" },
    { kind: "signal", metric: "workout" },
  ]);
  expect(gallery.essentials).not.toContainEqual({ kind: "doses" });
  expect(gallery.essentials).toContainEqual({ kind: "recent" });
});

it("moves distinct widgets around a hidden signal without changing any look", () => {
  const a = {
    kind: "widget",
    widgetId: "morning-brief",
    size: "large",
    style: "minimal",
  } as const;
  const b = { kind: "widget", widgetId: "custom:1", style: "visual" } as const;
  const hidden = {
    kind: "signal",
    metric: "sleep",
    size: "wide",
    when: "available",
    style: "visual",
  } as const;
  expect(
    moveFocus(
      [a, hidden, b],
      [a, b],
      "widget:custom:1",
      "widget:morning-brief",
    ),
  ).toEqual([b, hidden, a]);
});
