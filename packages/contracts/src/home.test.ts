import { Schema } from "effect";
import { expect, it } from "vitest";
import { HomeLayoutV1, SaveHomeLayout } from "./home.ts";

it("round trips styled pins and opaque widget IDs through save and response schemas", () => {
  const layout = {
    v: 1,
    blocks: [
      { kind: "widget", widgetId: "personal/42", style: "minimal" },
      { kind: "signal", metric: "sleep", style: "visual", when: "available" },
      { kind: "doses", style: "standard" },
    ],
  };
  const save = Schema.decodeUnknownSync(SaveHomeLayout)({
    requestId: "a",
    baseRevision: 1,
    layout,
  });
  expect(Schema.decodeUnknownSync(HomeLayoutV1)(save.layout)).toEqual(layout);
  for (const block of [
    { kind: "widget" },
    { kind: "widget", widgetId: "" },
    { kind: "widget", widgetId: "signals", style: "standard" },
  ]) {
    expect(Schema.is(HomeLayoutV1)({ v: 1, blocks: [block] })).toBe(false);
  }
});
