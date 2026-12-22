/**
 * Where a widget chart's marks stand. The same drawing as the iPhone's
 * (SparkNodeView.swift), and what a chart by date adds: points spaced by
 * day, the printed range behind them, and low–high bars.
 */
export interface SparkInput {
  values: readonly (number | null)[];
  /** The low ends, for low–high bars. */
  lows?: readonly (number | null)[] | undefined;
  /** `2026-01-14` for each value. */
  dates?: readonly (string | null)[] | undefined;
  band?: { low: number | null; high: number | null } | undefined;
  mode: "bars" | "line" | "area" | "range";
  /** Fit the scale to the values instead of starting at zero. */
  fit: boolean;
  reference: number | null;
  smooth: boolean;
  spacing: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
  /** Which value it is. */
  at: number;
}
interface Bar extends Point {
  width: number;
  height: number;
}

export interface SparkPaths {
  bars: Bar[];
  points: Point[];
  line: string;
  area: string;
  /** A real zero: a tick, so it isn't taken for a missing day. */
  zeros: Bar[];
  /** Missing values. */
  gaps: Point[];
  reference: number | null;
  band: { y: number; height: number } | null;
  /** The middle of each value, for its label. */
  x: number[];
}

/** Room at the top and bottom for a point on the edge. */
const EDGE = 3;
/** Room at the sides for the first and last date under their points. */
const SIDE = { month: 13, monthAndYear: 21 };
const DAY = 86_400_000;

const n = (value: number) => String(Number(value.toFixed(2)));

/** Each date's place along the width, or null when one can't be read. */
function placesByDate(
  dates: readonly (string | null)[] | undefined,
  count: number,
  width: number,
): number[] | null {
  if (dates?.length !== count) return null;
  const days = dates.map((date) =>
    date === null ? NaN : Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / DAY,
  );
  if (days.length === 0 || days.some(Number.isNaN)) return null;
  const first = Math.min(...days);
  const span = Math.max(...days) - first;
  const years = new Set(dates.map((date) => date?.slice(0, 4)));
  const side = years.size > 1 ? SIDE.monthAndYear : SIDE.month;
  return days.map((day) =>
    span === 0
      ? width / 2
      : side + ((day - first) / span) * Math.max(0, width - 2 * side),
  );
}

export function sparkPaths(input: SparkInput): SparkPaths {
  const { values, lows, band, mode, width, height, reference } = input;
  const count = values.length;
  const byDate = placesByDate(input.dates, count, width);
  const slot = width / Math.max(1, count);
  const x = byDate ?? values.map((_, at) => slot * (at + 0.5));

  const known = [
    ...values,
    ...(lows ?? []),
    reference,
    band?.low ?? null,
    band?.high ?? null,
  ].filter((value) => value !== null);
  const least = known.length > 0 ? Math.min(...known) : 0;
  const most = known.length > 0 ? Math.max(...known) : 0;
  const pad = (most === least ? Math.abs(most) : most - least) * 0.12;
  const low = input.fit ? least - pad : Math.min(0, least);
  const high = input.fit ? most + pad : Math.max(0, most);
  const y = (value: number) =>
    high > low
      ? EDGE + ((high - value) / (high - low)) * Math.max(0, height - 2 * EDGE)
      : height - EDGE;
  const base = y(Math.min(high, Math.max(low, 0)));

  const drawn: SparkPaths = {
    bars: [],
    points: [],
    line: "",
    area: "",
    zeros: [],
    gaps: [],
    reference: reference === null ? null : y(reference),
    band: null,
    x,
  };
  if (band && (band.low !== null || band.high !== null)) {
    // A range printed as "<5.7%" has one end; it runs off the other.
    const top = band.high === null ? 0 : y(band.high);
    const bottom = band.low === null ? height : y(band.low);
    drawn.band = { y: top, height: Math.max(0, bottom - top) };
  }

  const closest = byDate
    ? Math.min(...byDate.slice(1).map((each, at) => each - (byDate[at] ?? 0)))
    : slot;
  const thick = Math.max(
    2,
    Math.min(slot - input.spacing, mode === "range" ? 7 : slot, closest - 2),
  );
  let run: Point[] = [];
  const endRun = () => {
    const [first] = run;
    const last = run.at(-1);
    if (first && last && run.length > 1) {
      const line = curve(run, input.smooth);
      drawn.line += line;
      drawn.area += `${line} L ${n(last.x)} ${n(base)} L ${n(first.x)} ${n(base)} Z `;
    }
    run = [];
  };
  values.forEach((value, at) => {
    const here = x[at] ?? 0;
    const lowEnd = lows?.[at] ?? null;
    if (value === null || (mode === "range" && lowEnd === null)) {
      drawn.gaps.push({ x: here, y: base, at });
      endRun();
      return;
    }
    const point = { x: here, y: y(value), at };
    const from = { x: here - thick / 2, at, width: thick };
    if (mode === "range") {
      const [top, bottom] = [value, lowEnd ?? value]
        .map(y)
        .sort((a, b) => a - b);
      const start = top ?? 0;
      // Equal ends still show, as a dot.
      const tall = Math.max(thick, (bottom ?? 0) - start);
      drawn.bars.push({ ...from, y: start, height: tall });
    } else if (mode === "bars") {
      if (value === 0) drawn.zeros.push({ ...from, y: base, height: 0 });
      else {
        drawn.bars.push({
          ...from,
          y: Math.min(point.y, base),
          height: Math.abs(point.y - base),
        });
      }
    } else {
      drawn.points.push(point);
      run.push(point);
    }
  });
  endRun();
  return drawn;
}

/** A line through the points; smooth, it never goes past a real value. */
function curve(points: readonly Point[], smooth: boolean): string {
  const rise = (at: number): { over: number; slope: number } | null => {
    const [a, b] = [points[at], points[at + 1]];
    if (!a || !b) return null;
    const over = b.x - a.x;
    return { over, slope: over > 0 ? (b.y - a.y) / over : 0 };
  };
  // The weighted harmonic mean of the slopes beside a point, flat at a turn.
  const slopeAt = (at: number): number => {
    const [left, right] = [rise(at - 1), rise(at)];
    if (!left || !right) return (left ?? right)?.slope ?? 0;
    if (left.slope * right.slope <= 0) return 0;
    const [a, b] = [2 * right.over + left.over, right.over + 2 * left.over];
    return (a + b) / (a / left.slope + b / right.slope);
  };
  return points
    .map((b, at) => {
      const a = points[at - 1];
      if (!a) return `M ${n(b.x)} ${n(b.y)}`;
      if (!smooth) return `L ${n(b.x)} ${n(b.y)}`;
      const third = (b.x - a.x) / 3;
      return `C ${n(a.x + third)} ${n(a.y + third * slopeAt(at - 1))} ${n(b.x - third)} ${n(b.y - third * slopeAt(at))} ${n(b.x)} ${n(b.y)}`;
    })
    .join(" ");
}

/**
 * The dates to write under a chart: the first and the last always, and those
 * between that have room.
 */
export function dateLabels(
  dates: readonly (string | null)[],
  x: readonly number[],
): { at: number; text: string }[] {
  const days = dates.map((date) => new Date(`${date ?? ""}T00:00:00Z`));
  const known = days.filter((day) => !Number.isNaN(day.getTime()));
  const same = (part: (day: Date) => number) =>
    new Set(known.map(part)).size <= 1;
  const oneYear = same((day) => day.getUTCFullYear());
  const oneMonth = oneYear && same((day) => day.getUTCMonth());
  const words = days.map((day) => {
    if (Number.isNaN(day.getTime())) return "";
    const month = day.toLocaleDateString("en-US", {
      month: "short",
      timeZone: "UTC",
      ...(oneMonth ? { day: "numeric" } : {}),
    });
    const year = String(day.getUTCFullYear()).slice(-2);
    return oneYear ? month : `${month} ’${year}`;
  });
  const last = dates.length - 1;
  const half = (at: number) => (words[at] ?? "").length * 3.1 + 4;
  const shown: number[] = [];
  const fits = (at: number, beside: number | undefined) =>
    beside === undefined ||
    Math.abs((x[at] ?? 0) - (x[beside] ?? 0)) >= half(at) + half(beside);
  words.forEach((word, at) => {
    if (word === "" || at === last) return;
    if (fits(at, shown.at(-1)) && fits(at, last)) shown.push(at);
  });
  if (last >= 0) shown.push(last);
  return shown.map((at) => ({ at, text: words[at] ?? "" }));
}
