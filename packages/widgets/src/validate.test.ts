import { readdir, readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import type { Json, JsonObject } from "./spec.ts";
import { validateRuntimeSpec } from "./validate.ts";

const DESIGNS = new URL(
  "../../../apps/ios/RufiWidgetShared/WidgetDesigns/",
  import.meta.url,
);

const widget = (root: Json, more: JsonObject = {}) => ({
  id: "test",
  title: "Test",
  root,
  ...more,
});
const problems = (spec: unknown) => {
  const checked = validateRuntimeSpec(spec);
  return checked.ok
    ? []
    : checked.errors.map(({ path, problem }) => `${path} ${problem}`);
};
const text = (more: JsonObject = {}) => ({
  type: "text",
  content: "Hello",
  ...more,
});

test("every design the iPhone ships is valid", async () => {
  for (const name of await readdir(DESIGNS)) {
    const spec: unknown = JSON.parse(
      await readFile(new URL(name, DESIGNS), "utf8"),
    );
    expect({ name, errors: validateRuntimeSpec(spec) }).toMatchObject({
      name,
      errors: { ok: true },
    });
  }
});

test("a design can't write health data or leave Rufi", () => {
  const button = (action: JsonObject) =>
    widget({ type: "button", action, child: text() });
  expect(
    problems(
      button({
        kind: "hook",
        name: "doses.log",
        payload: "metformin@08:00",
        value: "taken",
      }),
    ),
  ).toEqual(["root.action health_write"]);
  expect(problems(widget({ type: "doseAction" }))).toEqual([
    "root misplaced_dose",
  ]);
  for (const url of [
    "https://example.com",
    "rufi://signal/${item.id}",
    "rufi://chat?prompt=",
    "rufi://chat?prompt=a&b=c",
    "rufi://chat?prompt=a#b",
    "rufi://chat?prompt=a%0Ab",
    "rufi://chat?prompt=%ff",
  ]) {
    expect(problems(widget(text(), { widgetURL: url }))).toEqual([
      "widgetURL unknown_route",
    ]);
  }
  expect(
    problems(
      widget(text(), { widgetURL: "rufi://chat?prompt=Show%20my%20HbA1c" }),
    ),
  ).toEqual([]);
});

test("the art only draws", () => {
  const link = { type: "link", url: "rufi://chat", child: text() };
  expect(problems(widget(text(), { backgroundArt: link }))).toEqual([
    "backgroundArt not_in_art",
  ]);
});

test("a list is counted at its fullest page, and only against its own limit", () => {
  const rows = (pageSize: number) =>
    widget({
      type: "forEach",
      source: "$doses.today.items",
      pageSize,
      child: {
        type: "vstack",
        children: Array.from({ length: 11 }, () => text()),
      },
    });
  expect(problems(rows(10))).toEqual([]);
  expect(problems(rows(11))).toEqual(["root too_many_nodes"]);
});

test("the size is measured without whitespace, and the depth is limited", () => {
  const long = (words: number) =>
    widget({
      type: "vstack",
      children: Array.from({ length: words }, () =>
        text({ content: "a".repeat(500) }),
      ),
    });
  expect(problems(long(60))).toEqual([]);
  expect(problems(long(64))).toEqual([" too_large"]);
  const deep = (levels: number): JsonObject =>
    levels === 1 ? text() : { type: "vstack", children: [deep(levels - 1)] };
  expect(problems(widget(deep(12)))).toEqual([]);
  expect(
    problems(widget(deep(13))).map((each) => each.split(" ").at(-1)),
  ).toEqual(["too_deep"]);
});

test("a row's values are only read inside its own list", () => {
  expect(problems(widget(text({ content: "$item.name" })))).toEqual([
    "root.content unknown_data",
  ]);
  const chart = { type: "sparkChart", colors: ["accent"] };
  expect(
    problems(widget({ ...chart, series: "$signals.today.steps" })),
  ).toEqual(["root.series not_a_list"]);
  expect(
    problems(
      widget({
        ...chart,
        series: "$signals.today.stepsWeek",
        mode: "bars",
        baseline: "auto",
      }),
    ),
  ).toEqual(["root.baseline cut_bars"]);
});
