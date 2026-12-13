// Pure React SVG trend charts for visit briefs (no dangerouslySetInnerHTML).
// Uses only Rufi's tokenized colours (packages/brand/tokens.css) so charts
// stay calm and accessible in both light and dark themes with zero clinical
// red/green/amber colouring.
import type { BriefChart } from "@rufi/contracts/briefs";
import { printedDate } from "./dates.ts";

const SVG_WIDTH = 520;
const SVG_HEIGHT = 190;
const PLOT_LEFT = 48;
const PLOT_RIGHT = 502;
const PLOT_TOP = 32;
const PLOT_BOTTOM = 156;
const X_INSET = 14;

const ISO_DATE_PREFIX = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  if (abs === 0) return "0";
  if (abs >= 1e9 || abs < 1e-4) return value.toPrecision(3);
  if (abs >= 1000) return String(Math.round(value));
  if (abs < 1) return String(Number(value.toPrecision(3)));
  return String(Math.round(value * 100) / 100);
}

function parseIsoTimeMs(date: string): number | undefined {
  const match = ISO_DATE_PREFIX.exec(date.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = match[2] === undefined ? 6 : Number(match[2]);
  const day = match[3] === undefined ? 15 : Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const ms = Date.UTC(year, month - 1, day);
  return Number.isNaN(ms) ? undefined : ms;
}

function formatAxisDate(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(trimmed))
    return printedDate(trimmed);
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed))
    return printedDate(trimmed.slice(0, 10));
  return trimmed;
}

function formatReferenceText(
  reference: NonNullable<BriefChart["reference"]>,
): string | undefined {
  if (reference.label !== undefined && reference.label.trim() !== "") {
    return `Ref ${reference.label.trim()}`;
  }
  if (reference.low !== undefined && reference.high !== undefined) {
    return `Ref ${formatNumber(reference.low)}–${formatNumber(reference.high)}`;
  }
  if (reference.low !== undefined)
    return `Ref ≥ ${formatNumber(reference.low)}`;
  if (reference.high !== undefined) {
    return `Ref ≤ ${formatNumber(reference.high)}`;
  }
  return undefined;
}

function niceTicks(min: number, max: number, targetCount = 4): number[] {
  const span = max - min;
  if (span <= 0 || !Number.isFinite(span)) return [min];
  const rawStep = span / Math.max(1, targetCount - 1);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const niceNorm =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  const step = niceNorm * magnitude;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    const clean = Math.abs(v) < step * 1e-9 ? 0 : Math.round(v * 1e6) / 1e6;
    ticks.push(clean);
    if (ticks.length >= 6) break;
  }
  return ticks.length > 0 ? ticks : [min, max];
}

function chooseLabelIndices(
  points: readonly { x: number; value: number }[],
): Set<number> {
  const n = points.length;
  if (n === 0) return new Set();
  let minIdx = 0;
  let maxIdx = 0;
  for (let i = 1; i < n; i++) {
    if ((points[i]?.value ?? 0) < (points[minIdx]?.value ?? 0)) minIdx = i;
    if ((points[i]?.value ?? 0) > (points[maxIdx]?.value ?? 0)) maxIdx = i;
  }
  const chosen = new Set<number>([0]);
  const placedX: number[] = [points[0]?.x ?? 0];
  const tryAdd = (idx: number, minGap: number) => {
    if (chosen.has(idx)) return;
    const x = points[idx]?.x ?? 0;
    if (placedX.every((other) => Math.abs(other - x) >= minGap)) {
      chosen.add(idx);
      placedX.push(x);
    }
  };
  if (n > 1) tryAdd(n - 1, 24);
  tryAdd(maxIdx, 30);
  tryAdd(minIdx, 30);
  if (n <= 8) {
    for (let i = 1; i < n - 1; i += 1) {
      tryAdd(i, 32);
    }
  }
  return chosen;
}

function chooseDateTickIndices(points: readonly { x: number }[]): number[] {
  const n = points.length;
  if (n <= 2) return points.map((_, i) => i);
  const maxTicks = Math.min(5, n);
  const candidates: number[] = [0];
  for (let slot = 1; slot < maxTicks - 1; slot++) {
    candidates.push(Math.round((slot * (n - 1)) / (maxTicks - 1)));
  }
  candidates.push(n - 1);
  const kept: number[] = [0];
  const lastIdx = n - 1;
  const lastX = points[lastIdx]?.x ?? 0;
  for (const idx of candidates.slice(1, -1)) {
    const x = points[idx]?.x ?? 0;
    const prevX = points[kept.at(-1) ?? 0]?.x ?? 0;
    if (x - prevX >= 68 && lastX - x >= 68) kept.push(idx);
  }
  if (kept.at(-1) !== lastIdx) kept.push(lastIdx);
  return kept;
}

function BriefChartCard({ chart }: { chart: BriefChart }) {
  const points = chart.points;
  const titleWithUnit =
    chart.unit !== undefined && chart.unit.trim() !== ""
      ? `${chart.title} (${chart.unit.trim()})`
      : chart.title;
  const refCaption =
    chart.reference !== undefined
      ? formatReferenceText(chart.reference)
      : undefined;

  const allValues: number[] = [];
  for (const p of points) {
    allValues.push(p.value);
    if (p.secondValue !== undefined) allValues.push(p.secondValue);
  }
  if (chart.reference?.low !== undefined) allValues.push(chart.reference.low);
  if (chart.reference?.high !== undefined) allValues.push(chart.reference.high);

  let yMin = allValues.length > 0 ? Math.min(...allValues) : 0;
  let yMax = allValues.length > 0 ? Math.max(...allValues) : 1;
  const rawSpan = yMax - yMin;
  if (yMin === yMax) {
    const pad = Number.isFinite(Math.abs(yMin) * 0.1)
      ? Math.max(Math.abs(yMin) * 0.1, 1)
      : 1;
    if (Number.isFinite(yMin - pad) && Number.isFinite(yMax + pad)) {
      yMin -= pad;
      yMax += pad;
    }
  } else if (Number.isFinite(rawSpan)) {
    const lowPad = yMin - rawSpan * 0.12;
    const highPad = yMax + rawSpan * 0.18;
    if (Number.isFinite(lowPad)) yMin = lowPad;
    if (Number.isFinite(highPad)) yMax = highPad;
  }

  const plotHeight = PLOT_BOTTOM - PLOT_TOP;
  const yOf = (value: number): number => {
    const span = yMax - yMin;
    let ratio: number;
    if (Number.isFinite(span) && span > 0) {
      ratio = (value - yMin) / span;
    } else {
      const halfSpan = yMax / 2 - yMin / 2;
      ratio =
        Number.isFinite(halfSpan) && halfSpan > 0
          ? (value / 2 - yMin / 2) / halfSpan
          : 0.5;
    }
    const clamped = Math.max(
      0,
      Math.min(1, Number.isFinite(ratio) ? ratio : 0.5),
    );
    return round1(PLOT_BOTTOM - clamped * plotHeight);
  };

  const parsedTimes = points.map((p) => parseIsoTimeMs(p.date));
  const numericTimes = parsedTimes.filter((t): t is number => t !== undefined);
  const useTimeAxis =
    numericTimes.length === points.length &&
    new Set(numericTimes).size === points.length &&
    points.length > 1;
  const minTime = useTimeAxis ? Math.min(...numericTimes) : 0;
  const maxTime = useTimeAxis ? Math.max(...numericTimes) : 1;
  const xStart = PLOT_LEFT + X_INSET;
  const xSpan = PLOT_RIGHT - PLOT_LEFT - X_INSET * 2;
  const xOf = (index: number): number => {
    if (points.length <= 1) return round1(xStart + xSpan / 2);
    if (useTimeAxis) {
      const t = parsedTimes[index] ?? minTime;
      return round1(xStart + ((t - minTime) / (maxTime - minTime)) * xSpan);
    }
    return round1(xStart + (index / (points.length - 1)) * xSpan);
  };

  const plotted = points.map((point, index) => ({
    ...point,
    x: xOf(index),
    y: yOf(point.value),
    y2: point.secondValue !== undefined ? yOf(point.secondValue) : undefined,
    isLast: index === points.length - 1,
  }));

  const refLow = chart.reference?.low;
  const refHigh = chart.reference?.high;
  const bandTop =
    refHigh !== undefined
      ? Math.max(PLOT_TOP, Math.min(PLOT_BOTTOM, yOf(refHigh)))
      : PLOT_TOP;
  const bandBottom =
    refLow !== undefined
      ? Math.max(PLOT_TOP, Math.min(PLOT_BOTTOM, yOf(refLow)))
      : PLOT_BOTTOM;
  const hasBand =
    (refLow !== undefined || refHigh !== undefined) && bandBottom > bandTop;

  const yTicks = niceTicks(yMin, yMax, 4).filter(
    (tick) => yOf(tick) >= PLOT_TOP - 1 && yOf(tick) <= PLOT_BOTTOM + 1,
  );
  const primaryPath =
    plotted.length >= 2
      ? plotted
          .map((p, i) => `${i === 0 ? "M" : "L"}${String(p.x)},${String(p.y)}`)
          .join(" ")
      : undefined;
  const secondary = plotted.filter(
    (p): p is typeof p & { y2: number } => p.y2 !== undefined,
  );
  const secondaryPath =
    secondary.length >= 2
      ? secondary
          .map((p, i) => `${i === 0 ? "M" : "L"}${String(p.x)},${String(p.y2)}`)
          .join(" ")
      : undefined;
  const labelled = chooseLabelIndices(plotted);
  const dateIndices = chooseDateTickIndices(plotted);

  return (
    <figure className="rounded-xl border border-line bg-surface px-4 py-3">
      <figcaption className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold text-ink">
          {chart.title}
          {chart.unit !== undefined && chart.unit.trim() !== "" && (
            <span className="ml-1.5 font-normal text-muted">
              ({chart.unit.trim()})
            </span>
          )}
        </span>
        {refCaption !== undefined && (
          <span className="text-xs text-muted">{refCaption}</span>
        )}
      </figcaption>
      <svg
        role="img"
        aria-label={titleWithUnit}
        viewBox={`0 0 ${String(SVG_WIDTH)} ${String(SVG_HEIGHT)}`}
        className="block h-auto w-full overflow-visible"
      >
        {hasBand && (
          <rect
            x={PLOT_LEFT}
            y={bandTop}
            width={PLOT_RIGHT - PLOT_LEFT}
            height={round1(bandBottom - bandTop)}
            fill="var(--accent-soft)"
            fillOpacity={0.7}
          />
        )}
        {[refHigh, refLow].map((bound, idx) => {
          if (bound === undefined) return null;
          const y = yOf(bound);
          if (y < PLOT_TOP || y > PLOT_BOTTOM) return null;
          return (
            <line
              key={idx}
              x1={PLOT_LEFT}
              y1={y}
              x2={PLOT_RIGHT}
              y2={y}
              stroke="var(--chart-1)"
              strokeOpacity={0.35}
              strokeWidth={0.9}
              strokeDasharray="3 3"
            />
          );
        })}
        {yTicks.map((tick) => {
          const y = yOf(tick);
          return (
            <g key={tick}>
              <line
                x1={PLOT_LEFT}
                y1={y}
                x2={PLOT_RIGHT}
                y2={y}
                stroke="var(--line)"
                strokeWidth={0.8}
              />
              <text
                x={PLOT_LEFT - 6}
                y={round1(y + 3)}
                textAnchor="end"
                className="fill-muted text-[0.6875rem] tabular-nums"
              >
                {formatNumber(tick)}
              </text>
            </g>
          );
        })}
        <line
          x1={PLOT_LEFT}
          y1={PLOT_BOTTOM}
          x2={PLOT_RIGHT}
          y2={PLOT_BOTTOM}
          stroke="var(--line)"
          strokeWidth={1}
        />
        {secondaryPath !== undefined && (
          <g>
            <path
              d={secondaryPath}
              fill="none"
              stroke="var(--chart-2)"
              strokeWidth={1.6}
              strokeDasharray="4 3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {secondary.map((p, idx) => (
              <circle
                key={idx}
                cx={p.x}
                cy={p.y2}
                r={2.5}
                fill={p.isLast ? "var(--chart-2)" : "var(--surface)"}
                stroke="var(--chart-2)"
                strokeWidth={1.4}
              />
            ))}
          </g>
        )}
        {primaryPath !== undefined && (
          <path
            d={primaryPath}
            fill="none"
            stroke="var(--chart-1)"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {plotted.map((p, index) => {
          const valueLabel =
            p.label !== undefined && p.label.trim() !== ""
              ? p.label.trim()
              : formatNumber(p.value);
          const labelY = round1(
            Math.max(PLOT_TOP + 9, p.y - (p.flag !== undefined ? 10 : 8)),
          );
          return (
            <g key={index}>
              {p.flag !== undefined && p.flag.trim() !== "" && (
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={6}
                  fill="none"
                  stroke="var(--chart-1)"
                  strokeOpacity={0.45}
                  strokeWidth={1}
                />
              )}
              <circle
                cx={p.x}
                cy={p.y}
                r={3}
                fill={p.isLast ? "var(--chart-1)" : "var(--surface)"}
                stroke="var(--chart-1)"
                strokeWidth={1.6}
              />
              {labelled.has(index) && (
                <text
                  x={p.x}
                  y={labelY}
                  textAnchor="middle"
                  className="fill-ink text-[0.6875rem] font-semibold tabular-nums"
                >
                  {valueLabel}
                </text>
              )}
            </g>
          );
        })}
        {dateIndices.map((idx, slot) => {
          const p = plotted[idx];
          if (!p) return null;
          const anchor =
            slot === 0
              ? "start"
              : slot === dateIndices.length - 1
                ? "end"
                : "middle";
          const x =
            slot === 0
              ? Math.max(PLOT_LEFT, p.x - 4)
              : slot === dateIndices.length - 1
                ? Math.min(PLOT_RIGHT, p.x + 4)
                : p.x;
          return (
            <text
              key={idx}
              x={round1(x)}
              y={SVG_HEIGHT - 12}
              textAnchor={anchor}
              className="fill-muted text-[0.6875rem]"
            >
              {formatAxisDate(p.date)}
            </text>
          );
        })}
      </svg>
      <ul className="sr-only">
        {points.map((point, index) => {
          const baseValue =
            point.label !== undefined && point.label.trim() !== ""
              ? point.label.trim()
              : point.secondValue !== undefined
                ? `${formatNumber(point.value)}/${formatNumber(point.secondValue)}`
                : formatNumber(point.value);
          const withSecond =
            point.secondValue !== undefined && !baseValue.includes("/")
              ? `${baseValue} / ${formatNumber(point.secondValue)}`
              : baseValue;
          const unitSuffix =
            chart.unit !== undefined && chart.unit.trim() !== ""
              ? ` ${chart.unit.trim()}`
              : "";
          const flagSuffix =
            point.flag !== undefined && point.flag.trim() !== ""
              ? ` (${point.flag.trim()})`
              : "";
          return (
            <li key={`${point.date}-${String(index)}`}>
              {`${point.date}: ${withSecond}${unitSuffix}${flagSuffix}`}
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

export function BriefCharts({ charts }: { charts: readonly BriefChart[] }) {
  if (charts.length === 0) return null;
  return (
    <section aria-labelledby="trends" className="mt-6">
      <h3 id="trends" className="mb-2 font-semibold">
        Trends
      </h3>
      <div className="space-y-3">
        {charts.map((chart, index) => (
          <BriefChartCard
            key={`${chart.title}-${String(index)}`}
            chart={chart}
          />
        ))}
      </div>
    </section>
  );
}
