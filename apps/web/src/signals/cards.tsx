// A signal's days, drawn one way everywhere (Signals, Focus, My Health):
// totals as bars from zero, a rate as a line on its own scale, in a neutral
// tone with the newest or chosen day in teal. A day with no reading stays an
// empty gap. HTML sized in shares, so it fills the room it is given.
import { shortDate } from "../dates.ts";

export interface SignalDay {
  date: string;
  value: number | null;
}
type Kind = "bars" | "line";

/** Where each day stands, in hundredths of the drawing's width and height. */
function placed(values: readonly (number | null)[], kind: Kind) {
  const known = values.filter((value) => value !== null);
  const most = Math.max(...known);
  const low = Math.min(...known);
  const range = most - low;
  return values.map((value, at) => {
    if (value === null) return null;
    return {
      at,
      x:
        kind === "bars"
          ? ((at + 0.5) / values.length) * 100
          : values.length === 1
            ? 50
            : (at / (values.length - 1)) * 100,
      height:
        kind === "bars"
          ? most === 0
            ? 0
            : (value / most) * 100
          : range === 0
            ? 50
            : 6 + ((value - low) / range) * 88,
    };
  });
}

function Drawing({
  values,
  kind,
  marked,
  named,
}: {
  values: readonly (number | null)[];
  kind: Kind;
  /** The day in teal. */
  marked: number;
  /** Other days the line marks: they have their words beside them. */
  named?: readonly number[] | undefined;
}) {
  const points = placed(values, kind);
  if (kind === "bars") {
    return (
      <div
        className="flex h-full items-end"
        style={{ gap: `${String(24 / values.length)}%` }}
      >
        {points.map((point, at) => (
          <span
            key={at}
            className={`flex-1 rounded-t-[min(4px,25%)] ${at === marked ? "bg-accent" : "bg-mark"}`}
            style={
              point
                ? { height: `max(2px, ${String(point.height)}%)` }
                : undefined
            }
          />
        ))}
      </div>
    );
  }
  // Days in a row are joined; a gap starts another line.
  const line = points
    .flatMap((point, at) =>
      point
        ? [
            `${points[at - 1] ? "L" : "M"}${String(point.x)},${String(100 - point.height)}`,
          ]
        : [],
    )
    .join(" ");
  const dots = points.flatMap((point, at) =>
    point &&
    (at === marked ||
      named?.includes(at) === true ||
      (!points[at - 1] && !points[at + 1]))
      ? [point]
      : [],
  );
  return (
    <div className="h-full px-1">
      <div className="relative h-full">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full overflow-visible"
        >
          <path
            d={line}
            className={`fill-none ${named ? "stroke-accent" : "stroke-mark-ink"}`}
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {dots.map(({ at, x, height }) => (
          <span
            key={at}
            className={`absolute -translate-x-1/2 translate-y-1/2 rounded-full ${at === marked ? "size-2 bg-accent" : "size-2 border-[1.5px] border-accent bg-surface"}`}
            style={{ left: `${String(x)}%`, bottom: `${String(height)}%` }}
          />
        ))}
      </div>
    </div>
  );
}

/** A signal's last days in a row or a small card, with no words. */
export function MiniDays({
  values,
  kind,
  className = "h-6",
}: {
  values: readonly (number | null)[];
  kind: Kind;
  className?: string;
}) {
  const last = values.findLastIndex((value) => value !== null);
  return (
    <div aria-hidden className={className}>
      {last < 0 ? (
        <span className="block h-0.5 w-full translate-y-5 rounded-full bg-line" />
      ) : (
        <Drawing values={values} kind={kind} marked={last} />
      )}
    </div>
  );
}

/** Words over or under their day, kept inside the drawing. */
function DayWords({
  x,
  words,
  under = false,
}: {
  x: number;
  words: readonly [value: string, date: string];
  under?: boolean;
}) {
  const [value, date] = words;
  const edge = x < 18 ? "left" : x > 82 ? "right" : "middle";
  return (
    <span
      className={`absolute text-xs whitespace-nowrap ${under ? "top-full mt-1" : "bottom-full mb-1"} ${edge === "middle" ? "-translate-x-1/2" : ""}`}
      style={
        edge === "left"
          ? { left: 0 }
          : edge === "right"
            ? { right: 0 }
            : { left: `${String(x)}%` }
      }
    >
      <span className="font-semibold text-ink tabular-nums">{value}</span>{" "}
      <span className="text-muted">{date}</span>
    </span>
  );
}

/**
 * A signal's days with their words: the highest and, on a line, the lowest,
 * each with its date, over the first day and the last.
 */
export function DayChart({
  name,
  days,
  kind,
  text,
  today,
  chosen,
}: {
  /** What it shows, for a screen reader. */
  name: string;
  days: readonly SignalDay[];
  kind: Kind;
  text: (value: number) => string;
  today: string;
  /** The day in teal; none: the newest with a reading. */
  chosen?: string | undefined;
}) {
  const known = days.flatMap(({ value }, at) =>
    value === null ? [] : [{ value, at }],
  );
  const [first] = known;
  if (first === undefined) return null;
  const marked =
    chosen === undefined
      ? (known.at(-1)?.at ?? -1)
      : days.findIndex(({ date }) => date === chosen);
  const most = known.reduce((a, b) => (b.value > a.value ? b : a), first);
  const least = known.reduce((a, b) => (b.value < a.value ? b : a), first);
  const points = placed(
    days.map(({ value }) => value),
    kind,
  );
  const day = (at: number) => {
    const date = days[at]?.date ?? "";
    return date === today ? "Today" : shortDate(date);
  };
  // Every day the same: nothing stands out.
  const apart = known.length > 1 && most.value !== least.value;
  return (
    <div
      role="img"
      aria-label={`${name}: ${known.map(({ value, at }) => `${text(value)} on ${day(at)}`).join(", ")}`}
    >
      <div aria-hidden className="pt-6">
        <div
          className={`relative ${kind === "bars" ? "h-24 border-b border-line" : "h-[4.5rem]"}`}
        >
          <Drawing
            values={days.map(({ value }) => value)}
            kind={kind}
            marked={marked}
            named={apart ? [most.at, least.at] : []}
          />
          {apart && (
            <DayWords
              x={points[most.at]?.x ?? 0}
              words={[text(most.value), day(most.at)]}
            />
          )}
          {apart && kind === "line" && (
            <DayWords
              under
              x={points[least.at]?.x ?? 0}
              words={[text(least.value), day(least.at)]}
            />
          )}
        </div>
        <div
          className={`flex justify-between text-xs text-muted ${kind === "line" ? "mt-6 border-t border-line pt-1" : "pt-1"}`}
        >
          <span>{day(0)}</span>
          <span>{day(days.length - 1)}</span>
        </div>
      </div>
    </div>
  );
}
