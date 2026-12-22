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

test("nothing in a design can be drawn over a dose", () => {
  const doses = {
    type: "forEach",
    source: "$doses.today.items",
    limit: 3,
    child: { type: "doseAction" },
  };
  const card = { type: "card", fill: { color: "surface" }, child: text() };
  const pile = (...children: Json[]) => widget({ type: "zstack", children });
  const when = (expr: string, child: Json) => ({ type: "when", expr, child });
  expect(problems(pile(doses, card))).toEqual(["root.children[1] covers_dose"]);
  expect(problems(pile(when("$small", doses), card))).toEqual([
    "root.children[1] covers_dose",
  ]);
  expect(
    problems(
      widget({
        type: "vstack",
        children: [doses, { ...card, offsetY: -40 }],
      }),
    ),
  ).toEqual(["root.children[1] covers_dose"]);
  // Behind the doses, or in their place when there are none, is fine.
  expect(problems(pile(card, doses))).toEqual([]);
  for (const [one, other] of [
    ["$doses.today.hasDoses && !$doses.today.allDone", "$doses.today.allDone"],
    ["$doses.today.hasDoses", "!exists($doses.today)"],
    ["$local.tab == 'doses'", "$local.tab == 'sleep'"],
  ] as const) {
    const spec = pile(when(one, doses), when(other, card));
    expect(
      problems({ ...spec, defaultLocalState: { tab: "doses" } }),
      other,
    ).toEqual([]);
  }
  expect(problems(pile(when("$small", doses), when("!$large", card)))).toEqual([
    "root.children[1] covers_dose",
  ]);
});

test("a colour or icon that depends on something is a known one either way", () => {
  const state = { defaultLocalState: { paint: "accent" } };
  const badge = (fill: string) =>
    widget({ type: "badge", text: "Hi", fill }, state);
  for (const fill of [
    "$local.paint",
    "${local.paint}",
    "if(true, $local.paint, 'accent')",
    "if($small, 'accent', if($medium, 'soft', ${local.paint}))",
  ]) {
    expect(problems(badge(fill)), fill).toEqual(["root.fill unknown_colour"]);
  }
  expect(
    problems(badge("if($small, 'accent', if($medium, 'soft', '#1F7A8C'))")),
  ).toEqual([]);
  expect(
    problems(
      widget(
        { type: "icon", name: "if($small, 'heart.fill', $local.paint)" },
        state,
      ),
    ),
  ).toEqual(["root.name unknown_icon"]);
});

test("a widget nested past any limit is refused, and its neighbours still checked", () => {
  for (const levels of [1250, 100_000]) {
    const deep = JSON.parse(
      `${'{"type":"card","child":'.repeat(levels)}{"type":"text","content":"Hi"}${"}".repeat(levels)}`,
    ) as Json;
    const wrong = text({ colour: "accent" });
    const spec = widget({ type: "vstack", children: [deep, wrong], deep });
    const found = problems(spec);
    expect(found).toHaveLength(3);
    expect(found[0]).toMatch(/^root\.children\[0\](\.child)+ too_deep$/);
    expect(found.slice(1)).toEqual([
      "root.children[1].colour unknown_property",
      "root.deep unknown_property",
    ]);
    // What was written is told in short, so the answer can be sent.
    expect(JSON.stringify(validateRuntimeSpec(spec)).length).toBeLessThan(2000);
  }
});

test("limits are the iPhone's own: bytes, finite numbers, no hidden characters", () => {
  const tab = (value: string) =>
    widget(text(), { defaultLocalState: { value } });
  expect(problems(tab("睡".repeat(21)))).toEqual([]);
  expect(problems(tab("睡".repeat(22)))).toEqual([
    "defaultLocalState.value wrong_type",
  ]);
  const path = (x: string) =>
    widget({ type: "vectorPath", path: `M 0 0 L ${x} 100 Z` });
  expect(problems(path("9".repeat(300)))).toEqual([]);
  expect(problems(path("9".repeat(320)))).toEqual(["root.path bad_path"]);
  const ask = (prompt: string) =>
    widget(text(), { widgetURL: `rufi://chat?prompt=${prompt}` });
  expect(problems(ask("%E7%9D%A1"))).toEqual([]);
  expect(problems(ask("Hi%E2%80%8B"))).toEqual(["widgetURL unknown_route"]);
});

test("a name every JavaScript object has is only an unknown name", () => {
  const list = { type: "forEach", source: "constructor", child: text() };
  expect(problems(widget(list))).toEqual(["root.source unknown_data"]);
  const chart = {
    type: "sparkChart",
    colors: ["accent"],
    series: "$local.tab",
  };
  expect(
    problems(widget(chart, { defaultLocalState: { tab: "steps" } })),
  ).toEqual(["root.series unknown_data"]);
});

test("two conditions only rule each other out when no value meets both", () => {
  const doses = {
    type: "forEach",
    source: "$doses.today.items",
    child: { type: "doseAction" },
  };
  const pile = (one: string, other: string) =>
    widget(
      {
        type: "zstack",
        children: [
          { type: "when", expr: one, child: doses },
          { type: "when", expr: other, child: text() },
        ],
      },
      { defaultLocalState: { tab: "a" } },
    );
  for (const [one, other] of [
    ["$medium == true", "$medium == 1"],
    ["$medium == false", "$medium == 0"],
    ["$medium == 1", "$medium == 'true'"],
    ["$local.tab == 1", "$local.tab == '1.0'"],
    ["$medium == true", "$large == false"],
  ] as const) {
    expect(problems(pile(one, other)), `${one}, ${other}`).toEqual([
      "root.children[1] covers_dose",
    ]);
  }
  for (const [one, other] of [
    ["$medium == true", "$medium == 0"],
    ["$local.tab == 'a'", "$local.tab == 'b'"],
    ["$local.tab == '1'", "$local.tab == 2"],
  ] as const) {
    expect(problems(pile(one, other)), `${one}, ${other}`).toEqual([]);
  }
});

test("a dose has room for its time, name and button", () => {
  const doses = (more: JsonObject = {}) => ({
    type: "vstack",
    children: [
      {
        type: "forEach",
        source: "$doses.today.items",
        limit: 3,
        child: { type: "doseAction" },
      },
    ],
    ...more,
  });
  const row = (...children: Json[]) => widget({ type: "hstack", children });
  const ring = { type: "ringGauge", fraction: "1", colors: ["accent"] };
  const grid = (columns: number) =>
    widget({ type: "grid", columns, children: [doses()] });
  for (const narrow of [
    widget(doses({ width: 65 })),
    row(text(), doses({ width: 65 })),
    // Words may take all the room there is.
    row(text(), doses()),
    row(doses({ paddingH: 90 })),
    row({ type: "vstack", width: 200, children: [text()] }, doses()),
    grid(3),
  ]) {
    const found = problems(narrow);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/narrow_dose$/);
  }
  for (const wide of [
    row(ring, doses()),
    row({ type: "vstack", width: 120, children: [text()] }, doses()),
    row({ type: "spacer" }, doses()),
    grid(2),
  ]) {
    expect(problems(wide)).toEqual([]);
  }
});
