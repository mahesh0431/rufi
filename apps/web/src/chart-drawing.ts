// Rufi's one chart, worked out for drawing: values over time on a true time
// axis, the lab's printed range as a neutral band, and the highest, lowest
// and latest value each written with its date, placed where they cover
// neither the line nor each other. Neutral by design: it shows where a value
// sits, and the lab's own words say what it means. Nothing here reads a
// printed range or adds a flag.
import { printedDate } from "./dates.ts";

/** A value on a chart. */
export interface ChartPoint {
  /** At its own precision ("2026", "2026-05", "2026-05-20T08:30"), or a period in words. */
  date: string;
  value: number;
  /** A two-value reading's second number (blood pressure). */
  second?: number;
  /** The value as written: "6.3", "134/84", "<0.5". */
  text: string;
}

/** The lab's printed range, as numbers in the chart's unit, and in its words. */
export interface ChartRange {
  low?: number;
  high?: number;
  text: string;
}

/** A day something happened: a line across the chart. */
export interface ChartMark {
  date: string;
  name: string;
}

/** Something that lasted, under the chart: a medicine, from when to when. */
export interface ChartTrack {
  name: string;
  /** Its dates in words. */
  note: string;
  /** From its first known day; without one, only its words are shown. */
  from?: string;
  /** To its last day; without one, until today. */
  to?: string;
}

export interface ChartInput {
  points: readonly ChartPoint[];
  /** Readings from home, behind the line: grey, a dot only when there is one. */
  home?: readonly ChartPoint[];
  range?: ChartRange;
  marks?: readonly ChartMark[];
  tracks?: readonly ChartTrack[];
  /** The day it is, for tracks that still go on. */
  today?: string;
}

type Anchor = "start" | "middle" | "end";
interface Spot {
  x: number;
  y: number;
  /** Where it is under the pointer: what the small label says. */
  tip: string;
}
interface Label {
  x: number;
  /** The baseline of its value; its date is on the next line, or beside it. */
  y: number;
  anchor: Anchor;
  value: string;
  date: string;
  /** It stands on the range's band. */
  onBand: boolean;
}
export interface ChartDrawing {
  width: number;
  height: number;
  left: number;
  right: number;
  /** The plot's bottom, and the dates' baseline under the tracks. */
  foot: number;
  /** Value and date on two lines; a low chart has them on one. */
  stacked: boolean;
  lines: string[];
  homeLines: string[];
  dots: { x: number; y: number; latest: boolean }[];
  /** A single home reading, which makes no line. */
  homeDots: { x: number; y: number }[];
  band?: { y: number; height: number };
  labels: Label[];
  ticks: { y: number; text: string }[];
  dates: { x: number; text: string; anchor: Anchor }[];
  marks: { x: number; name: string; date: string; anchor: Anchor }[];
  tracks: {
    /** Its days on the chart; none when they aren't known or are before it. */
    bar?: { x: number; width: number };
    y: number;
    name: string;
    note: string;
    labelX: number;
    anchor: Anchor;
  }[];
  spots: Spot[];
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const DAY = 86_400_000;
/** A track's height, with its words. */
const LANE = 36;

/** A date as a time to space values by; undefined: words, not a calendar date. */
function timeOf(date: string): number | undefined {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2}))?)?)?/.exec(
    date,
  );
  if (!match) return undefined;
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0] = match
    .slice(1)
    .map((part: string | undefined) =>
      part === undefined ? undefined : Number(part),
    );
  return Date.UTC(year, month - 1, day, hour, minute);
}

/** A number as an axis writes it. */
const shown = (value: number) =>
  Math.abs(value) >= 1000
    ? value.toLocaleString("en-US")
    : String(Number(value.toPrecision(6)));

/** Three to five round steps from below `low` to above `high`. */
export function ticksOf(low: number, high: number, wanted: number): number[] {
  const raw = (high - low || Math.abs(high) || 1) / wanted;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw * 0.999) ??
    10 * power;
  const first = Math.floor(low / step + 1e-9);
  const last = Math.ceil(high / step - 1e-9);
  return Array.from({ length: Math.max(1, last - first) + 1 }, (_, k) =>
    Number(((first + k) * step).toPrecision(9)),
  );
}

/** Which points say their value and date: the latest, the highest, the lowest. */
export function namedPoints(points: readonly ChartPoint[]): number[] {
  const values = points.map((point) => point.value);
  const last = points.length - 1;
  if (last < 0) return [];
  const high = values.indexOf(Math.max(...values));
  const low = values.lastIndexOf(Math.min(...values));
  // Where the latest is also the highest or lowest, once is enough.
  return [
    ...new Set([
      last,
      ...(values[high] === values[last] ? [] : [high]),
      ...(values[low] === values[last] ? [] : [low]),
    ]),
  ];
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** How much of the line runs through a box, in steps along it. */
function crossed(box: Box, path: readonly { x: number; y: number }[]) {
  let hits = 0;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1];
    const b = path[i];
    if (!a || !b || b.x < box.x0 || a.x > box.x1) continue;
    for (let k = 0; k <= 24; k += 1) {
      const x = a.x + ((b.x - a.x) * k) / 24;
      const y = a.y + ((b.y - a.y) * k) / 24;
      if (x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1) hits += 1;
    }
  }
  return hits;
}

const pathOf = (points: readonly { x: number; y: number }[]) =>
  points
    .map(
      ({ x, y }, i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`,
    )
    .join(" ");

/**
 * How far a scale goes to show some of a range the values are all outside
 * of; undefined: it meets them, or is so far off it would flatten the line.
 */
function beside(
  range: ChartRange | undefined,
  low: number,
  high: number,
  spread: number,
) {
  const under = range?.high;
  if (under !== undefined && under < low && low - under <= spread * 3) {
    return under - spread * 0.3;
  }
  const over = range?.low;
  if (over !== undefined && over > high && over - high <= spread * 3) {
    return over + spread * 0.3;
  }
  return undefined;
}

/**
 * The chart at a size, its text `scale` times its usual size. Undefined with
 * no value to draw.
 */
export function drawChart(
  { points, home = [], range, marks = [], tracks = [], today }: ChartInput,
  {
    width,
    height,
    scale = 1,
  }: { width: number; height: number; scale?: number },
): ChartDrawing | undefined {
  const all = [...points, ...home];
  if (all.length === 0) return undefined;
  const stacked = height >= 200;
  const lanes = tracks.length === 0 ? 0 : tracks.length * LANE * scale + 14;
  const left = 44 * scale;
  const right = width - 10;
  const top = (marks.length > 0 ? 52 : stacked ? 40 : 26) * scale;
  const foot = height - 26 * scale;
  const full = height + lanes;

  // The scale fits the values, with the lab's range when it is near them.
  const numbers = all.flatMap(({ value, second }) =>
    second === undefined ? [value] : [value, second],
  );
  let low = Math.min(...numbers);
  let high = Math.max(...numbers);
  const spread = high - low || Math.abs(high) * 0.2 || 1;
  if (range?.low !== undefined && range.low > low - spread * 2) {
    low = Math.min(low, range.low);
  }
  if (range?.high !== undefined && range.high < high + spread * 1.5) {
    high = Math.max(high, range.high);
  }
  const reach = beside(range, low, high, spread);
  if (reach !== undefined) {
    low = Math.min(low, reach);
    high = Math.max(high, reach);
  }
  if (low === high) {
    low -= spread / 2;
    high += spread / 2;
  }
  const steps = ticksOf(low, high, stacked ? 4 : 3);
  const y0 = steps[0] ?? low;
  const y1 = steps.at(-1) ?? high;
  const yOf = (value: number) =>
    top + ((y1 - value) / (y1 - y0 || 1)) * (foot - top);

  // True time, from the first value's month to the end of the last one's;
  // periods in words are spaced evenly.
  const times = all.map((point) => timeOf(point.date));
  const timed = times.every((time) => time !== undefined);
  const known = times.filter((time) => time !== undefined);
  const now = today === undefined ? undefined : timeOf(today);
  const first = Math.min(...known);
  const last = Math.max(
    ...known,
    ...(tracks.length > 0 && now !== undefined ? [now] : []),
  );
  const months = timed && last - first > 45 * DAY;
  const a = new Date(first);
  const z = new Date(last);
  const x0 = months
    ? Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), 1)
    : first - Math.max(DAY / 2, (last - first) * 0.04);
  const x1 = months
    ? Date.UTC(z.getUTCFullYear(), z.getUTCMonth() + 1, 1)
    : last + Math.max(DAY / 2, (last - first) * 0.04);
  const xAt = (time: number) =>
    left + ((time - x0) / (x1 - x0 || 1)) * (right - left);
  const slot = (right - left) / Math.max(1, points.length);
  const xOf = (point: ChartPoint, index: number) => {
    const time = timed ? timeOf(point.date) : undefined;
    return time === undefined ? left + slot * (index + 0.5) : xAt(time);
  };

  const placed = points.map((point, index) => ({
    x: xOf(point, index),
    y: yOf(point.value),
    y2: point.second === undefined ? undefined : yOf(point.second),
    point,
  }));
  const homes = home.map((point, index) => ({
    x: xOf(point, index),
    y: yOf(point.value),
    y2: point.second === undefined ? undefined : yOf(point.second),
    point,
  }));
  const seconds = (of: typeof placed) =>
    of.flatMap(({ x, y2 }) => (y2 === undefined ? [] : [{ x, y: y2 }]));
  const both = (of: typeof placed) =>
    [of, seconds(of)].filter((one) => one.length > 1).map(pathOf);

  const clamp = (y: number) => Math.min(foot, Math.max(top, y));
  const bandTop = range?.high === undefined ? top : clamp(yOf(range.high));
  const bandFoot = range?.low === undefined ? foot : clamp(yOf(range.low));
  const banded =
    range !== undefined &&
    (range.low !== undefined || range.high !== undefined) &&
    bandFoot - bandTop > 1;

  const drawnMarks = marks.flatMap((mark) => {
    const time = timed ? timeOf(mark.date) : undefined;
    if (time === undefined || time < x0 || time > x1) return [];
    const x = xAt(time);
    const wide = Math.max(mark.name.length, 11) * 6.4 * scale + 10;
    const anchor: Anchor = x + wide > right ? "end" : "start";
    return [{ x, name: mark.name, date: printedDate(mark.date), anchor }];
  });

  /** The part of a track's known days that is on the chart, and not to come. */
  const barOf = (track: ChartTrack) => {
    const from = track.from === undefined ? undefined : timeOf(track.from);
    const to = track.to === undefined ? now : timeOf(track.to);
    if (!timed || from === undefined || to === undefined) return undefined;
    const start = Math.max(from, x0);
    const end = Math.min(to, x1, now ?? to);
    if (end < start) return undefined;
    const x = Math.min(right - 8, xAt(start));
    return { x, width: Math.max(8, xAt(end) - x) };
  };

  // The latest value first: it always gets the best place. When all the
  // readings are from home, theirs are the ones named.
  const named = placed.length > 0 ? placed : homes;
  const lineHeight = 15 * scale;
  const taken: Box[] = drawnMarks.map(({ x }) => ({
    x0: x - 3,
    x1: x + 3,
    y0: 0,
    y1: foot,
  }));
  const dots = named === placed ? placed : [];
  const labels = namedPoints(named.map(({ point }) => point)).flatMap(
    (index): Label[] => {
      const at = named[index];
      if (!at) return [];
      const value = at.point.text;
      const date = printedDate(at.point.date.slice(0, 10));
      const valueWide = value.length * 7.6 * scale;
      const dateWide = date.length * 6.3 * scale;
      const wide = stacked
        ? Math.max(valueWide, dateWide)
        : valueWide + 6 + dateWide;
      const tall = stacked ? lineHeight * 2 : lineHeight;
      const lifts = [11, 20, 32].map((gap) => at.y - gap * scale - tall);
      const drops = [11, 20, 32].map((gap) => at.y + gap * scale);
      const beside = at.y - tall / 2;
      const sides: { x: number; y: number; anchor: Anchor }[] = [
        ...lifts.map((y) => ({ x: at.x, y, anchor: "middle" as const })),
        ...drops.map((y) => ({ x: at.x, y, anchor: "middle" as const })),
        ...[...lifts, ...drops].flatMap((y) => [
          { x: at.x + 5, y, anchor: "end" as const },
          { x: at.x - 5, y, anchor: "start" as const },
        ]),
        { x: at.x - 11, y: beside, anchor: "end" },
        { x: at.x + 11, y: beside, anchor: "start" },
      ];
      let best: {
        cost: number;
        side: (typeof sides)[number];
        box: Box;
      } | null = null;
      for (const [order, side] of sides.entries()) {
        const start =
          side.anchor === "middle"
            ? side.x - wide / 2
            : side.anchor === "end"
              ? side.x - wide
              : side.x;
        const box = {
          x0: start - 2,
          x1: start + wide + 2,
          y0: side.y,
          y1: side.y + tall,
        };
        const outside =
          Math.max(0, left - 8 - box.x0) +
          Math.max(0, box.x1 - width) +
          Math.max(0, 2 - box.y0) +
          Math.max(0, box.y1 - foot);
        const cost =
          order * 0.6 +
          outside * 60 +
          crossed(box, named) * 14 +
          crossed(box, seconds(named)) * 14 +
          crossed(box, dots === placed ? homes : []) * 3 +
          taken.reduce((sum, other) => sum + overlap(box, other), 0) * 4 +
          named.reduce(
            (sum, dot) =>
              sum +
              overlap(box, {
                x0: dot.x - 6,
                x1: dot.x + 6,
                y0: dot.y - 6,
                y1: dot.y + 6,
              }),
            0,
          );
        if (best === null || cost < best.cost) best = { cost, side, box };
      }
      if (best === null) return [];
      taken.push(best.box);
      return [
        {
          x: best.side.x,
          y: best.side.y + lineHeight * 0.8,
          anchor: best.side.anchor,
          value,
          date,
          onBand:
            banded && best.box.y0 >= bandTop - 2 && best.box.y1 <= bandFoot + 2,
        },
      ];
    },
  );

  return {
    width,
    height: full,
    left,
    right,
    foot,
    stacked,
    lines: both(placed),
    homeLines: both(homes),
    dots: placed.flatMap(({ x, y, y2 }, index) =>
      (y2 === undefined ? [y] : [y, y2]).map((at) => ({
        x,
        y: at,
        latest: index === placed.length - 1,
      })),
    ),
    homeDots:
      homes.length === 1
        ? [...homes, ...seconds(homes)].map(({ x, y }) => ({ x, y }))
        : [],
    ...(banded && { band: { y: bandTop, height: bandFoot - bandTop } }),
    labels,
    ticks: steps.map((step) => ({ y: yOf(step), text: shown(step) })),
    dates: timed
      ? datesOf({ x0, x1, months, xAt, right, scale, width })
      : placed.map(({ x, point }) => ({
          x,
          text: point.date,
          anchor: "middle" as const,
        })),
    marks: drawnMarks,
    tracks: tracks.map((track, index) => {
      const bar = barOf(track);
      const start = bar?.x ?? left;
      const end = start + (bar?.width ?? 0);
      const wide = (track.name.length + track.note.length + 1) * 6.4 * scale;
      const over = start + wide > right;
      return {
        ...(bar && { bar }),
        y: foot + 24 * scale + index * LANE * scale,
        name: track.name,
        note: track.note,
        labelX: over ? Math.max(left + wide, end) : start,
        anchor: over ? ("end" as const) : ("start" as const),
      };
    }),
    spots: [...homes, ...placed].map(({ x, y, point }) => ({
      x,
      y,
      tip: `${point.text} · ${printedDate(point.date.slice(0, 10))}`,
    })),
  };
}

/** Dates under the plot: months, a year with each January, where they fit. */
function datesOf({
  x0,
  x1,
  months,
  xAt,
  right,
  scale,
  width,
}: {
  x0: number;
  x1: number;
  months: boolean;
  xAt: (time: number) => number;
  right: number;
  scale: number;
  width: number;
}): ChartDrawing["dates"] {
  const dates: ChartDrawing["dates"] = [];
  let edge = -Infinity;
  const put = (time: number, text: string, first: boolean) => {
    const wide = text.length * 6.6 * scale;
    const x = xAt(time);
    const start = first ? x : x - wide / 2;
    if (start < edge + 12 * scale || start + wide > width) return;
    edge = start + wide;
    dates.push({ x, text, anchor: first ? "start" : "middle" });
  };
  if (!months) {
    const count = Math.max(1, Math.round((x1 - x0) / DAY));
    const every = Math.max(1, Math.ceil(count / 6));
    for (let day = Math.ceil(x0 / DAY); day * DAY <= x1; day += every) {
      put(
        day * DAY,
        printedDate(new Date(day * DAY).toISOString().slice(0, 10)),
        false,
      );
    }
    return dates;
  }
  const start = new Date(x0);
  const span = (x1 - x0) / DAY / 30.4;
  // Room for a month's name decides the step: each one, or each quarter,
  // half-year or year.
  const room = (right - xAt(x0)) / span;
  const every = [1, 3, 6, 12].find((step) => step * room > 52 * scale) ?? 12;
  for (let k = 0; ; k += 1) {
    const time = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k, 1);
    if (time >= x1) break;
    const at = new Date(time);
    const month = at.getUTCMonth();
    if (k > 0 && month % every !== 0) continue;
    put(
      time,
      `${MONTHS[month] ?? ""}${month === 0 || k === 0 ? ` ${String(at.getUTCFullYear())}` : ""}`,
      k === 0,
    );
  }
  return dates;
}

/** A small chart in a row or a card: the line and its latest dot, nothing else. */
export function drawMini(
  points: readonly ChartPoint[],
  range: ChartRange | undefined,
  { width, height }: { width: number; height: number },
) {
  if (points.length < 2) return undefined;
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const spread = high - low || Math.abs(high) * 0.1 || 1;
  const top = 6;
  const foot = height - 6;
  // The range where it meets the values or is near: it never flattens the line.
  const reach = beside(range, low, high, spread);
  const y0 = Math.min(low, reach ?? low) - spread * 0.2;
  const y1 = Math.max(high, reach ?? high) + spread * 0.2;
  const near = (edge: number | undefined, side: "low" | "high") =>
    edge === undefined
      ? side === "low"
        ? y0
        : y1
      : Math.min(y1, Math.max(y0, edge));
  const yOf = (value: number) =>
    top + ((y1 - value) / (y1 - y0)) * (foot - top);
  const times = points.map((point) => timeOf(point.date));
  const start = times[0] ?? 0;
  const end = times.at(-1) ?? 0;
  const placed = points.map((point, index) => ({
    x:
      4 +
      (end === start
        ? index / (points.length - 1)
        : ((times[index] ?? start) - start) / (end - start)) *
        (width - 10),
    y: yOf(point.value),
  }));
  const bandTop = yOf(near(range?.high, "high"));
  const bandFoot = yOf(near(range?.low, "low"));
  const latest = placed.at(-1);
  return {
    d: pathOf(placed),
    latest: latest ?? { x: 0, y: 0 },
    ...(range !== undefined &&
      bandFoot - bandTop > 3 && {
        band: { y: bandTop, height: bandFoot - bandTop },
      }),
  };
}
