// Rufi's one chart, everywhere values over time are drawn: Labs, Vitals, a
// thread, a visit brief. The lab's range is a neutral band with its words,
// the highest, lowest and latest value each say their date, and pointing at
// the line says any other. Home readings are a grey line behind the
// clinic's. MiniChart is the same line in a row or a card, with no words.
// Drawn at the width it has, so its text keeps its size.
import type { LineValue, ResultRow, ShownRow } from "@rufi/contracts/record";
import { type PointerEvent, useCallback, useState } from "react";
import {
  type ChartInput,
  type ChartPoint,
  type ChartRange,
  drawChart,
  drawMini,
} from "./chart-drawing.ts";
import { printedDate } from "./dates.ts";

const WIDEST = 1200;
/** Narrower than this, a chart is scaled down rather than crowded. */
const NARROWEST = 260;

/** The width a chart has to draw in, and how much larger the text is set. */
function useRoom() {
  const [room, setRoom] = useState({ width: 640, scale: 1 });
  const box = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const fit = () => {
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      setRoom({
        width: Math.max(
          NARROWEST,
          Math.min(WIDEST, Math.floor(element.clientWidth)),
        ),
        scale: rem / 16 || 1,
      });
    };
    fit();
    const resizes = new ResizeObserver(fit);
    resizes.observe(element);
    return () => {
      resizes.disconnect();
    };
  }, []);
  return [box, room] as const;
}

/** A test's line as the chart's points. */
export const pointsOf = (line: readonly LineValue[]): ChartPoint[] =>
  line.map((value) => ({
    date: value.measured.date,
    value: value.number,
    ...(value.second_number !== undefined && { second: value.second_number }),
    text: value.value,
  }));

const sameUnit = (a = "", b = "") =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The band for a test's line: the range on the newest value printed in the
 * line's own unit. The units are compared, never only the numbers: 0 is 0 in
 * any unit. `rows`: newest first; `unit`: the test's.
 */
export function rangeOf(
  rows: readonly (ShownRow | null)[],
  unit: string | undefined,
): ChartRange | undefined {
  const row = rows.find(
    (one): one is ResultRow =>
      one !== null &&
      !("problem" in one) &&
      one.kind === "result" &&
      (one.ref_low !== undefined || one.ref_high !== undefined) &&
      one.number !== undefined &&
      one.number === one.test_number &&
      sameUnit(one.unit, unit),
  );
  return (
    row && {
      ...(row.ref_low !== undefined && { low: row.ref_low }),
      ...(row.ref_high !== undefined && { high: row.ref_high }),
      text:
        row.range ??
        (row.ref_low === undefined
          ? `up to ${String(row.ref_high)}`
          : row.ref_high === undefined
            ? `from ${String(row.ref_low)}`
            : `${String(row.ref_low)}–${String(row.ref_high)}`),
    }
  );
}

/** What a screen reader says: every value and its date, and the range. */
function saidOf(
  title: string,
  { points, home = [], range, marks = [], tracks = [] }: ChartInput,
) {
  const at = ({ text, date }: ChartPoint) => `${text} on ${printedDate(date)}`;
  const latest = home.at(-1);
  return [
    `${title} over time: ${points.map(at).join(", ")}`,
    latest &&
      `At home: ${String(home.length)} readings, the latest ${at(latest)}`,
    range && `Lab range ${range.text}`,
    ...marks.map((mark) => `${mark.name}, ${printedDate(mark.date)}`),
    ...tracks.map((track) => `${track.name} ${track.note}`),
  ]
    .filter(Boolean)
    .join(". ");
}

export function Chart({
  title,
  height = 248,
  ...input
}: ChartInput & {
  /** What the values are, with their unit: the chart's spoken name. */
  title: string;
  /** The plot's height; tracks come under it. */
  height?: number;
}) {
  const [box, { width, scale }] = useRoom();
  const [tip, setTip] = useState<{ x: number; y: number; text: string }>();
  const drawing = drawChart(input, { width, height: height * scale, scale });
  if (drawing === undefined) return null;
  const { left, right, foot, band, spots } = drawing;
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const frame = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - frame.left) / frame.width) * width;
    const near = spots.reduce<(typeof spots)[number] | undefined>(
      (best, spot) =>
        best === undefined || Math.abs(spot.x - x) <= Math.abs(best.x - x)
          ? spot
          : best,
      undefined,
    );
    setTip(near && { x: near.x, y: near.y, text: near.tip });
  };
  return (
    <div ref={box} className="relative w-full">
      <svg
        role="img"
        aria-label={saidOf(title, input)}
        width={width}
        height={drawing.height}
        viewBox={`0 0 ${String(width)} ${String(drawing.height)}`}
        className="block h-auto max-w-full overflow-visible text-xs"
        onPointerMove={point}
        onPointerLeave={() => {
          setTip(undefined);
        }}
      >
        {band && (
          <rect
            className="fill-band"
            x={left}
            y={band.y}
            width={right - left}
            height={band.height}
            rx={3}
          />
        )}
        {drawing.ticks.map((tick, index) => (
          <g key={tick.text}>
            <line
              className="stroke-line"
              opacity={index === 0 ? 1 : 0.6}
              x1={left}
              x2={right}
              y1={tick.y}
              y2={tick.y}
            />
            <text
              className="fill-muted tabular-nums"
              x={left - 9}
              y={tick.y + 4}
              textAnchor="end"
            >
              {tick.text}
            </text>
          </g>
        ))}
        {drawing.dates.map((date) => (
          <text
            key={`${date.text}${String(date.x)}`}
            className="fill-muted"
            x={date.x}
            y={drawing.height - 7}
            textAnchor={date.anchor}
          >
            {date.text}
          </text>
        ))}
        {drawing.marks.map((mark) => (
          <g key={`${mark.name}${mark.date}`}>
            <line
              className="stroke-mark-ink"
              strokeDasharray="3 3"
              x1={mark.x}
              x2={mark.x}
              y1={4}
              y2={foot}
            />
            <text
              className="fill-ink font-medium"
              x={mark.x + (mark.anchor === "end" ? -8 : 8)}
              y={14 * scale}
              textAnchor={mark.anchor}
            >
              {mark.name}
            </text>
            <text
              className="fill-muted"
              x={mark.x + (mark.anchor === "end" ? -8 : 8)}
              y={29 * scale}
              textAnchor={mark.anchor}
            >
              {mark.date}
            </text>
          </g>
        ))}
        {drawing.homeLines.map((d) => (
          <path
            key={d}
            className="fill-none stroke-mark-ink"
            strokeWidth={1.5}
            strokeLinejoin="round"
            d={d}
          />
        ))}
        {drawing.lines.map((d, index) => (
          <path
            key={d}
            className="fill-none stroke-accent"
            opacity={index === 0 ? 1 : 0.55}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            d={d}
          />
        ))}
        {drawing.homeDots.map((dot) => (
          <circle
            key={`${String(dot.x)} ${String(dot.y)}`}
            className="fill-mark-ink"
            cx={dot.x}
            cy={dot.y}
            r={3.5}
          />
        ))}
        {drawing.dots.map((dot) => (
          <circle
            key={`${String(dot.x)} ${String(dot.y)}`}
            className={`stroke-accent ${dot.latest ? "fill-accent" : "fill-surface"}`}
            strokeWidth={2}
            cx={dot.x}
            cy={dot.y}
            r={4.5}
          />
        ))}
        {drawing.labels.map((label) => (
          // Its own ground behind the words keeps a line under them clear.
          <text
            key={`${label.value}${label.date}`}
            className={label.onBand ? "stroke-band" : "stroke-surface"}
            strokeWidth={4}
            strokeLinejoin="round"
            paintOrder="stroke"
            x={label.x}
            y={label.y}
            textAnchor={label.anchor}
          >
            <tspan className="fill-ink text-[0.8125rem] font-semibold tabular-nums">
              {label.value}
            </tspan>
            {drawing.stacked ? (
              <tspan className="fill-muted" x={label.x} dy="1.2em">
                {label.date}
              </tspan>
            ) : (
              <tspan className="fill-muted" dx={6}>
                {label.date}
              </tspan>
            )}
          </text>
        ))}
        {drawing.tracks.map(({ bar, ...track }) => (
          <g key={`${track.name}${track.note}`}>
            <text
              className="fill-ink"
              x={track.labelX}
              y={track.y}
              textAnchor={track.anchor}
            >
              {track.name}
              <tspan className="fill-muted" dx={6}>
                {track.note}
              </tspan>
            </text>
            {bar && (
              <rect
                className="fill-mark"
                x={bar.x}
                y={track.y + 6}
                width={bar.width}
                height={7}
                rx={3.5}
              />
            )}
          </g>
        ))}
        {tip && (
          <circle
            className="fill-none stroke-ink"
            strokeWidth={1.5}
            cx={tip.x}
            cy={tip.y}
            r={7}
          />
        )}
      </svg>
      {tip && (
        <span
          aria-hidden
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-ink px-2 py-1 text-xs whitespace-nowrap text-surface shadow-menu"
          style={{
            left: `clamp(60px, ${String((tip.x / width) * 100)}%, calc(100% - 60px))`,
            top: tip.y - 12,
          }}
        >
          {tip.text}
        </span>
      )}
    </div>
  );
}

/** What the band and the lines are, over a chart: only what it draws. */
export function ChartKey({
  range,
  unit,
  home = false,
}: {
  range?: ChartRange | undefined;
  /** The range's unit, where the value above it is in another. */
  unit?: string | undefined;
  /** The chart has the clinic's readings and home ones. */
  home?: boolean;
}) {
  if (range === undefined && !home) return null;
  return (
    <p className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
      {home && (
        <>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-2.5 rounded-full border-2 border-accent bg-surface"
            />
            Clinic
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-4 bg-mark-ink" />
            Home
          </span>
        </>
      )}
      {range && (
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className="h-3 w-4 rounded-sm border border-line bg-band"
          />
          Lab range {range.text} {unit}
        </span>
      )}
    </p>
  );
}

/** The same line in a row or a card; the words beside it say its values. */
export function MiniChart({
  points,
  range,
  width = 96,
  height = 32,
  className = "",
}: {
  points: readonly ChartPoint[];
  range?: ChartRange | undefined;
  width?: number;
  height?: number;
  className?: string;
}) {
  const drawing = drawMini(points, range, { width, height });
  if (drawing === undefined) return null;
  return (
    <svg
      aria-hidden
      data-mini-chart=""
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      className={`block max-w-full ${className}`}
    >
      {drawing.band && (
        <rect
          className="fill-band"
          y={drawing.band.y}
          width={width}
          height={drawing.band.height}
          rx={2}
        />
      )}
      <path
        className="fill-none stroke-mark-ink"
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
        d={drawing.d}
      />
      <circle
        className="fill-accent"
        cx={drawing.latest.x}
        cy={drawing.latest.y}
        r={3.5}
      />
    </svg>
  );
}
