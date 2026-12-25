// The one chart: which values say their date, where the lab's range is drawn,
// and what a screen reader hears.
import type {
  LineValue,
  MedicineUseRow,
  ResultRow,
} from "@rufi/contracts/record";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { drawChart, namedPoints, ticksOf } from "./chart-drawing.ts";
import { Chart, pointsOf, rangeOf } from "./chart.tsx";
import { courseOf } from "./record-words.ts";

const point = (date: string, value: number) => ({
  date,
  value,
  text: String(value),
});
const TSH = [
  point("2025-01-10", 2.2),
  point("2025-07-18", 3.8),
  point("2025-09-12", 6.3),
  point("2025-11-14", 2.6),
  point("2026-12-11", 2.3),
];
const SIZE = { width: 640, height: 248 };

describe("the chart", () => {
  it("names the highest, lowest and latest value, each with its date", () => {
    const labels = drawChart({ points: TSH }, SIZE)?.labels.map(
      ({ value, date }) => `${value} · ${date}`,
    );
    expect(labels?.toSorted()).toEqual([
      "2.2 · 10 Jan 2025",
      "2.3 · 11 Dec 2026",
      "6.3 · 12 Sep 2025",
    ]);
  });

  it("names a value once when the latest is also the highest", () => {
    expect(
      namedPoints([point("2026-01-01", 1), point("2026-02-01", 9)]),
    ).toEqual([1, 0]);
    expect(
      namedPoints([point("2026-01-01", 5), point("2026-02-01", 5)]),
    ).toEqual([1]);
  });

  it("keeps the names apart, on the chart and off each other", () => {
    const labels = drawChart({ points: TSH }, SIZE)?.labels ?? [];
    for (const [i, a] of labels.entries()) {
      expect(a.y).toBeGreaterThan(0);
      for (const b of labels.slice(i + 1)) {
        expect(
          Math.abs(a.x - b.x) > 40 || Math.abs(a.y - b.y) > 25,
          `${a.value} and ${b.value}`,
        ).toBe(true);
      }
    }
  });

  it("draws the lab's range as a band, open where the lab gave one end", () => {
    const both = drawChart(
      { points: TSH, range: { low: 0.4, high: 4, text: "0.4–4.0" } },
      SIZE,
    );
    const high = both?.ticks.find(({ text }) => text === "4")?.y;
    expect(both?.band?.y).toBeCloseTo(high ?? 0);
    const open = drawChart(
      { points: TSH, range: { low: 2, text: "from 2" } },
      SIZE,
    );
    // Without a high end the band goes to the chart's top.
    expect(open?.band?.y).toBeLessThan(
      Math.min(...(open?.ticks ?? []).map(({ y }) => y)) + 1,
    );
    expect(drawChart({ points: TSH }, SIZE)?.band).toBeUndefined();
  });

  it("reaches to a range just outside the values, not to one far off", () => {
    const band = (high: number) =>
      drawChart({ points: TSH, range: { high, text: "" } }, SIZE)?.band;
    const lowest = Math.min(...TSH.map(({ value }) => value));
    expect(band(lowest - 1)?.height).toBeGreaterThan(5);
    expect(band(lowest - 1000)?.height ?? 0).toBeLessThan(1);
  });

  it("draws both numbers of a pressure, and home readings with no dots", () => {
    const chart = drawChart(
      {
        points: [
          { date: "2026-09-01", value: 144, second: 88, text: "144/88" },
          { date: "2026-12-11", value: 134, second: 84, text: "134/84" },
        ],
        home: [
          { date: "2026-12-20", value: 125, second: 79, text: "125/79" },
          { date: "2026-12-23", value: 123, second: 78, text: "123/78" },
        ],
      },
      SIZE,
    );
    expect(chart?.lines).toHaveLength(2);
    expect(chart?.homeLines).toHaveLength(2);
    expect(chart?.dots).toHaveLength(4);
    expect(chart?.labels.map(({ value }) => value)).toContain("134/84");
  });

  it("draws a single home reading as its own dots", () => {
    const chart = drawChart(
      {
        points: [
          { date: "2026-12-11", value: 134, second: 84, text: "134/84" },
        ],
        home: [{ date: "2026-12-23", value: 123, second: 78, text: "123/78" }],
      },
      SIZE,
    );
    expect(chart?.homeDots).toHaveLength(2);
    expect(chart?.dots).toHaveLength(2);
    expect(chart?.homeLines).toEqual([]);
  });

  it("draws a medicine's bar only over the days it is known to be taken", () => {
    const course = (over: Partial<MedicineUseRow>) =>
      courseOf({
        kind: "medicine_use",
        id: "m",
        name: "Levothyroxine",
        status: "current",
        started: { date: "2025-06-01" },
        remind: false,
        ...over,
      });
    const barOf = (over: Partial<MedicineUseRow>) =>
      drawChart(
        {
          points: TSH,
          today: "2026-12-26",
          tracks: [{ name: "Levothyroxine", ...course(over) }],
        },
        SIZE,
      )?.tracks[0]?.bar;
    const now = barOf({});
    const right = (bar = now) => (bar ? bar.x + bar.width : 0);
    expect(now?.width).toBeGreaterThan(300);

    // Paused or stopped with no date for it: in words, never to today.
    expect(barOf({ status: "paused" })).toBeUndefined();
    expect(course({ status: "paused" }).note).toBe(
      "Paused · started 1 Jun 2025",
    );
    expect(barOf({ status: "stopped" })).toBeUndefined();
    const stopped = {
      status: "stopped",
      ended: { date: "2025-10-01" },
    } as const;
    expect(right(barOf(stopped))).toBeLessThan(right() - 200);
    expect(course(stopped).note).toBe("1 Jun 2025 to 1 Oct 2025");
    // Over before the chart starts: no bar.
    expect(
      barOf({
        status: "completed",
        started: { date: "2024-01-01" },
        ended: { date: "2024-02-01" },
      }),
    ).toBeUndefined();
    // A course's last day, not today, ends it.
    expect(right(barOf({ until: { date: "2025-10-01" } }))).toBeLessThan(
      right() - 200,
    );
    expect(right(barOf({ until: { date: "2027-03-01" } }))).toBeCloseTo(
      right(),
    );
  });

  it("takes round steps that hold every value, small ones too", () => {
    expect(ticksOf(2.2, 6.3, 4)).toEqual([2, 4, 6, 8]);
    const small = ticksOf(0.001, 0.002, 4);
    expect(small[0]).toBeLessThanOrEqual(0.001);
    expect(small.at(-1)).toBeGreaterThanOrEqual(0.002);
  });

  it("says every value, its date and the range, with the words escaped", () => {
    const html = renderToStaticMarkup(
      createElement(Chart, {
        title: "HbA1c <labs> (%)",
        points: [point("2025-11-10", 7.1), point("2026-08-12", 6.8)],
        range: { low: 4, high: 5.6, text: "4.0–5.6" },
      }),
    );
    expect(html).toContain(
      "HbA1c &lt;labs&gt; (%) over time: 7.1 on 10 Nov 2025, 6.8 on 12 Aug 2026. Lab range 4.0–5.6",
    );
    expect(html).not.toContain("<labs>");
  });
});

describe("rangeOf", () => {
  const row = (fields: Partial<ResultRow>) =>
    ({
      kind: "result",
      id: "r",
      test: "Glucose",
      value: "116",
      category: "lab",
      number: 116,
      test_number: 116,
      unit: "mg/dL",
      ...fields,
    }) as ResultRow;

  it("takes the range only where its numbers are in the line's unit", () => {
    expect(
      rangeOf([row({ ref_low: 70, ref_high: 99, range: "70–99" })], "mg/dl"),
    ).toEqual({ low: 70, high: 99, text: "70–99" });
    // Printed in mmol/L, drawn in mg/dL: its range would be in the wrong place.
    expect(
      rangeOf(
        [
          row({
            value: "6.4",
            number: 6.4,
            unit: "mmol/L",
            ref_low: 3.9,
            ref_high: 5.5,
          }),
        ],
        "mg/dL",
      ),
    ).toBeUndefined();
  });

  it("takes no range from another unit whose number is the same, or from a value with no number", () => {
    const zero = row({ value: "0", number: 0, test_number: 0, ref_high: 10 });
    expect(rangeOf([zero], "mg/L")).toBeUndefined();
    expect(rangeOf([zero], undefined)).toBeUndefined();
    const { number: _, test_number: __, ...words } = row({ ref_high: 10 });
    expect(rangeOf([words], "mg/dL")).toBeUndefined();
    // The newest report in the line's unit gives it.
    const older = row({ ref_high: 99, range: "<99" });
    expect(rangeOf([words, older], "mg/dL")).toEqual({ high: 99, text: "<99" });
  });

  it("keeps a value as printed beside its number in the line's unit", () => {
    const line = [
      { value: "6.4", number: 116, measured: { date: "2026-07-10" } },
    ] as unknown as LineValue[];
    expect(pointsOf(line)).toEqual([
      { date: "2026-07-10", value: 116, text: "6.4" },
    ]);
  });
});
