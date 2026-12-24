import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { compileWidgetSource } from "./compile.ts";
import { ExprContext } from "./expr.ts";
import { WORLDS } from "./palette.ts";
import { sparse } from "./samples.ts";
import { type Json, type JsonObject, isObject, SIZES } from "./spec.ts";
import { LIMITS } from "./validate.ts";

const source = async (name: string) =>
  JSON.parse(
    await readFile(new URL(`sources/${name}.json`, import.meta.url), "utf8"),
  ) as JsonObject;
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** The widget a source makes, or a failure that shows its mistakes. */
function compiled(given: JsonObject) {
  const made = compileWidgetSource(given);
  if (!made.ok) throw new Error(JSON.stringify(made.errors, null, 2));
  return made;
}
const errors = (given: JsonObject) => {
  const made = compileWidgetSource(given);
  return made.ok ? [] : made.errors;
};
/** Every node of one type, wherever it is. */
function all(value: unknown, type: string): JsonObject[] {
  if (Array.isArray(value)) return value.flatMap((each) => all(each, type));
  if (!isObject(value)) return [];
  const inside = Object.values(value).flatMap((each) => all(each, type));
  return value["type"] === type ? [value, ...inside] : inside;
}
const small = (root: Json, more: JsonObject = {}) => ({
  id: "test",
  title: "Test",
  root,
  ...more,
});

test("Health Signals from under 1 KB of source", async () => {
  const short = await source("health-signals");
  expect(size(short)).toBeLessThan(1000);
  const { spec } = compiled(short);
  expect(spec).toMatchObject({
    v: 1,
    sizes: ["medium", "large"],
    defaultLocalState: { tab: "steps" },
  });
  expect(all(spec, "button").map(({ action }) => action)).toMatchObject(
    ["steps", "sleep", "resting_heart_rate", "hrv_sdnn"].map((value) => ({
      op: "setTab",
      key: "tab",
      value,
    })),
  );
  expect(all(spec, "sparkChart").map(({ mode }) => mode)).toEqual([
    "bars",
    "bars",
    "area",
    "area",
  ]);
  expect(compiled(short)).toEqual(compiled(short));
});

test("an HbA1c trend from under 1 KB of source, for every size", async () => {
  const short = await source("hba1c-trend");
  expect(size(short)).toBeLessThan(1000);
  const { spec, data } = compiled(short);
  expect(data).toEqual(["a1c"]);
  expect(spec.sizes).toEqual(Object.keys(SIZES));
  const charts = all(spec, "sparkChart");
  expect(charts).toHaveLength(3);
  for (const chart of charts) {
    expect(chart).toMatchObject({
      series: "$data.a1c.values",
      dates: "$data.a1c.dates",
      band: { low: "$data.a1c.low", high: "$data.a1c.high" },
    });
  }
});

test("a result printed as <5.7% stays those words and never becomes a number", () => {
  const values = new ExprContext({ providers: sparse });
  expect(values.text("$data.a1c.text")).toBe("<5.7%");
  expect(values.series("$data.a1c.values")).toEqual([5.4, null]);
  expect(values.number("$data.a1c.low")).toBeNull();
  expect(values.number("$data.a1c.high")).toBe(5.7);
});

test("plain nodes take Rufi's names, and an author's own parts", () => {
  const { spec } = compiled(
    small(
      [
        { type: "stat", name: "Steps", value: "$signals.today.steps" },
        {
          type: "text",
          content: "$local.tab",
          color: "if($local.tab == 'sleep', 'tint', sleep.tint)",
        },
        { type: "icon", name: "sleep", color: "tint/20" },
      ],
      {
        look: { world: "steps" },
        defaultLocalState: { tab: "sleep" },
        defs: {
          stat: {
            type: "vstack",
            children: [
              { type: "text", style: "note", content: "@{name} today" },
              { type: "text", style: "reading", content: "@value" },
            ],
          },
        },
      },
    ),
  );
  const [name, value, tab] = all(spec, "text");
  expect(name).toMatchObject({ content: "Steps today", size: 11 });
  expect(value).toMatchObject({
    content: "$signals.today.steps",
    weight: "bold",
  });
  expect(tab?.["color"]).toBe(
    "if($local.tab == 'sleep', '#4F46E5|#A5ADFB', '#247B8C|#5AC8D8')",
  );
  expect(all(spec.root, "icon")).toMatchObject([
    { name: "moon.stars.fill", color: "#4F46E533|#A5ADFB33" },
  ]);
});

test("the common mistakes all come back at once, each with its place and a fix", () => {
  const found = errors(
    small(
      [
        { type: "text", content: "Hi", colour: "ink" },
        { type: "text", content: "Hi", color: "tealish" },
        { type: "text", content: "Hi", weight: "bolder" },
        { type: "text", content: "$signals.today.stpes" },
        { type: "icon", name: "figure.sleeping" },
        { type: "text", content: "if($medium, You're ahead, Behind)" },
        {
          type: "sparkChart",
          series: "$signals.today.stepsWeek",
          colors: ["tint"],
          mode: "bar",
        },
        { type: "vstack", alignment: "left", children: [] },
        { type: "metricTabs", key: "tab" },
        { type: "metricWeek", selected: "tabb" },
        { type: "metricRow", metrics: ["steps", "slep"] },
        { type: "txt", content: "Hi" },
        {
          type: "button",
          action: { kind: "hook", name: "doses.log", value: "taken" },
          child: { type: "text", content: "Take" },
        },
      ],
      { widgetURL: "rufi://signal/step" },
    ),
  );
  const expected: [path: string, problem: string, fix: string][] = [
    ["widgetURL", "unknown_route", "rufi://signal/steps"],
    ["root[0].colour", "unknown_property", "color"],
    ["root[1].color", "unknown_colour", "tint"],
    ["root[2].weight", "unknown_weight", "bold"],
    ["root[3].content", "unknown_data", "$signals.today.steps"],
    ["root[4].name", "unknown_icon", "sleep"],
    ["root[5].content", "bad_expression", "’"],
    ["root[6].mode", "unknown_mode", "bars"],
    ["root[7].alignment", "unknown_alignment", "leading"],
    ["root[9].expr", "unknown_tab_key", "tab"],
    ["root[10].metrics[1]", "unknown_metric", "sleep"],
    ["root[11].type", "unknown_node", "text"],
    ["root[12].action", "health_write", "doseAction"],
  ];
  for (const [path, problem, fix] of expected) {
    const error = found.find((each) => each.path === path);
    expect(error, path).toMatchObject({ problem });
    expect([error?.try].flat().join(" "), path).toContain(fix);
  }
});

test("a def that uses itself, or misses a part, is a mistake and not a loop", () => {
  const loop = { type: "vstack", children: [{ type: "again" }] };
  expect(errors(small({ type: "again" }, { defs: { again: loop } }))).toEqual([
    expect.objectContaining({ problem: "def_loop" }),
  ]);
  const stat = { type: "text", content: "@value" };
  expect(
    errors(small({ type: "stat", valeu: "1" }, { defs: { stat } })),
  ).toMatchObject([
    { path: "root.value", problem: "missing_property" },
    { path: "root.valeu", problem: "unknown_property", try: ["value"] },
  ]);
});

test("a source names its colours, so a hex value can't judge a reading", () => {
  expect(
    errors(small({ type: "text", content: "Hi", color: "#16A34A" })),
  ).toMatchObject([{ path: "root.color", problem: "raw_colour" }]);
});

test("a source nested past any limit is refused, and its neighbours still checked", () => {
  for (const levels of [1250, 100_000]) {
    const deep = JSON.parse(
      `${'{"type":"card","child":'.repeat(levels)}{"type":"text","content":"Hi"}${"}".repeat(levels)}`,
    ) as Json;
    const found = errors(
      small(
        [deep, { type: "deep" }, { type: "text", content: "Hi", colour: 1 }],
        {
          defs: { deep },
        },
      ),
    );
    expect(found.map(({ problem }) => problem)).toEqual([
      "too_deep",
      "unknown_property",
    ]);
    expect(found[0]?.path).toMatch(/^root\[0\](\.child)+$/);
    expect(found[1]?.path).toBe("root[2].colour");
  }
});

test("a few defs that multiply stop at the limit instead of filling memory", () => {
  const names = ["a", "b", "c", "d", "e", "f"];
  /** Each def uses the next one many times over. */
  const defs = (use: (next: string) => Json, last: Json) =>
    Object.fromEntries(
      names.map((name, at) => {
        const next = names[at + 1];
        return [name, next === undefined ? last : use(next)];
      }),
    );
  const nodes = defs(
    (next) => ({
      type: "hstack",
      children: Array.from({ length: 40 }, () => ({ type: next })),
    }),
    { type: "text", content: "Hi" },
  );
  expect(errors(small({ type: "a" }, { defs: nodes }))).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: "root", problem: "too_many_nodes" }),
    ]),
  );
  const words = defs((next) => ({ type: next, x: "@{x}".repeat(100) }), {
    type: "text",
    content: "@x",
  });
  expect(errors(small({ type: "a", x: "Hi" }, { defs: words }))).toMatchObject([
    { problem: "bad_expression" },
  ]);
  const lists = defs(
    (next) => ({ type: next, x: Array.from({ length: 40 }, () => "@x") }),
    { type: "progressBar", fraction: "1", colors: "@x" },
  );
  expect(
    errors(small({ type: "a", x: "tint" }, { defs: lists })).map(
      ({ problem }) => problem,
    ),
  ).toContain("too_large");
});

test("a widget of many small parts of the author's own is within the limit", () => {
  const chain = { a: { type: "b" }, b: { type: "c" }, c: { type: "d" } };
  const d = { type: "e" };
  const e = { type: "text", content: "Hi" };
  const root = Array.from({ length: 120 }, () => ({ type: "a" }));
  expect(errors(small(root, { defs: { ...chain, d, e } }))).toEqual([]);
});

test("a special property name is an unknown property, not a hidden setting", () => {
  const card = JSON.parse(
    '{"type":"card","__proto__":{"padding":-10},"child":{"type":"text","content":"Hi"}}',
  ) as Json;
  expect(errors(small(card))).toMatchObject([
    { path: "root.__proto__", problem: "unknown_property" },
  ]);
  const list = { type: "forEach", source: "constructor" };
  expect(
    errors(small({ ...list, child: { type: "text", content: "Hi" } })),
  ).toMatchObject([{ path: "root.source", problem: "unknown_data" }]);
  const part = { type: "text", content: "@constructor" };
  expect(errors(small({ type: "part" }, { defs: { part } }))).toMatchObject([
    { path: "root.constructor", problem: "missing_property" },
  ]);
});

test("a part shared by many defs is looked at a bounded number of times", () => {
  let visits = 0;
  // Counts each time anything asks what the innermost part is.
  const leaf: JsonObject = Object.defineProperty({ content: "Hi" }, "type", {
    enumerable: true,
    get: () => {
      visits += 1;
      return "text";
    },
  });
  const names = ["a", "b", "c", "d", "e"];
  const uses = names.map((name, at): [string, Json] => [
    name,
    {
      type: names[at + 1] ?? "f",
      // Without a type, this is no node: a mistake, and never a way in.
      x: { children: Array.from({ length: 26 }, () => "@x") },
    },
  ]);
  const f = { type: "zstack", children: ["@x"] };
  const found = errors(
    small({ type: "a", x: leaf }, { defs: { ...Object.fromEntries(uses), f } }),
  );
  expect(found.map(({ problem }) => problem)).toEqual([
    "missing_property",
    "too_large",
  ]);
  // One by one there would be 26 to the power of 5: about 12 million.
  expect(visits).toBeLessThan(LIMITS.bytes);
});

test("a colour or icon is named in what an if comes to, not in what it asks", () => {
  const asks = "if($medium, 'sleep', 'steps') == 'sleep'";
  const { spec } = compiled(
    small([
      {
        type: "badge",
        text: "Hi",
        fill: `if(${asks}, 'tint', 'ink')`,
        icon: `if(${asks}, sleep, if($large, 'heart', steps))`,
      },
    ]),
  );
  const [badge] = all(spec, "badge");
  const read = (field: string, medium: boolean) =>
    new ExprContext({ providers: { medium, large: true } }).text(
      JSON.stringify(badge?.[field]).slice(1, -1),
    );
  const { tint, ink } = WORLDS.plain;
  expect([read("fill", true), read("fill", false)]).toEqual([tint, ink]);
  expect([read("icon", true), read("icon", false)]).toEqual([
    "moon.stars.fill",
    "heart.fill",
  ]);
});

test("a def used twice is checked with each use's own condition", () => {
  const when = (expr: string, child: Json) => ({ type: "when", expr, child });
  const section = {
    type: "zstack",
    children: [
      when("$medium", {
        type: "forEach",
        source: "$doses.today.items",
        child: { type: "doseAction" },
      }),
      when("@condition", {
        type: "card",
        fill: { color: "surface" },
        child: { type: "text", content: "Hi" },
      }),
    ],
  };
  const used = (...conditions: string[]) =>
    errors(
      small(
        conditions.map((condition) => ({ type: "section", condition })),
        { defs: { section } },
      ),
    );
  const covered = [
    { path: "defs.section.children[1]", problem: "covers_dose" },
  ];
  expect(used("!$medium", "$medium")).toMatchObject(covered);
  expect(used("$medium", "!$medium")).toMatchObject(covered);
  expect(used("!$medium", "!$medium")).toEqual([]);
});

test("the iPhone's tests draw the HbA1c trend this compiler makes", async () => {
  const kept = new URL(
    "../../../apps/ios/RufiTests/Fixtures/hba1c-trend.json",
    import.meta.url,
  );
  const { spec } = compiled(await source("hba1c-trend"));
  expect(JSON.parse(await readFile(kept, "utf8"))).toEqual(spec);
});
