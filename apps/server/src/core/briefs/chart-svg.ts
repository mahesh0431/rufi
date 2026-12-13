// Deterministic, zero-dependency SVG renderer for declarative trend charts
// inside visit brief PDFs (pdfmake) and tests. Uses Rufi's light print palette
// (packages/brand/tokens.css) with zero clinical red/green/amber colouring and
// strict XML escaping on every string.
import type { BriefChart } from "@rufi/contracts/briefs";
import { shownDate } from "../record/dates.ts";

const SVG_WIDTH = 520;
const SVG_HEIGHT = 190;
const PLOT_LEFT = 48;
const PLOT_RIGHT = 502;
const PLOT_TOP = 42;
const PLOT_BOTTOM = 158;
const X_INSET = 14;

/** Print palette from packages/brand/tokens.css (light tokens, no clinical colour). */
const COLOR_BG = "#ffffff";
const COLOR_BORDER = "#e5e7eb";
const COLOR_GRID = "#e5e7eb";
const COLOR_INK = "#2e2e32";
const COLOR_MUTED = "#6c6c75";
const COLOR_LINE = "#247b8c";
const COLOR_LINE_SECOND = "#4f46e5";
const COLOR_BAND = "#e4f3f6";

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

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

const ISO_DATE_PREFIX = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/;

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
  if (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(trimmed)) {
    return shownDate(trimmed);
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    return shownDate(trimmed.slice(0, 10));
  }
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
  if (reference.low !== undefined) {
    return `Ref ≥ ${formatNumber(reference.low)}`;
  }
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

/**
 * Renders a `BriefChart` into a standalone deterministic SVG string sized
 * `520 × 190` for crisp embedding in pdfmake visit brief PDFs.
 */
export function renderBriefChartSvg(chart: BriefChart): string {
  const points = chart.points;
  const headerTitle =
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

  const plotTop = refCaption !== undefined ? PLOT_TOP + 10 : PLOT_TOP;
  const plotHeight = PLOT_BOTTOM - plotTop;
  const yOf = (value: number): number => {
    const span = yMax - yMin;
    let ratio: number;
    if (Number.isFinite(span) && span > 0) {
      ratio = (value - yMin) / span;
    } else {
      // Overflow-safe half-scaled ratio when yMax - yMin exceeds Number.MAX_VALUE.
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

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(SVG_WIDTH)}" height="${String(SVG_HEIGHT)}" viewBox="0 0 ${String(SVG_WIDTH)} ${String(SVG_HEIGHT)}" role="img" aria-label="${escapeXml(headerTitle)}">`,
    `<rect x="0.5" y="0.5" width="${String(SVG_WIDTH - 1)}" height="${String(SVG_HEIGHT - 1)}" rx="8" fill="${COLOR_BG}" stroke="${COLOR_BORDER}" stroke-width="1"/>`,
    `<text x="14" y="20" font-family="Inter" font-size="11.5" font-weight="600" fill="${COLOR_INK}">${escapeXml(headerTitle)}</text>`,
  ];

  if (refCaption !== undefined) {
    parts.push(
      `<text x="14" y="33" font-family="Inter" font-size="8.5" fill="${COLOR_MUTED}">${escapeXml(refCaption)}</text>`,
    );
  }

  // Reference-range band (soft neutral-teal tint, never clinical red/green).
  const refLow = chart.reference?.low;
  const refHigh = chart.reference?.high;
  if (refLow !== undefined || refHigh !== undefined) {
    const bandTop =
      refHigh !== undefined
        ? Math.max(plotTop, Math.min(PLOT_BOTTOM, yOf(refHigh)))
        : plotTop;
    const bandBottom =
      refLow !== undefined
        ? Math.max(plotTop, Math.min(PLOT_BOTTOM, yOf(refLow)))
        : PLOT_BOTTOM;
    if (bandBottom > bandTop) {
      parts.push(
        `<rect x="${String(PLOT_LEFT)}" y="${String(bandTop)}" width="${String(PLOT_RIGHT - PLOT_LEFT)}" height="${String(round1(bandBottom - bandTop))}" fill="${COLOR_BAND}" fill-opacity="0.65"/>`,
      );
    }
    for (const bound of [refHigh, refLow]) {
      if (bound === undefined) continue;
      const y = yOf(bound);
      if (y >= plotTop && y <= PLOT_BOTTOM) {
        parts.push(
          `<line x1="${String(PLOT_LEFT)}" y1="${String(y)}" x2="${String(PLOT_RIGHT)}" y2="${String(y)}" stroke="${COLOR_LINE}" stroke-opacity="0.35" stroke-width="0.8" stroke-dasharray="3 3"/>`,
        );
      }
    }
  }

  // Horizontal gridlines & Y ticks.
  for (const tick of niceTicks(yMin, yMax, 4)) {
    const y = yOf(tick);
    if (y < plotTop - 1 || y > PLOT_BOTTOM + 1) continue;
    parts.push(
      `<line x1="${String(PLOT_LEFT)}" y1="${String(y)}" x2="${String(PLOT_RIGHT)}" y2="${String(y)}" stroke="${COLOR_GRID}" stroke-width="0.75"/>`,
      `<text x="${String(PLOT_LEFT - 6)}" y="${String(round1(y + 3))}" text-anchor="end" font-family="Inter" font-size="8.5" fill="${COLOR_MUTED}">${escapeXml(formatNumber(tick))}</text>`,
    );
  }

  // Baseline axis.
  parts.push(
    `<line x1="${String(PLOT_LEFT)}" y1="${String(PLOT_BOTTOM)}" x2="${String(PLOT_RIGHT)}" y2="${String(PLOT_BOTTOM)}" stroke="${COLOR_BORDER}" stroke-width="1"/>`,
  );

  // Secondary series (e.g. diastolic BP) if present.
  const secondary = plotted.filter(
    (p): p is typeof p & { y2: number } => p.y2 !== undefined,
  );
  if (secondary.length >= 2) {
    const d2 = secondary
      .map((p, i) => `${i === 0 ? "M" : "L"}${String(p.x)},${String(p.y2)}`)
      .join(" ");
    parts.push(
      `<path d="${d2}" fill="none" stroke="${COLOR_LINE_SECOND}" stroke-width="1.5" stroke-dasharray="4 3" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
    for (const p of secondary) {
      parts.push(
        `<circle cx="${String(p.x)}" cy="${String(p.y2)}" r="2.5" fill="${p.isLast ? COLOR_LINE_SECOND : COLOR_BG}" stroke="${COLOR_LINE_SECOND}" stroke-width="1.4"/>`,
      );
    }
  }

  // Primary series line.
  if (plotted.length >= 2) {
    const d = plotted
      .map((p, i) => `${i === 0 ? "M" : "L"}${String(p.x)},${String(p.y)}`)
      .join(" ");
    parts.push(
      `<path d="${d}" fill="none" stroke="${COLOR_LINE}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  }

  // Data points + exact printed value labels.
  const labelled = chooseLabelIndices(plotted);
  for (const [index, p] of plotted.entries()) {
    if (p.flag !== undefined && p.flag.trim() !== "") {
      parts.push(
        `<circle cx="${String(p.x)}" cy="${String(p.y)}" r="6" fill="none" stroke="${COLOR_LINE}" stroke-opacity="0.45" stroke-width="1"/>`,
      );
    }
    parts.push(
      `<circle cx="${String(p.x)}" cy="${String(p.y)}" r="3" fill="${p.isLast ? COLOR_LINE : COLOR_BG}" stroke="${COLOR_LINE}" stroke-width="1.5"/>`,
    );
    if (labelled.has(index)) {
      const valueLabel =
        p.label !== undefined && p.label.trim() !== ""
          ? p.label.trim()
          : formatNumber(p.value);
      const labelY = round1(
        Math.max(plotTop + 9, p.y - (p.flag !== undefined ? 10 : 7.5)),
      );
      parts.push(
        `<text x="${String(p.x)}" y="${String(labelY)}" text-anchor="middle" font-family="Inter" font-size="8.5" font-weight="600" fill="${COLOR_INK}">${escapeXml(valueLabel)}</text>`,
      );
    }
  }

  // Date axis labels.
  const dateIndices = chooseDateTickIndices(plotted);
  for (const [slot, idx] of dateIndices.entries()) {
    const p = plotted[idx];
    if (!p) continue;
    const anchor =
      slot === 0 ? "start" : slot === dateIndices.length - 1 ? "end" : "middle";
    const x =
      slot === 0
        ? Math.max(PLOT_LEFT, p.x - 4)
        : slot === dateIndices.length - 1
          ? Math.min(PLOT_RIGHT, p.x + 4)
          : p.x;
    parts.push(
      `<text x="${String(round1(x))}" y="${String(SVG_HEIGHT - 11)}" text-anchor="${anchor}" font-family="Inter" font-size="8.5" fill="${COLOR_MUTED}">${escapeXml(formatAxisDate(p.date))}</text>`,
    );
  }

  parts.push("</svg>");
  return parts.join("");
}
