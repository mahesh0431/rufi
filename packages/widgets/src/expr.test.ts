import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { ExprContext, validateExpression } from "./expr.ts";
import type { ForEachNode, JsonObject } from "./spec.ts";

interface Fixtures {
  context: {
    providers: JsonObject;
    local: Record<string, string>;
    item: JsonObject;
  };
  cases: {
    kind: "text" | "number" | "boolean";
    input: string;
    expected: string | number | boolean | null;
    refused?: true;
  }[];
}

const { context, cases } = JSON.parse(
  await readFile(new URL("expr-fixtures.json", import.meta.url), "utf8"),
) as Fixtures;

test.each(cases)("$kind: $input", ({ kind, input, expected, refused }) => {
  const values = new ExprContext({ ...context, locale: "en-US" });
  const read = {
    text: () => values.text(input),
    number: () => values.number(input),
    boolean: () => values.test(input),
  };
  expect(read[kind]()).toBe(expected);
  const why = validateExpression(input, kind === "text" ? "text" : "value");
  if (refused) expect(why).toEqual(expect.any(String));
  else expect(why).toBeNull();
});

const doses = [
  { id: "c", time: "20:00", open: true },
  { id: "a", time: "08:00", open: false },
  { id: "d", time: null, open: true },
  { id: "b", time: "13:00", open: true },
];
const list: ForEachNode = {
  type: "forEach",
  source: "$doses.today.items",
  sortBy: [{ key: "time" }],
  child: { type: "doseAction" },
};
const page = (more: Partial<ForEachNode>, local: Record<string, string> = {}) =>
  new ExprContext({
    providers: { "doses.today": { items: doses, nextIndex: 2 } },
    local,
  }).page({ ...list, ...more });
const ids = (rows: { id: string }[]) => rows.map(({ id }) => id.slice(3));

test("a list sorts with missing values last, in either direction", () => {
  expect(ids(page({}).rows)).toEqual(["a", "b", "c", "d"]);
  const descending = page({ sortBy: [{ key: "time", direction: "desc" }] });
  expect(ids(descending.rows)).toEqual(["c", "b", "a", "d"]);
});

test("a list opens on the design's page until someone turns it, never past the end", () => {
  const paged = {
    pageSize: 2,
    pageKey: "page",
    pageExpr: "$doses.today.nextIndex / $page.size",
  };
  expect(page(paged)).toMatchObject({ index: 1, last: 1 });
  expect(ids(page(paged, { page: "0" }).rows)).toEqual(["a", "b"]);
  expect(page(paged, { page: "9" }).index).toBe(1);
});

test("a cut list counts the hidden rows its filter asks for", () => {
  expect(page({ pageSize: 1, overflowFilter: "$item.open" }).overflow).toBe(3);
});
