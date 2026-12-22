/** The values behind `$data.<name>`, made from readings as they were printed. */
import { SAMPLES } from "./expr.ts";
import type { JsonObject } from "./spec.ts";

export interface Reading {
  /** `2026-01-14` */
  date: string;
  /** As printed, with its unit: `5.6%`, `<5.7%`, `128/82 mmHg`. */
  text: string;
  /** The number to draw, or null when what is printed isn't one. */
  value: number | null;
  /** The low end, for a pair such as blood pressure. */
  lowValue?: number | null;
  /** The range printed beside it, and its ends where they are numbers. */
  range?: string;
  low?: number | null;
  high?: number | null;
}

/** `14 Nov`, with the year when it isn't this year's. */
function shortDay(date: string, today: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) return date;
  const month = day.toLocaleDateString("en-US", {
    month: "short",
    timeZone: "UTC",
  });
  const year = date.slice(0, 4);
  const short = `${String(day.getUTCDate())} ${month}`;
  return year === today.slice(0, 4) ? short : `${short} ${year}`;
}

/**
 * The latest reading by itself, the newest 64 for a chart, and all of them,
 * newest first, for a list. A
 * printed `<5.7%` stays those words: it has no point on the chart, and is
 * never read as 5.7 or 0.
 */
export function readingsData(
  readings: readonly Reading[],
  today: string,
): JsonObject {
  const ordered = readings.toSorted((a, b) => (a.date < b.date ? -1 : 1));
  const items = ordered
    .map((each, at) => ({
      id: `${each.date}#${String(at)}`,
      text: each.text,
      value: each.value,
      low: each.low ?? null,
      day: shortDay(each.date, today),
      range: each.range ?? null,
      latest: at === ordered.length - 1,
    }))
    .toReversed();
  const latest = ordered.at(-1);
  // Cut together, so each value keeps its date and the last is the latest.
  const charted = ordered.slice(-SAMPLES);
  return {
    text: latest?.text ?? null,
    value: latest?.value ?? null,
    day: items[0]?.day ?? null,
    range: latest?.range ?? null,
    low: latest?.low ?? null,
    high: latest?.high ?? null,
    previous: items[1]?.text ?? null,
    previousDay: items[1]?.day ?? null,
    values: charted.map(({ value }) => value),
    lows: charted.map(({ lowValue }) => lowValue ?? null),
    dates: charted.map(({ date }) => date),
    items,
  };
}
