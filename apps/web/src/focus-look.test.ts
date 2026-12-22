import type { HomeBlock } from "@rufi/contracts/home";
import { expect, it } from "vitest";
import { richWidget, sizesOf, withLook } from "./focus-look.ts";

it("saves only the setting that changes, and keeps what was stored", () => {
  const sleep = {
    kind: "signal",
    metric: "sleep",
    when: "available",
    style: "standard",
  } as const;
  // Small and Minimal is how it shows already.
  expect(withLook(sleep, { size: "compact", style: "minimal" })).toEqual(sleep);
  expect(withLook(sleep, { size: "wide" })).toEqual({ ...sleep, size: "wide" });
  expect(withLook(sleep, { style: "visual" })).toEqual({
    ...sleep,
    style: "visual",
  });
  const doses = { kind: "doses" } as const;
  expect(withLook(doses, { style: "visual" })).toEqual({
    kind: "doses",
    style: "visual",
  });
  const morning = { kind: "widget", widgetId: "morning-brief" } as const;
  expect(withLook(morning, { size: "large", style: "visual" })).toEqual({
    ...morning,
    size: "large",
  });
});

it("never gives a card a size or style it doesn't have", () => {
  const steps = { kind: "signal", metric: "steps" } as const;
  expect(withLook(steps, { size: "large", style: "visual" })).toEqual(steps);
  expect(withLook({ kind: "doses" }, { size: "compact" })).toEqual({
    kind: "doses",
  });
  const newer: HomeBlock = { kind: "widget", widgetId: "hydration" };
  expect(richWidget(newer)).toBeUndefined();
  expect(sizesOf(newer)).toEqual([]);
});
