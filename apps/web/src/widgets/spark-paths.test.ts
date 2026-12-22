import { expect, test } from "vitest";
import { dateLabels, type SparkInput, sparkPaths } from "./spark-paths.ts";

const chart = (more: Partial<SparkInput>) =>
  sparkPaths({
    values: [],
    mode: "line",
    fit: true,
    reference: null,
    smooth: false,
    spacing: 6,
    width: 200,
    height: 100,
    ...more,
  });

test("a missing day is a gap in the line, a lone day still shows, and zero is a tick", () => {
  const line = chart({ values: [5, null, 6, 7] });
  expect(line.gaps.map(({ at }) => at)).toEqual([1]);
  expect(line.points.map(({ at }) => at)).toEqual([0, 2, 3]);
  expect(line.line.match(/M/g)).toHaveLength(1);
  const bars = chart({ values: [0, null, 4], mode: "bars", fit: false });
  expect(bars.zeros.map(({ at }) => at)).toEqual([0]);
  expect(bars.gaps.map(({ at }) => at)).toEqual([1]);
  expect(bars.bars.map(({ at }) => at)).toEqual([2]);
});

test("bars stand on zero, so twice the value is twice the height", () => {
  const [four, eight] = chart({
    values: [4, 8],
    mode: "bars",
    fit: false,
  }).bars;
  expect(eight?.height).toBeCloseTo(2 * (four?.height ?? 0));
});

test("points stand by date, and evenly when a date can't be read", () => {
  const dates = ["2026-01-01", "2026-04-11", "2026-11-07"];
  const [jan = 0, apr = 0, nov = 0] = chart({ values: [6, 5, 5], dates }).x;
  expect((apr - jan) / (nov - jan)).toBeCloseTo(100 / 310);
  const [a = 0, b = 0, c = 0] = chart({
    values: [6, 5, 5],
    dates: ["2026-01-01", null, "2026-11-07"],
  }).x;
  expect(b - a).toBeCloseTo(c - b);
});

test("a printed range is on the scale, and one open end runs off the chart", () => {
  const both = chart({ values: [6.1], band: { low: 4, high: 5.6 } });
  expect(both.band?.y).toBeGreaterThan(both.points[0]?.y ?? 100);
  expect((both.band?.y ?? 0) + (both.band?.height ?? 0)).toBeLessThan(100);
  const below = chart({ values: [6.1], band: { low: null, high: 5.7 } });
  expect((below.band?.y ?? 0) + (below.band?.height ?? 0)).toBe(100);
  expect(chart({ values: [6.1], band: { low: null, high: null } }).band).toBe(
    null,
  );
});

test("low–high bars run between both ends, and need both", () => {
  const { bars, gaps } = chart({
    values: [128, 122, 131],
    lows: [82, null, 85],
    mode: "range",
  });
  expect(bars.map(({ at }) => at)).toEqual([0, 2]);
  expect(gaps.map(({ at }) => at)).toEqual([1]);
  expect(bars.every(({ height }) => height > 20)).toBe(true);
});

test("a smooth line never goes past a real value", () => {
  const { line, points } = chart({ values: [1, 9, 9, 2, 8], smooth: true });
  const drawn = [...line.matchAll(/[\d.]+ ([\d.]+)/g)].map(([, y]) =>
    Number(y),
  );
  const real = points.map(({ y }) => y);
  expect(Math.min(...drawn)).toBeGreaterThanOrEqual(Math.min(...real) - 0.01);
  expect(Math.max(...drawn)).toBeLessThanOrEqual(Math.max(...real) + 0.01);
});

test("dates that would touch are left out, never the first or the last", () => {
  const dates = ["2024-11-05", "2025-02-11", "2025-03-02", "2026-11-12"];
  const shown = dateLabels(dates, [20, 40, 45, 200]);
  expect(shown.map(({ text }) => text)).toEqual(["Nov ’24", "Nov ’26"]);
});
