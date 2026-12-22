import { expect, test } from "vitest";
import { type Reading, readingsData } from "./data.ts";
import { ExprContext } from "./expr.ts";
import type { ForEachNode } from "./spec.ts";

/** One reading a day from 1 January, each the number of its day. */
const daily = (count: number): Reading[] =>
  Array.from({ length: count }, (_, at) => ({
    date: new Date(Date.UTC(2026, 0, at + 1)).toISOString().slice(0, 10),
    text: String(at + 1),
    value: at + 1,
    lowValue: at - 9,
  }));
const contextOf = (readings: Reading[]) =>
  new ExprContext({
    providers: { "data.a1c": readingsData(readings, "2026-03-06") },
  });

test("a long history is drawn up to its latest reading, each value with its date", () => {
  const values = contextOf(daily(65));
  expect(values.text("${data.a1c.text} on ${data.a1c.day}")).toBe(
    "65 on 6 Mar",
  );
  const series = values.series("$data.a1c.values");
  const dates = values.words("$data.a1c.dates");
  expect([series.length, series[0], series.at(-1)]).toEqual([64, 2, 65]);
  expect([dates.length, dates[0], dates.at(-1)]).toEqual([
    64,
    "2026-01-02",
    "2026-03-06",
  ]);
  expect(values.series("$data.a1c.lows").at(-1)).toBe(55);
  // The list still turns back to the first of them.
  const list: ForEachNode = {
    type: "forEach",
    source: "$data.a1c.items",
    pageSize: 5,
    pageKey: "page",
    pageExpr: "12",
    child: { type: "spacer" },
  };
  const { rows, last } = values.page(list);
  expect(last).toBe(12);
  expect(rows.at(-1)?.item["text"]).toBe("1");
});

test("a latest reading without a number stays missing at the end of the chart", () => {
  const readings = daily(65);
  const latest = { date: "2026-03-07", text: "<5.7%", value: null };
  const series = contextOf([...readings, latest]).series("$data.a1c.values");
  expect(series).toHaveLength(64);
  expect(series.slice(-2)).toEqual([65, null]);
});
