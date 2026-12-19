// Vendor-neutral AI read tools for device data (docs/adr/0039):
// - get_device_trends: compact overview ({}) or daily, weekly, or monthly
//   merged trends (<= 400 periods, byte-budget paged <= 28,672 UTF-8 bytes)
// - get_device_window: high-resolution <= 72 h view (15m buckets, sleep
//   hypnograms, readings, workouts) in reporting_zone with actual UTC offsets
//   (byte-budget paged <= 28,672 UTF-8 bytes)
// - get_device_readings: bounded reverse-chronological list of clinical
//   readings, workouts, or sleep nights (<= 300 items and <= 28,672 UTF-8
//   bytes total response including wrapper, cursor paged)
//
// Strictly read-only and person-scoped from ToolContext.personId, matching
// get_records and read_doses. Never zero-fills missing days.
import { signHmac, verifyHmac } from "../devices/cursors.ts";
import {
  parseDetails,
  addDays,
  parseDayUtcMs,
  DAY_MS,
  preferredBuckets,
  deviceContext,
  dailySummaries,
  readNights,
  latestNight,
  latestSummary,
  sleepRows as selectSleep,
  readingPage,
  workoutPage,
  EVENT_PAGE_SIZE,
} from "../devices/selectors.ts";
import {
  READING_METRICS,
  SUMMARY_METRICS,
  WORKOUT_ACTIVITIES,
  type SummaryMetricKey,
} from "@rufi/contracts/devices";
import { Schema } from "effect";

import {
  averageClockTimeFrom1800,
  formatInZone,
  localToUtcMs,
  resolveStrictLocalToUtcMs,
  sleepHypnogram,
  summarizeSleepNights,
  type SleepEpisodeSummary,
  type SleepHypnogramEpisode,
} from "../devices/sleep.ts";
import { DEVICE_TYPES, summarySpec } from "../devices/types.ts";
import type { Store } from "../store/database.ts";
import { defineTool, Refusal } from "./registry.ts";

const WINDOW_MAX_MS = 72 * 60 * 60 * 1000;
const TREND_PERIODS_MAX = 400;
const READINGS_LIMIT_DEFAULT = EVENT_PAGE_SIZE;
const READINGS_LIMIT_MAX = 300;
/**
 * Max UTF-8 bytes for the FULL serialized MCP tool answer including the
 * `{"ok":true,"result":...}` wrapper from registry.ts (28 KB, safely below
 * every AI harness's ~32 KB spill-to-disk threshold).
 */
const MAX_TOOL_RESPONSE_BYTES = 28_672;

const toolAnswerBytes = (result: unknown): number =>
  Buffer.byteLength(JSON.stringify({ ok: true, result }), "utf8");

const SPARSE_TREND_READINGS = [
  "weight",
  "body_fat",
  "blood_pressure",
  "blood_glucose",
  "afib_burden",
] as const;
type SparseTrendReading = (typeof SPARSE_TREND_READINGS)[number];

const TREND_METRICS = [
  ...SUMMARY_METRICS,
  "sleep",
  "workout",
  ...SPARSE_TREND_READINGS,
] as const;
type TrendMetric = (typeof TREND_METRICS)[number];

const SUMMARY_METRIC_SET = new Set<string>(SUMMARY_METRICS);
const UNIT_BY_KEY = new Map<string, string | null>(
  DEVICE_TYPES.map((t) => [t.key, t.unit]),
);

const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
).annotate({ description: "Local day 'YYYY-MM-DD'." });

const WindowTime = Schema.String.check(
  Schema.isMinLength(16),
  Schema.isMaxLength(40),
).annotate({
  description: "Local 'YYYY-MM-DDTHH:MM' or ISO 8601 with offset/Z.",
});

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

const LOCAL_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const ISO_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

type ParsedBound =
  | { ok: true; ms: number }
  | { ok: false; problem: "invalid" | "nonexistent" | "ambiguous" };

/** Parses a local 'YYYY-MM-DDTHH:MM' (in `zone`) or ISO 8601 instant to UTC ms. */
function parseWindowBound(text: string, zone: string): ParsedBound {
  const local = LOCAL_TIME_RE.exec(text);
  if (local !== null) {
    const [, y = "", mo = "", d = "", h = "", mi = "", s = "00"] = local;
    if (parseDayUtcMs(`${y}-${mo}-${d}`) === undefined) {
      return { ok: false, problem: "invalid" };
    }
    if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) {
      return { ok: false, problem: "invalid" };
    }
    const resolved = resolveStrictLocalToUtcMs(
      `${y}-${mo}-${d}T${h}:${mi}:${s}`,
      zone,
    );
    if (!resolved.ok) return { ok: false, problem: resolved.kind };
    return { ok: true, ms: resolved.ms };
  }
  const iso = ISO_OFFSET_RE.exec(text);
  if (iso !== null) {
    const [, y = "", mo = "", d = "", h = "", mi = "", s = "0", , , oh, om] =
      iso;
    if (parseDayUtcMs(`${y}-${mo}-${d}`) === undefined) {
      return { ok: false, problem: "invalid" };
    }
    if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) {
      return { ok: false, problem: "invalid" };
    }
    if (oh !== undefined && (Number(oh) > 18 || Number(om) > 59)) {
      return { ok: false, problem: "invalid" };
    }
    const ms = Date.parse(text);
    return Number.isNaN(ms)
      ? { ok: false, problem: "invalid" }
      : { ok: true, ms };
  }
  return { ok: false, problem: "invalid" };
}

/** ISO 8601 week key ('YYYY-Www', Monday-based) for a calendar day 'YYYY-MM-DD'. */
function isoWeekKey(day: string): string {
  const ms = parseDayUtcMs(day) ?? 0;
  const date = new Date(ms);
  const dow = (date.getUTCDay() + 6) % 7; // Mon=0..Sun=6
  const thursday = new Date(ms + (3 - dow) * DAY_MS);
  const isoYear = thursday.getUTCFullYear();
  const jan4 = Date.UTC(isoYear, 0, 4);
  const jan4Dow = (new Date(jan4).getUTCDay() + 6) % 7;
  const week1Mon = jan4 - jan4Dow * DAY_MS;
  const week = Math.floor((thursday.getTime() - week1Mon) / (7 * DAY_MS)) + 1;
  return `${String(isoYear)}-W${String(week).padStart(2, "0")}`;
}

function periodKeyOf(day: string, by: "day" | "week" | "month"): string {
  if (by === "day") return day;
  if (by === "month") return day.slice(0, 7);
  return isoWeekKey(day);
}

function countPeriods(
  from: string,
  to: string,
  by: "day" | "week" | "month",
): number {
  const fromMs = parseDayUtcMs(from) ?? 0;
  const toMs = parseDayUtcMs(to) ?? 0;
  if (by === "day") return Math.floor((toMs - fromMs) / DAY_MS) + 1;
  if (by === "month") {
    const [fy = 0, fm = 1] = from.split("-").map(Number);
    const [ty = 0, tm = 1] = to.split("-").map(Number);
    return (ty - fy) * 12 + (tm - fm) + 1;
  }
  // Monday-aligned calendar weeks overlapping [from, to].
  const fromDow = (new Date(fromMs).getUTCDay() + 6) % 7;
  const toDow = (new Date(toMs).getUTCDay() + 6) % 7;
  const fromMon = fromMs - fromDow * DAY_MS;
  const toMon = toMs - toDow * DAY_MS;
  return Math.floor((toMon - fromMon) / (7 * DAY_MS)) + 1;
}

interface MetricCoverage {
  last_synced_at: string | null;
  allowed_from: string | null;
  history_from: string | null;
  backfill_done: boolean;
  status: "ok" | "empty_guarded" | "no_data";
}

function minStr(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a <= b ? a : b;
}

function maxStr(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a >= b ? a : b;
}

async function syncCoverageFor(
  store: Store,
  personId: string,
  metrics?: readonly string[],
): Promise<Map<string, MetricCoverage>> {
  let query = store.query
    .selectFrom("device_sync")
    .selectAll()
    .where("person_id", "=", personId);
  if (metrics !== undefined && metrics.length > 0) {
    query = query.where("metric", "in", [...metrics]);
  }
  const rows = await query.execute();
  const out = new Map<string, MetricCoverage>();
  for (const row of rows) {
    const prev = out.get(row.metric);
    if (prev === undefined) {
      out.set(row.metric, {
        last_synced_at: row.synced_at,
        allowed_from: row.allowed_from,
        history_from: row.history_from,
        backfill_done: row.backfill_done === 1,
        status: row.last_status === "empty_guarded" ? "empty_guarded" : "ok",
      });
    } else {
      out.set(row.metric, {
        last_synced_at: maxStr(prev.last_synced_at, row.synced_at),
        allowed_from: minStr(prev.allowed_from, row.allowed_from),
        history_from: minStr(prev.history_from, row.history_from),
        backfill_done: prev.backfill_done && row.backfill_done === 1,
        status:
          prev.status === "empty_guarded" || row.last_status === "empty_guarded"
            ? "empty_guarded"
            : "ok",
      });
    }
  }
  return out;
}

function formatReadingRow(
  row: {
    external_id: string;
    metric: string;
    start_ms: number;
    end_ms: number;
    value: number | null;
    value2: number | null;
    label: string | null;
    producer_name: string;
    device: string | null;
    details: string | null;
  },
  zone: string,
): Record<string, unknown> {
  const start = formatInZone(row.start_ms, zone);
  const end = formatInZone(row.end_ms, zone);
  const unit = UNIT_BY_KEY.get(row.metric) ?? null;
  const details = parseDetails(row.details);
  return {
    id: row.external_id,
    metric: row.metric,
    start: start.local,
    ...(row.end_ms !== row.start_ms && { end: end.local }),
    utc_offset: start.utcOffset,
    ...(row.metric === "blood_pressure"
      ? { systolic: row.value, diastolic: row.value2 }
      : {
          ...(row.value !== null && { value: row.value }),
          ...(row.value2 !== null && { value2: row.value2 }),
        }),
    ...(unit !== null && { unit }),
    ...(row.label !== null && { label: row.label }),
    producer: row.producer_name,
    ...(row.device !== null && { device: row.device }),
    ...(details !== undefined && { details }),
  };
}

function formatWorkoutRow(
  row: {
    external_id: string;
    activity: string;
    start_ms: number;
    end_ms: number;
    duration_s: number;
    distance_m: number | null;
    active_energy_kcal: number | null;
    avg_hr: number | null;
    max_hr: number | null;
    indoor: number | null;
    producer_name: string;
    device: string | null;
    details: string | null;
  },
  zone: string,
): Record<string, unknown> {
  const start = formatInZone(row.start_ms, zone);
  const end = formatInZone(row.end_ms, zone);
  const details = parseDetails(row.details);
  return {
    id: row.external_id,
    activity: row.activity,
    start: start.local,
    end: end.local,
    utc_offset: start.utcOffset,
    duration_min: round1(row.duration_s / 60),
    ...(row.distance_m !== null && { distance_m: round1(row.distance_m) }),
    ...(row.active_energy_kcal !== null && {
      active_energy_kcal: round1(row.active_energy_kcal),
    }),
    ...(row.avg_hr !== null && { avg_hr: round1(row.avg_hr) }),
    ...(row.max_hr !== null && { max_hr: round1(row.max_hr) }),
    ...(row.indoor !== null && { indoor: row.indoor === 1 }),
    producer: row.producer_name,
    ...(row.device !== null && { device: row.device }),
    ...(details !== undefined && { details }),
  };
}

interface ReadingsCursorPayload {
  v: "r";
  p: string;
  k: "readings" | "workouts" | "sleep_nights";
  m: string | null;
  a: string | null;
  f: string | null;
  t: string | null;
  s: number;
  y?: string;
  e?: string;
  w?: string;
}

interface TrendsCursorPayload {
  v: "t";
  p: string;
  ms: readonly string[];
  f: string;
  t: string;
  b: "day" | "week" | "month";
  pk: string;
}

interface WindowCursorPayload {
  v: "w";
  p: string;
  f: number;
  t: number;
  ms: number;
  o: number;
  i: string;
  so?: number;
}

function signReadingsCursor(payload: Omit<ReadingsCursorPayload, "v">): string {
  return signHmac({ v: "r", ...payload });
}

function verifyReadingsCursor(
  token: string,
  expected: Pick<ReadingsCursorPayload, "p" | "k" | "m" | "a" | "f" | "t">,
): ReadingsCursorPayload | undefined {
  const parsed = verifyHmac(token);
  if (parsed === undefined) return undefined;
  const obj = parsed as Partial<ReadingsCursorPayload>;
  if (
    obj.v !== "r" ||
    obj.p !== expected.p ||
    obj.k !== expected.k ||
    obj.m !== expected.m ||
    obj.a !== expected.a ||
    obj.f !== expected.f ||
    obj.t !== expected.t ||
    typeof obj.s !== "number"
  ) {
    return undefined;
  }
  return obj as ReadingsCursorPayload;
}

function signTrendsCursor(payload: Omit<TrendsCursorPayload, "v">): string {
  return signHmac({ v: "t", ...payload });
}

function verifyTrendsCursor(
  token: string,
  expected: Pick<TrendsCursorPayload, "p" | "ms" | "f" | "t" | "b">,
): TrendsCursorPayload | undefined {
  const parsed = verifyHmac(token);
  if (parsed === undefined) return undefined;
  const obj = parsed as Partial<TrendsCursorPayload>;
  if (
    obj.v !== "t" ||
    obj.p !== expected.p ||
    obj.f !== expected.f ||
    obj.t !== expected.t ||
    obj.b !== expected.b ||
    typeof obj.pk !== "string" ||
    !Array.isArray(obj.ms) ||
    obj.ms.length !== expected.ms.length ||
    !obj.ms.every((m, idx) => m === expected.ms[idx])
  ) {
    return undefined;
  }
  return obj as TrendsCursorPayload;
}

function signWindowCursor(payload: Omit<WindowCursorPayload, "v">): string {
  return signHmac({ v: "w", ...payload });
}

function verifyWindowCursor(
  token: string,
  expected: Pick<WindowCursorPayload, "p" | "f" | "t">,
): WindowCursorPayload | undefined {
  const parsed = verifyHmac(token);
  if (parsed === undefined) return undefined;
  const obj = parsed as Partial<WindowCursorPayload>;
  if (
    obj.v !== "w" ||
    obj.p !== expected.p ||
    obj.f !== expected.f ||
    obj.t !== expected.t ||
    typeof obj.ms !== "number" ||
    typeof obj.o !== "number" ||
    typeof obj.i !== "string" ||
    (obj.so !== undefined &&
      (typeof obj.so !== "number" || !Number.isInteger(obj.so) || obj.so < 0))
  ) {
    return undefined;
  }
  return obj as WindowCursorPayload;
}

/**
 * Packs formatted items into the response envelope so the FULL serialized
 * UTF-8 JSON (including the `{"ok":true,"result":...}` wrapper, envelope,
 * items, and `next` cursor) stays <= MAX_TOOL_RESPONSE_BYTES.
 * If even the first item alone exceeds the budget, strips its optional `details`
 * field (setting `details_omitted: true`) so pagination never stalls or overflows.
 */
function paginateToByteBudget<
  Row,
  Envelope extends Record<string, unknown>,
>(args: {
  rows: readonly Row[];
  limit: number;
  format: (row: Row) => Record<string, unknown>;
  makeCursor: (row: Row) => string;
  buildEnvelope: (
    items: Record<string, unknown>[],
    complete: boolean,
    next: string | undefined,
  ) => Envelope;
}): Envelope {
  const { rows, limit, format, makeCursor, buildEnvelope } = args;
  const items: Record<string, unknown>[] = [];
  let lastIncluded: Row | undefined;
  let capped = false;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row === undefined) break;
    if (items.length === limit) {
      capped = true;
      break;
    }
    const candidate = format(row);
    const moreAfterThis = i < rows.length - 1;
    const candidateNext = moreAfterThis ? makeCursor(row) : undefined;
    const trial = buildEnvelope(
      [...items, candidate],
      !moreAfterThis,
      candidateNext,
    );
    if (toolAnswerBytes(trial) <= MAX_TOOL_RESPONSE_BYTES) {
      items.push(candidate);
      lastIncluded = row;
      continue;
    }
    if (items.length > 0) {
      capped = true;
      break;
    }
    // Single item alone exceeds the byte budget: strip optional `details` and mark omitted.
    const { details: _dropped, ...slimBase } = candidate;
    const slim: Record<string, unknown> =
      "details" in candidate
        ? { ...slimBase, details_omitted: true }
        : candidate;
    items.push(slim);
    lastIncluded = row;
    if (moreAfterThis) {
      capped = true;
      break;
    }
  }

  const next =
    capped && lastIncluded !== undefined ? makeCursor(lastIncluded) : undefined;
  return buildEnvelope(items, !capped, next);
}

// ---------------------------------------------------------------------------
// 1. get_device_trends (overview mode + paginated trends)
// ---------------------------------------------------------------------------

async function runTrendsOverview(store: Store, personId: string) {
  const [ctx, syncMap, sumCounts, readCounts, workCounts, [latestWorkout]] =
    await Promise.all([
      deviceContext(store, personId),
      syncCoverageFor(store, personId),
      store.query
        .selectFrom("device_summaries")
        .select(["source_id", (eb) => eb.fn.countAll<number>().as("count")])
        .where("person_id", "=", personId)
        .groupBy("source_id")
        .execute(),
      store.query
        .selectFrom("device_readings")
        .select(["source_id", (eb) => eb.fn.countAll<number>().as("count")])
        .where("person_id", "=", personId)
        .groupBy("source_id")
        .execute(),
      store.query
        .selectFrom("device_workouts")
        .select(["source_id", (eb) => eb.fn.countAll<number>().as("count")])
        .where("person_id", "=", personId)
        .groupBy("source_id")
        .execute(),
      workoutPage(store, personId, { limit: 1 }),
    ]);

  const { reportingZone, sources: sourceRows } = ctx;
  const sumMap = new Map(sumCounts.map((r) => [r.source_id, r.count]));
  const readMap = new Map(readCounts.map((r) => [r.source_id, r.count]));
  const workMap = new Map(workCounts.map((r) => [r.source_id, r.count]));

  const sources = sourceRows.map((s) => ({
    name: s.name,
    system: s.system,
    last_synced_at: s.last_sync_at,
    summaries: sumMap.get(s.id) ?? 0,
    readings: readMap.get(s.id) ?? 0,
    workouts: workMap.get(s.id) ?? 0,
  }));

  const latestByMetric = new Map<
    string,
    { date: string; value?: number | string }
  >();

  for (const metric of SUMMARY_METRICS) {
    const preview = await latestSummary(
      store,
      ctx,
      metric,
      summarySpec(metric).grains.includes("15m"),
    );
    if (preview)
      latestByMetric.set(metric, {
        date: preview.date,
        ...(preview.value !== null && { value: round2(preview.value) }),
      });
  }
  for (const metric of READING_METRICS) {
    if (metric === "sleep") continue;
    const [row] = await readingPage(store, personId, { limit: 1 }, metric);
    if (!row) continue;
    const date = formatInZone(row.start_ms, reportingZone).date;
    let value: number | string | undefined;
    if (
      row.metric === "blood_pressure" &&
      row.value !== null &&
      row.value2 !== null
    ) {
      value = `${String(round1(row.value))}/${String(round1(row.value2))}`;
    } else if (row.metric === "ecg" && row.label !== null) {
      value =
        row.value !== null
          ? `${row.label} (${String(round1(row.value))})`
          : row.label;
    } else if (row.value !== null) {
      value = round2(row.value);
    } else if (row.label !== null) {
      value = row.label;
    }
    latestByMetric.set(row.metric, {
      date,
      ...(value !== undefined && { value }),
    });
  }

  // Latest sleep night.
  const night = await latestNight(store, ctx);
  if (night)
    latestByMetric.set("sleep", {
      date: night.main.wake_date,
      value: `${String(night.main.asleep_min)} min`,
    });

  // Latest workout.
  if (latestWorkout !== undefined) {
    latestByMetric.set("workout", {
      date: formatInZone(latestWorkout.start_ms, reportingZone).date,
      value: `${latestWorkout.activity} (${String(round1(latestWorkout.duration_s / 60))} min)`,
    });
  }

  const allMetricKeys = [
    ...new Set([...syncMap.keys(), ...latestByMetric.keys()]),
  ].sort((a, b) => a.localeCompare(b));

  const metrics: Record<
    string,
    MetricCoverage & {
      unit: string | null;
      latest_date: string | null;
      latest_value?: number | string;
    }
  > = {};
  for (const key of allMetricKeys) {
    const cov = syncMap.get(key) ?? {
      last_synced_at: null,
      allowed_from: null,
      history_from: null,
      backfill_done: false,
      status: "no_data" as const,
    };
    const latest = latestByMetric.get(key);
    metrics[key] = {
      unit: UNIT_BY_KEY.get(key) ?? null,
      ...cov,
      latest_date: latest?.date ?? null,
      ...(latest?.value !== undefined && { latest_value: latest.value }),
    };
  }

  const buildOverview = (
    includedSources: typeof sources,
    totalSources: number,
  ) => {
    const omitted = totalSources - includedSources.length;
    return {
      mode: "overview" as const,
      reporting_zone: reportingZone,
      sources: includedSources,
      ...(omitted > 0 && {
        sources_total: totalSources,
        sources_omitted: omitted,
      }),
      metrics,
    };
  };

  const fullOverview = buildOverview(sources, sources.length);
  if (toolAnswerBytes(fullOverview) <= MAX_TOOL_RESPONSE_BYTES) {
    return fullOverview;
  }

  const boundedSources: typeof sources = [];
  for (const src of sources) {
    const compact =
      src.name.length > 120
        ? { ...src, name: `${src.name.slice(0, 117)}...` }
        : src;
    boundedSources.push(compact);
    if (
      toolAnswerBytes(buildOverview(boundedSources, sources.length)) >
      MAX_TOOL_RESPONSE_BYTES
    ) {
      boundedSources.pop();
      break;
    }
  }
  return buildOverview(boundedSources, sources.length);
}

const TrendsInput = Schema.Struct({
  metrics: Schema.optionalKey(
    Schema.Array(Schema.Literals(TREND_METRICS))
      .check(Schema.isMinLength(1), Schema.isMaxLength(10))
      .annotate({
        description: "1–10 metrics; omit with from/to for synced overview.",
      }),
  ),
  from: Schema.optionalKey(Day),
  to: Schema.optionalKey(Day),
  by: Schema.optionalKey(Schema.Literals(["day", "week", "month"])),
  after: Schema.optionalKey(
    Schema.String.annotate({
      description: "`next` cursor with identical query.",
    }),
  ),
});

export const getDeviceTrends = defineTool({
  name: "get_device_trends",
  description: `Active person's Apple Health / device overview or trends (read only; Rufi chooses the person). Call with \`{}\` for synced sources, ranges, latest values, and coverage. Or pass 1–10 \`metrics\` with \`from\`/\`to\` grouped by \`day\`|\`week\`|\`month\` (max ${String(TREND_PERIODS_MAX)} periods; ${String(MAX_TOOL_RESPONSE_BYTES)} B cap, paginate via \`next\`/\`after\`). Missing days are omitted (never zero-filled) — check \`coverage\`. Sleep groups by wake date in \`reporting_zone\` (longest = main sleep, rest = naps; unstaged = null stages, weekly/monthly stage averages use staged nights only; bedtimes averaged circularly from 18:00).`,
  input: TrendsInput,
  callers: "model",
  readOnly: true,
  destructive: false,
  activitySummary: true,
  examples: [
    {
      metrics: ["steps", "resting_heart_rate", "sleep"],
      from: "2026-10-01",
      to: "2026-10-31",
      by: "day",
    },
    {
      metrics: ["weight", "blood_pressure", "workout"],
      from: "2026-01-01",
      to: "2026-12-31",
      by: "month",
    },
    {},
  ],
  run: async (input, { store, personId }) => {
    if (!store) return { note: "Rufi has no records yet." };
    if (personId === undefined) {
      throw new Refusal(
        "No person is chosen in Rufi, so device data can't be read. Ask the user which person they mean.",
      );
    }

    const noMetrics = input.metrics === undefined;
    const noFrom = input.from === undefined;
    const noTo = input.to === undefined;
    if (noMetrics && noFrom && noTo) {
      if (input.after !== undefined || input.by !== undefined) {
        throw new Refusal(
          "Pass `{}` with no arguments for a compact overview, or pass `metrics`, `from`, and `to` together for trends.",
        );
      }
      return runTrendsOverview(store, personId);
    }
    if (
      input.metrics === undefined ||
      input.from === undefined ||
      input.to === undefined
    ) {
      throw new Refusal(
        "Pass either `{}` for a compact overview of synced device data, or all of `metrics`, `from`, and `to` for trends.",
      );
    }

    const from = input.from;
    const to = input.to;
    const fromMsDay = parseDayUtcMs(from);
    const toMsDay = parseDayUtcMs(to);
    if (
      fromMsDay === undefined ||
      toMsDay === undefined ||
      toMsDay < fromMsDay
    ) {
      throw new Refusal(
        "Give from and to as real local days ('YYYY-MM-DD'), with from no later than to.",
      );
    }
    const by = input.by ?? "day";
    const periods = countPeriods(from, to, by);
    if (periods > TREND_PERIODS_MAX) {
      throw new Refusal(
        `That range spans ${String(periods)} ${by} periods (at most ${String(TREND_PERIODS_MAX)} per call). Use a coarser \`by\` (week or month) or a shorter date range.`,
      );
    }

    const totalDays = Math.floor((toMsDay - fromMsDay) / DAY_MS) + 1;
    const uniqueMetrics = [...new Set(input.metrics)];
    const sortedMetrics = [...uniqueMetrics].toSorted();
    const cursorScope = {
      p: personId,
      ms: sortedMetrics,
      f: from,
      t: to,
      b: by,
    } as const;

    let cursor: TrendsCursorPayload | undefined;
    if (input.after !== undefined) {
      cursor = verifyTrendsCursor(input.after, cursorScope);
      if (cursor === undefined) {
        throw new Refusal(
          "That `after` cursor isn't valid for this query: read again without it.",
        );
      }
    }

    const ctx = await deviceContext(store, personId);
    const { reportingZone } = ctx;
    const syncMap = await syncCoverageFor(store, personId, uniqueMetrics);
    const rangeStartMs = localToUtcMs(from, reportingZone);
    const rangeEndMs = localToUtcMs(addDays(to, 1), reportingZone);

    const series: Record<string, Record<string, unknown>[]> = {};
    const coverage: Record<
      string,
      MetricCoverage & {
        unit: string | null;
        days_observed: number;
        days_missing: number;
      }
    > = {};

    const recordCoverage = (metric: TrendMetric, observedDays: number) => {
      const base = syncMap.get(metric) ?? {
        last_synced_at: null,
        allowed_from: null,
        history_from: null,
        backfill_done: false,
        status: "no_data" as const,
      };
      coverage[metric] = {
        ...base,
        unit: UNIT_BY_KEY.get(metric) ?? null,
        days_observed: observedDays,
        days_missing: Math.max(0, totalDays - observedDays),
      };
    };

    // 1. Daily summary metrics
    const summaryKeys = uniqueMetrics.filter((m): m is SummaryMetricKey =>
      SUMMARY_METRIC_SET.has(m),
    );
    if (summaryKeys.length > 0) {
      const bestByMetricDay = await dailySummaries(
        store,
        ctx,
        summaryKeys,
        from,
        to,
      );
      for (const metric of summaryKeys) {
        const spec = summarySpec(metric);
        const dayRows = Array.from(
          bestByMetricDay.get(metric) ?? [],
          ([date, row]) => ({ date, row }),
        );
        recordCoverage(metric, dayRows.length);

        if (by === "day") {
          series[metric] = dayRows.map(({ date, row }) =>
            spec.aggregation === "sum"
              ? { date, sum: round2(row.sum ?? 0) }
              : {
                  date,
                  avg: round2(row.avg ?? 0),
                  ...(row.min !== null && { min: round2(row.min) }),
                  ...(row.max !== null && { max: round2(row.max) }),
                  ...(row.sample_count !== null && {
                    sample_count: row.sample_count,
                  }),
                },
          );
        } else {
          const buckets = new Map<string, (typeof dayRows)[number][]>();
          for (const item of dayRows) {
            const pk = periodKeyOf(item.date, by);
            const list = buckets.get(pk) ?? [];
            list.push(item);
            buckets.set(pk, list);
          }
          series[metric] = [...buckets.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([period, list]) => {
              if (spec.aggregation === "sum") {
                const total = list.reduce(
                  (acc, x) => acc + (x.row.sum ?? 0),
                  0,
                );
                return {
                  period,
                  days_observed: list.length,
                  sum: round2(total),
                  daily_avg: round2(total / list.length),
                };
              }
              const avgs = list
                .map((x) => x.row.avg)
                .filter((v): v is number => v !== null);
              const mins = list
                .map((x) => x.row.min ?? x.row.avg)
                .filter((v): v is number => v !== null);
              const maxs = list
                .map((x) => x.row.max ?? x.row.avg)
                .filter((v): v is number => v !== null);
              return {
                period,
                days_observed: list.length,
                avg_of_daily_means: round2(
                  avgs.reduce((a, b) => a + b, 0) / Math.max(1, avgs.length),
                ),
                ...(mins.length > 0 && { min: round2(Math.min(...mins)) }),
                ...(maxs.length > 0 && { max: round2(Math.max(...maxs)) }),
              };
            });
        }
      }
    }

    // 2. Sleep (computed on read via shared sleep.ts)
    if (uniqueMetrics.includes("sleep")) {
      const byDate = await readNights(store, ctx, from, to);
      recordCoverage("sleep", byDate.size);

      if (by === "day") {
        series["sleep"] = [...byDate.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, { main, naps, napMin }]) => ({
            date,

            sleep_start: main.sleep_start,
            sleep_end: main.sleep_end,
            ...(main.in_bed_min !== undefined && {
              in_bed_min: main.in_bed_min,
            }),
            asleep_min: main.asleep_min,
            core_min: main.core_min,
            deep_min: main.deep_min,
            rem_min: main.rem_min,
            ...(main.unspecified_min > 0 && {
              unspecified_min: main.unspecified_min,
            }),
            awake_min: main.awake_min,
            awakenings: main.awakenings,
            producer: main.producer_name,
            ...(naps.length > 0 && {
              nap_count: naps.length,
              nap_asleep_min: napMin,
            }),
          }));
      } else {
        const buckets = new Map<
          string,
          {
            days: Set<string>;
            mains: SleepEpisodeSummary[];
            naps: SleepEpisodeSummary[];
          }
        >();
        for (const [date, { main, naps }] of byDate.entries()) {
          const pk = periodKeyOf(date, by);
          const entry = buckets.get(pk) ?? {
            days: new Set<string>(),
            mains: [],
            naps: [],
          };
          entry.days.add(date);
          entry.mains.push(main);
          entry.naps.push(...naps);
          buckets.set(pk, entry);
        }
        series["sleep"] = [...buckets.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([period, { days, mains, naps }]) => {
            const n = Math.max(1, mains.length);
            // Average sleep stages only over nights with actual stage data.
            const staged = mains.filter(
              (
                m,
              ): m is SleepEpisodeSummary & {
                core_min: number;
                deep_min: number;
                rem_min: number;
              } =>
                m.core_min !== null &&
                m.deep_min !== null &&
                m.rem_min !== null,
            );
            const sn = staged.length;
            return {
              period,
              days_observed: days.size,
              nights_observed: mains.length,
              staged_nights: sn,
              avg_asleep_min: round1(
                mains.reduce((a, b) => a + b.asleep_min, 0) / n,
              ),
              avg_core_min:
                sn > 0
                  ? round1(staged.reduce((a, b) => a + b.core_min, 0) / sn)
                  : null,
              avg_deep_min:
                sn > 0
                  ? round1(staged.reduce((a, b) => a + b.deep_min, 0) / sn)
                  : null,
              avg_rem_min:
                sn > 0
                  ? round1(staged.reduce((a, b) => a + b.rem_min, 0) / sn)
                  : null,
              avg_awake_min: round1(
                mains.reduce((a, b) => a + b.awake_min, 0) / n,
              ),
              avg_bedtime: averageClockTimeFrom1800(
                mains.map((m) => m.sleep_start_ms),
                reportingZone,
              ),
              avg_wake_time: averageClockTimeFrom1800(
                mains.map((m) => m.sleep_end_ms),
                reportingZone,
              ),
              ...(naps.length > 0 && {
                nap_count: naps.length,
                nap_asleep_min: round1(
                  naps.reduce((a, b) => a + b.asleep_min, 0),
                ),
              }),
            };
          });
      }
    }

    // 3. Workouts
    if (uniqueMetrics.includes("workout")) {
      const workouts = await store.query
        .selectFrom("device_workouts")
        .select(["start_ms", "duration_s", "active_energy_kcal", "distance_m"])
        .where("person_id", "=", personId)
        .where("start_ms", ">=", rangeStartMs)
        .where("start_ms", "<", rangeEndMs)
        .orderBy("start_ms", "asc")
        .execute();

      const observedDays = new Set<string>();
      const buckets = new Map<
        string,
        { days: Set<string>; list: typeof workouts }
      >();
      for (const w of workouts) {
        const date = formatInZone(w.start_ms, reportingZone).date;
        if (date < from || date > to) continue;
        observedDays.add(date);
        const pk = periodKeyOf(date, by);
        const entry = buckets.get(pk) ?? { days: new Set<string>(), list: [] };
        entry.days.add(date);
        entry.list.push(w);
        buckets.set(pk, entry);
      }
      recordCoverage("workout", observedDays.size);
      series["workout"] = [...buckets.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([period, { days, list }]) => {
          const withEnergy = list.filter(
            (w): w is typeof w & { active_energy_kcal: number } =>
              w.active_energy_kcal !== null,
          );
          const withDistance = list.filter(
            (w): w is typeof w & { distance_m: number } =>
              w.distance_m !== null,
          );
          return {
            ...(by === "day"
              ? { date: period }
              : { period, days_observed: days.size }),
            workouts: list.length,
            duration_min: round1(
              list.reduce((acc, w) => acc + w.duration_s, 0) / 60,
            ),
            ...(withEnergy.length > 0 && {
              active_energy_kcal: round1(
                withEnergy.reduce((acc, w) => acc + w.active_energy_kcal, 0),
              ),
              ...(withEnergy.length < list.length && {
                energy_workouts: withEnergy.length,
              }),
            }),
            ...(withDistance.length > 0 && {
              distance_m: round1(
                withDistance.reduce((acc, w) => acc + w.distance_m, 0),
              ),
              ...(withDistance.length < list.length && {
                distance_workouts: withDistance.length,
              }),
            }),
          };
        });
    }

    // 4. Sparse numeric readings (weight, body_fat, blood_pressure, blood_glucose, afib_burden)
    const sparseKeys = uniqueMetrics.filter((m): m is SparseTrendReading =>
      (SPARSE_TREND_READINGS as readonly string[]).includes(m),
    );
    if (sparseKeys.length > 0) {
      const rows = await store.query
        .selectFrom("device_readings")
        .select(["metric", "start_ms", "value", "value2"])
        .where("person_id", "=", personId)
        .where("metric", "in", sparseKeys)
        .where("start_ms", ">=", rangeStartMs)
        .where("start_ms", "<", rangeEndMs)
        .orderBy("start_ms", "asc")
        .execute();

      for (const metric of sparseKeys) {
        const mine = rows.filter(
          (r): r is typeof r & { value: number } =>
            r.metric === metric && r.value !== null,
        );
        const observedDays = new Set<string>();
        const buckets = new Map<
          string,
          { days: Set<string>; list: typeof mine }
        >();
        for (const row of mine) {
          const date = formatInZone(row.start_ms, reportingZone).date;
          if (date < from || date > to) continue;
          observedDays.add(date);
          const pk = periodKeyOf(date, by);
          const entry = buckets.get(pk) ?? {
            days: new Set<string>(),
            list: [],
          };
          entry.days.add(date);
          entry.list.push(row);
          buckets.set(pk, entry);
        }
        recordCoverage(metric, observedDays.size);
        series[metric] = [...buckets.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([period, { days, list }]) => {
            const vals = list.map((r) => r.value);
            if (metric === "blood_pressure") {
              const dias = list
                .map((r) => r.value2)
                .filter((v): v is number => v !== null);
              return {
                ...(by === "day"
                  ? { date: period }
                  : { period, days_observed: days.size }),
                readings: list.length,
                systolic_avg: round1(
                  vals.reduce((a, b) => a + b, 0) / vals.length,
                ),
                systolic_min: round1(Math.min(...vals)),
                systolic_max: round1(Math.max(...vals)),
                ...(dias.length > 0 && {
                  diastolic_avg: round1(
                    dias.reduce((a, b) => a + b, 0) / dias.length,
                  ),
                  diastolic_min: round1(Math.min(...dias)),
                  diastolic_max: round1(Math.max(...dias)),
                }),
              };
            }
            return {
              ...(by === "day"
                ? { date: period }
                : { period, days_observed: days.size }),
              readings: list.length,
              avg: round2(vals.reduce((a, b) => a + b, 0) / vals.length),
              min: round2(Math.min(...vals)),
              max: round2(Math.max(...vals)),
            };
          });
      }
    }

    // Pack periods chronologically across all requested metrics so the full
    // serialized `{"ok":true,"result":...}` JSON stays <= MAX_TOOL_RESPONSE_BYTES.
    const byPeriod = new Map<string, Map<string, Record<string, unknown>>>();
    for (const metric of uniqueMetrics) {
      const points = series[metric] ?? [];
      for (const point of points) {
        const pk = String(by === "day" ? point["date"] : point["period"]);
        let entry = byPeriod.get(pk);
        if (entry === undefined) {
          entry = new Map();
          byPeriod.set(pk, entry);
        }
        entry.set(metric, point);
      }
    }

    const allPeriods = [...byPeriod.keys()].sort((a, b) => a.localeCompare(b));
    const remainingPeriods =
      cursor !== undefined
        ? allPeriods.filter((pk) => pk > cursor.pk)
        : allPeriods;

    const buildTrendsEnvelope = (
      pageSeries: Record<string, Record<string, unknown>[]>,
      complete: boolean,
      next: string | undefined,
      cappedHint: string | undefined,
    ) => ({
      reporting_zone: reportingZone,
      from,
      to,
      by,
      complete,
      ...(next !== undefined && { next }),
      ...(cappedHint !== undefined && { capped: cappedHint }),
      coverage,
      series: pageSeries,
    });

    // Fast path: if all remaining periods fit in one response, return immediately.
    const fullRemainingSeries: Record<string, Record<string, unknown>[]> = {};
    for (const metric of uniqueMetrics) fullRemainingSeries[metric] = [];
    for (const pk of remainingPeriods) {
      const metricPoints = byPeriod.get(pk);
      if (metricPoints === undefined) continue;
      for (const [metric, point] of metricPoints) {
        fullRemainingSeries[metric]?.push(point);
      }
    }
    const fullEnvelope = buildTrendsEnvelope(
      fullRemainingSeries,
      true,
      undefined,
      undefined,
    );
    if (toolAnswerBytes(fullEnvelope) <= MAX_TOOL_RESPONSE_BYTES) {
      return fullEnvelope;
    }

    const cappedHint =
      by === "day"
        ? "Response reached size limit; pass `after` with `next` to continue, or use `by: 'week'` or `by: 'month'`."
        : "Response reached size limit; pass `after` with `next` to continue, or use a coarser `by` or shorter range.";

    const pageSeries: Record<string, Record<string, unknown>[]> = {};
    for (const metric of uniqueMetrics) pageSeries[metric] = [];
    let includedCount = 0;
    let lastIncludedPk: string | undefined;
    let capped = false;

    for (let i = 0; i < remainingPeriods.length; i++) {
      const pk = remainingPeriods[i];
      if (pk === undefined) break;
      const metricPoints = byPeriod.get(pk);
      const pushedMetrics: string[] = [];
      if (metricPoints !== undefined) {
        for (const [metric, point] of metricPoints) {
          pageSeries[metric]?.push(point);
          pushedMetrics.push(metric);
        }
      }
      const moreAfterThis = i < remainingPeriods.length - 1;
      const candidateNext = moreAfterThis
        ? signTrendsCursor({ ...cursorScope, pk })
        : undefined;
      const trial = buildTrendsEnvelope(
        pageSeries,
        !moreAfterThis,
        candidateNext,
        moreAfterThis ? cappedHint : undefined,
      );
      if (toolAnswerBytes(trial) <= MAX_TOOL_RESPONSE_BYTES) {
        includedCount++;
        lastIncludedPk = pk;
        continue;
      }
      if (includedCount === 0) {
        // Always include at least 1 period so pagination makes forward progress.
        includedCount = 1;
        lastIncludedPk = pk;
        if (moreAfterThis) {
          capped = true;
          break;
        }
        continue;
      }
      for (const metric of pushedMetrics) {
        pageSeries[metric]?.pop();
      }
      capped = true;
      break;
    }

    const next =
      capped && lastIncludedPk !== undefined
        ? signTrendsCursor({ ...cursorScope, pk: lastIncludedPk })
        : undefined;
    return buildTrendsEnvelope(
      pageSeries,
      !capped,
      next,
      capped ? cappedHint : undefined,
    );
  },
});

// ---------------------------------------------------------------------------
// 2. get_device_window
// ---------------------------------------------------------------------------

const WindowInput = Schema.Struct({
  from: WindowTime,
  to: WindowTime,
  after: Schema.optionalKey(
    Schema.String.annotate({
      description: "`next` cursor with same from/to.",
    }),
  ),
});

export const getDeviceWindow = defineTool({
  name: "get_device_window",
  description: `High-resolution device view across ≤72 hours (read only; Rufi chooses the person): 15-min intraday buckets (heart_rate, steps, active_energy), sleep episodes with stage hypnograms, clinical/alert readings (BP, weight, glucose, rhythm/HR/hypertension alerts, ECG), and workouts. Local times use \`reporting_zone\` (ambiguous/nonexistent DST times need explicit offset). Cap ${String(MAX_TOOL_RESPONSE_BYTES)} B; paginate via \`next\`/\`after\`.`,
  input: WindowInput,
  callers: "model",
  readOnly: true,
  destructive: false,
  activitySummary: true,
  examples: [
    { from: "2026-10-08T13:00", to: "2026-10-08T16:00" },
    { from: "2026-10-07T21:00", to: "2026-10-08T10:00" },
  ],
  run: async (input, { store, personId }) => {
    if (!store) return { note: "Rufi has no records yet." };
    if (personId === undefined) {
      throw new Refusal(
        "No person is chosen in Rufi, so device data can't be read. Ask the user which person they mean.",
      );
    }
    const { reportingZone, ranks } = await deviceContext(store, personId);
    const parsedFrom = parseWindowBound(input.from, reportingZone);
    const parsedTo = parseWindowBound(input.to, reportingZone);
    for (const [label, parsed, raw] of [
      ["from", parsedFrom, input.from],
      ["to", parsedTo, input.to],
    ] as const) {
      if (!parsed.ok) {
        if (parsed.problem === "nonexistent") {
          throw new Refusal(
            `${label} ('${raw}') does not exist in ${reportingZone} due to a daylight saving spring-forward jump. Give an offset-bearing ISO 8601 timestamp instead.`,
          );
        }
        if (parsed.problem === "ambiguous") {
          throw new Refusal(
            `${label} ('${raw}') occurred twice in ${reportingZone} due to a daylight saving fall-back transition. Give an ISO 8601 timestamp with an explicit UTC offset.`,
          );
        }
        throw new Refusal(
          "Give from and to as real times ('YYYY-MM-DDTHH:MM' or ISO 8601 with offset), with from before to.",
        );
      }
    }
    if (!parsedFrom.ok || !parsedTo.ok || parsedTo.ms <= parsedFrom.ms) {
      throw new Refusal(
        "Give from and to as real times ('YYYY-MM-DDTHH:MM' or ISO 8601 with offset), with from before to.",
      );
    }
    const fromMs = parsedFrom.ms;
    const toMs = parsedTo.ms;
    if (toMs - fromMs > WINDOW_MAX_MS) {
      throw new Refusal(
        "get_device_window covers at most 72 hours. Use a narrower window, or use get_device_trends for longer ranges.",
      );
    }

    const windowScope = { p: personId, f: fromMs, t: toMs } as const;
    let cursor: WindowCursorPayload | undefined;
    if (input.after !== undefined) {
      cursor = verifyWindowCursor(input.after, windowScope);
      if (cursor === undefined) {
        throw new Refusal(
          "That `after` cursor isn't valid for this query: read again without it.",
        );
      }
    }

    const [syncMap, intradayRows, sleepRows, readingRows, workoutRows] =
      await Promise.all([
        syncCoverageFor(store, personId),
        store.query
          .selectFrom("device_summaries")
          .select([
            "source_id",
            "metric",
            "start_ms",
            "end_ms",
            "sum",
            "avg",
            "min",
            "max",
            "sample_count",
          ])
          .where("person_id", "=", personId)
          .where("grain", "=", "15m")
          .where("metric", "in", ["heart_rate", "steps", "active_energy"])
          .where("start_ms", "<", toMs)
          .where("end_ms", ">", fromMs)
          .orderBy("start_ms", "asc")
          .execute(),
        selectSleep(store, personId, { fromMs, toMs }),
        store.query
          .selectFrom("device_readings")
          .select([
            "system",
            "external_id",
            "metric",
            "start_ms",
            "end_ms",
            "value",
            "value2",
            "label",
            "producer_name",
            "device",
            "details",
          ])
          .where("person_id", "=", personId)
          .where("metric", "!=", "sleep")
          .where("start_ms", "<", toMs)
          .where("end_ms", ">=", fromMs)
          .orderBy("start_ms", "asc")
          .orderBy("system", "asc")
          .orderBy("external_id", "asc")
          .execute(),
        store.query
          .selectFrom("device_workouts")
          .select([
            "system",
            "external_id",
            "activity",
            "start_ms",
            "end_ms",
            "duration_s",
            "distance_m",
            "active_energy_kcal",
            "avg_hr",
            "max_hr",
            "indoor",
            "producer_name",
            "device",
            "details",
          ])
          .where("person_id", "=", personId)
          .where("start_ms", "<", toMs)
          .where("end_ms", ">", fromMs)
          .orderBy("start_ms", "asc")
          .orderBy("system", "asc")
          .orderBy("external_id", "asc")
          .execute(),
      ]);

    // Deduplicate 15m buckets across sources by source rank.
    const intradayBest = preferredBuckets(
      intradayRows,
      ranks,
      (r) => r.start_ms,
    );
    const formatIntradayEntries = (
      metric: "heart_rate" | "steps" | "active_energy",
    ): { startMs: number; item: Record<string, unknown> }[] => {
      const byStart = intradayBest.get(metric);
      if (byStart === undefined) return [];
      const spec = summarySpec(metric);
      return [...byStart.entries()]
        .sort(([a], [b]) => a - b)
        .map(([startMs, row]) => {
          const s = formatInZone(row.start_ms, reportingZone);
          const e = formatInZone(row.end_ms, reportingZone);
          return {
            startMs,
            item: {
              start: s.local,
              end: e.local,
              utc_offset: s.utcOffset,
              ...(spec.aggregation === "sum"
                ? { sum: round2(row.sum ?? 0) }
                : {
                    avg: round2(row.avg ?? 0),
                    ...(row.min !== null && { min: round2(row.min) }),
                    ...(row.max !== null && { max: round2(row.max) }),
                    ...(row.sample_count !== null && {
                      sample_count: row.sample_count,
                    }),
                  }),
            },
          };
        });
    };

    const sleep = sleepHypnogram(sleepRows, { reportingZone, fromMs, toMs });

    const lastSyncedAt = [...syncMap.values()].reduce<string | null>(
      (acc, c) => maxStr(acc, c.last_synced_at),
      null,
    );
    const guardedMetrics = [...syncMap.entries()]
      .filter(([, c]) => c.status === "empty_guarded")
      .map(([m]) => m)
      .toSorted();
    const metricsCoverage = Object.fromEntries(
      [...syncMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([metric, cov]) => [metric, cov]),
    );

    const fromLocal = formatInZone(fromMs, reportingZone);
    const toLocal = formatInZone(toMs, reportingZone);

    type WindowSections = {
      intraday: {
        heart_rate: Record<string, unknown>[];
        steps: Record<string, unknown>[];
        active_energy: Record<string, unknown>[];
      };
      sleep: (SleepHypnogramEpisode & {
        stages_offset?: number;
        stages_total?: number;
        stages_complete?: boolean;
      })[];
      readings: Record<string, unknown>[];
      workouts: Record<string, unknown>[];
    };

    const emptySections = (): WindowSections => ({
      intraday: { heart_rate: [], steps: [], active_energy: [] },
      sleep: [],
      readings: [],
      workouts: [],
    });

    const buildWindowEnvelope = (
      sections: WindowSections,
      complete: boolean,
      next: string | undefined,
      cappedHint: string | undefined,
    ) => ({
      reporting_zone: reportingZone,
      from: fromLocal.local,
      to: toLocal.local,
      utc_offset: fromLocal.utcOffset,
      complete,
      ...(next !== undefined && { next }),
      ...(cappedHint !== undefined && { capped: cappedHint }),
      intraday: sections.intraday,
      sleep: sections.sleep.map(
        ({ producer_id: _producer, source_id: _source, ...episode }) => episode,
      ),
      readings: sections.readings,
      workouts: sections.workouts,
      coverage: {
        last_synced_at: lastSyncedAt,
        status:
          guardedMetrics.length > 0
            ? "empty_guarded"
            : lastSyncedAt !== null
              ? "ok"
              : "no_data",
        ...(guardedMetrics.length > 0 && { guarded_metrics: guardedMetrics }),
        metrics: metricsCoverage,
      },
    });

    type WindowEntry =
      | {
          kind: "heart_rate" | "steps" | "active_energy";
          order: 0 | 1 | 2;
          ms: number;
          tie: string;
          item: Record<string, unknown>;
        }
      | {
          kind: "sleep";
          order: 3;
          ms: number;
          tie: string;
          item: SleepHypnogramEpisode;
        }
      | {
          kind: "readings";
          order: 4;
          ms: number;
          tie: string;
          item: Record<string, unknown>;
        }
      | {
          kind: "workouts";
          order: 5;
          ms: number;
          tie: string;
          item: Record<string, unknown>;
        };

    const entries: WindowEntry[] = [
      ...formatIntradayEntries("heart_rate").map(({ startMs, item }) => ({
        kind: "heart_rate" as const,
        order: 0 as const,
        ms: startMs,
        tie: "",
        item,
      })),
      ...formatIntradayEntries("steps").map(({ startMs, item }) => ({
        kind: "steps" as const,
        order: 1 as const,
        ms: startMs,
        tie: "",
        item,
      })),
      ...formatIntradayEntries("active_energy").map(({ startMs, item }) => ({
        kind: "active_energy" as const,
        order: 2 as const,
        ms: startMs,
        tie: "",
        item,
      })),
      ...sleep.map((ep) => ({
        kind: "sleep" as const,
        order: 3 as const,
        ms: ep.sleep_start_ms,
        tie: `${ep.wake_date}\0${String(ep.sleep_end_ms)}`,
        item: ep,
      })),
      ...readingRows.map((r) => ({
        kind: "readings" as const,
        order: 4 as const,
        ms: r.start_ms,
        tie: `${r.system}\0${r.external_id}`,
        item: formatReadingRow(r, reportingZone),
      })),
      ...workoutRows.map((w) => ({
        kind: "workouts" as const,
        order: 5 as const,
        ms: w.start_ms,
        tie: `${w.system}\0${w.external_id}`,
        item: formatWorkoutRow(w, reportingZone),
      })),
    ].sort(
      (a, b) =>
        a.ms - b.ms ||
        a.order - b.order ||
        (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0),
    );

    const remainingEntries =
      cursor !== undefined
        ? entries.filter((e) => {
            if (
              cursor.so !== undefined &&
              e.kind === "sleep" &&
              e.ms === cursor.ms &&
              e.order === cursor.o &&
              e.tie === cursor.i
            ) {
              return cursor.so < e.item.stages.length;
            }
            return (
              e.ms > cursor.ms ||
              (e.ms === cursor.ms &&
                (e.order > cursor.o ||
                  (e.order === cursor.o && e.tie > cursor.i)))
            );
          })
        : entries;

    const initialStageOffsetOf = (entry: WindowEntry): number =>
      cursor?.so !== undefined &&
      entry.kind === "sleep" &&
      entry.ms === cursor.ms &&
      entry.order === cursor.o &&
      entry.tie === cursor.i
        ? cursor.so
        : 0;

    const formatSleepSlice = (
      ep: Extract<WindowEntry, { kind: "sleep" }>["item"],
      offset: number,
      count: number,
    ): WindowSections["sleep"][number] => {
      if (offset === 0 && count === ep.stages.length) return ep;
      return {
        ...ep,
        stages: ep.stages.slice(offset, offset + count),
        stages_offset: offset,
        stages_total: ep.stages.length,
        stages_complete: offset + count >= ep.stages.length,
      };
    };

    const pushEntry = (
      sections: WindowSections,
      entry: WindowEntry,
      stageOffset = 0,
    ) => {
      if (entry.kind === "sleep") {
        sections.sleep.push(
          formatSleepSlice(
            entry.item,
            stageOffset,
            entry.item.stages.length - stageOffset,
          ),
        );
      } else if (entry.kind === "readings") sections.readings.push(entry.item);
      else if (entry.kind === "workouts") sections.workouts.push(entry.item);
      else sections.intraday[entry.kind].push(entry.item);
    };

    const popEntry = (sections: WindowSections, entry: WindowEntry) => {
      if (entry.kind === "sleep") sections.sleep.pop();
      else if (entry.kind === "readings") sections.readings.pop();
      else if (entry.kind === "workouts") sections.workouts.pop();
      else sections.intraday[entry.kind].pop();
    };

    // Fast path: if all remaining entries fit in one response, return immediately.
    const fullSections = emptySections();
    for (const entry of remainingEntries) {
      pushEntry(fullSections, entry, initialStageOffsetOf(entry));
    }
    const fullWindow = buildWindowEnvelope(
      fullSections,
      true,
      undefined,
      undefined,
    );
    if (toolAnswerBytes(fullWindow) <= MAX_TOOL_RESPONSE_BYTES) {
      return fullWindow;
    }

    const windowCappedHint =
      "Window reached size limit; pass `after` with `next` to continue, or use a narrower time window.";

    const pageSections = emptySections();
    let includedCount = 0;
    let lastIncluded: WindowEntry | undefined;
    let capped = false;

    for (let idx = 0; idx < remainingEntries.length; idx++) {
      const entry = remainingEntries[idx];
      if (entry === undefined) break;
      const stageOffset = initialStageOffsetOf(entry);
      pushEntry(pageSections, entry, stageOffset);
      const moreAfterThis = idx < remainingEntries.length - 1;
      const candidateNext = moreAfterThis
        ? signWindowCursor({
            ...windowScope,
            ms: entry.ms,
            o: entry.order,
            i: entry.tie,
          })
        : undefined;
      const trial = buildWindowEnvelope(
        pageSections,
        !moreAfterThis,
        candidateNext,
        moreAfterThis ? windowCappedHint : undefined,
      );
      if (toolAnswerBytes(trial) <= MAX_TOOL_RESPONSE_BYTES) {
        includedCount++;
        lastIncluded = entry;
        continue;
      }
      if (includedCount > 0) {
        popEntry(pageSections, entry);
        capped = true;
        break;
      }
      // Single entry alone exceeds the byte budget.
      popEntry(pageSections, entry);
      if (entry.kind === "sleep" && entry.item.stages.length > stageOffset) {
        // Page the sleep hypnogram across calls so zero stages are ever lost.
        const remainingStages = entry.item.stages.length - stageOffset;
        let lo = 1;
        let hi = remainingStages;
        let best = 1;
        while (lo <= hi) {
          const mid = Math.floor((lo + hi) / 2);
          const nextSo = stageOffset + mid;
          const moreStages = nextSo < entry.item.stages.length;
          const sliceNext =
            moreStages || moreAfterThis
              ? signWindowCursor({
                  ...windowScope,
                  ms: entry.ms,
                  o: entry.order,
                  i: entry.tie,
                  ...(moreStages && { so: nextSo }),
                })
              : undefined;
          pageSections.sleep.push(
            formatSleepSlice(entry.item, stageOffset, mid),
          );
          const sliceTrial = buildWindowEnvelope(
            pageSections,
            sliceNext === undefined,
            sliceNext,
            sliceNext !== undefined ? windowCappedHint : undefined,
          );
          const sliceBytes = toolAnswerBytes(sliceTrial);
          pageSections.sleep.pop();
          if (sliceBytes <= MAX_TOOL_RESPONSE_BYTES) {
            best = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        const nextSo = stageOffset + best;
        const moreStages = nextSo < entry.item.stages.length;
        pageSections.sleep.push(
          formatSleepSlice(entry.item, stageOffset, best),
        );
        if (moreStages) {
          const stageNext = signWindowCursor({
            ...windowScope,
            ms: entry.ms,
            o: entry.order,
            i: entry.tie,
            so: nextSo,
          });
          return buildWindowEnvelope(
            pageSections,
            false,
            stageNext,
            windowCappedHint,
          );
        }
        includedCount = 1;
        lastIncluded = entry;
        if (moreAfterThis) {
          capped = true;
          break;
        }
        continue;
      }
      if (entry.kind === "readings" || entry.kind === "workouts") {
        const { details: _dropped, ...slimBase } = entry.item;
        const slim: Record<string, unknown> =
          "details" in entry.item
            ? { ...slimBase, details_omitted: true }
            : entry.item;
        if (entry.kind === "readings") pageSections.readings.push(slim);
        else pageSections.workouts.push(slim);
      } else {
        pushEntry(pageSections, entry, stageOffset);
      }
      includedCount = 1;
      lastIncluded = entry;
      if (moreAfterThis) {
        capped = true;
        break;
      }
    }

    const next =
      capped && lastIncluded !== undefined
        ? signWindowCursor({
            ...windowScope,
            ms: lastIncluded.ms,
            o: lastIncluded.order,
            i: lastIncluded.tie,
          })
        : undefined;
    return buildWindowEnvelope(
      pageSections,
      !capped,
      next,
      capped ? windowCappedHint : undefined,
    );
  },
});

// ---------------------------------------------------------------------------
// 3. get_device_readings
// ---------------------------------------------------------------------------

const ReadingsInput = Schema.Struct({
  kind: Schema.Literals(["readings", "workouts", "sleep_nights"]),
  metric: Schema.optionalKey(
    Schema.Literals(READING_METRICS).annotate({
      description: "Only with kind 'readings'.",
    }),
  ),
  activity: Schema.optionalKey(
    Schema.Literals(WORKOUT_ACTIVITIES).annotate({
      description: "Only with kind 'workouts'.",
    }),
  ),
  from: Schema.optionalKey(Day),
  to: Schema.optionalKey(Day),
  limit: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(READINGS_LIMIT_MAX),
    ).annotate({
      description: `Max rows (1..${String(READINGS_LIMIT_MAX)}, default ${String(READINGS_LIMIT_DEFAULT)}).`,
    }),
  ),
  after: Schema.optionalKey(
    Schema.String.annotate({
      description: "`next` cursor with same filters.",
    }),
  ),
}).check(
  Schema.makeFilter(
    (input: { kind: string; metric?: unknown; activity?: unknown }) =>
      input.metric !== undefined && input.kind !== "readings"
        ? "Give metric only with kind 'readings'."
        : input.activity !== undefined && input.kind !== "workouts"
          ? "Give activity only with kind 'workouts'."
          : undefined,
  ),
);

export const getDeviceReadings = defineTool({
  name: "get_device_readings",
  description: `Reverse-chronological list of discrete device events (read only; Rufi chooses the person): clinical/alert \`readings\`, \`workouts\`, or summarized \`sleep_nights\`. Max ${String(READINGS_LIMIT_MAX)} items (default ${String(READINGS_LIMIT_DEFAULT)}) and ${String(MAX_TOOL_RESPONSE_BYTES)} B; paginate via \`next\`/\`after\`.`,
  input: ReadingsInput,
  callers: "model",
  readOnly: true,
  destructive: false,
  activitySummary: true,
  examples: [
    { kind: "readings", metric: "blood_pressure", from: "2026-10-01" },
    { kind: "workouts", activity: "running", limit: 50 },
    { kind: "sleep_nights", from: "2026-09-01", to: "2026-10-31" },
  ],
  run: async (input, { store, personId }) => {
    if (!store) return { note: "Rufi has no records yet." };
    if (personId === undefined) {
      throw new Refusal(
        "No person is chosen in Rufi, so device data can't be read. Ask the user which person they mean.",
      );
    }
    if (input.from !== undefined && parseDayUtcMs(input.from) === undefined) {
      throw new Refusal("Give `from` as a real local day ('YYYY-MM-DD').");
    }
    if (input.to !== undefined && parseDayUtcMs(input.to) === undefined) {
      throw new Refusal("Give `to` as a real local day ('YYYY-MM-DD').");
    }
    if (
      input.from !== undefined &&
      input.to !== undefined &&
      input.to < input.from
    ) {
      throw new Refusal("Give `from` no later than `to`.");
    }

    const scope = {
      p: personId,
      k: input.kind,
      m: input.metric ?? null,
      a: input.activity ?? null,
      f: input.from ?? null,
      t: input.to ?? null,
    } as const;

    let cursor: ReadingsCursorPayload | undefined;
    if (input.after !== undefined) {
      cursor = verifyReadingsCursor(input.after, scope);
      if (cursor === undefined) {
        throw new Refusal(
          "That `after` cursor isn't valid for this query: read again without it.",
        );
      }
    }

    const limit = input.limit ?? READINGS_LIMIT_DEFAULT;
    const { reportingZone } = await deviceContext(store, personId);
    const fromMs =
      input.from !== undefined
        ? localToUtcMs(input.from, reportingZone)
        : undefined;
    const toMs =
      input.to !== undefined
        ? localToUtcMs(addDays(input.to, 1), reportingZone)
        : undefined;

    const coverageMetrics =
      input.kind === "workouts"
        ? ["workout"]
        : input.kind === "sleep_nights"
          ? ["sleep"]
          : input.metric !== undefined
            ? [input.metric]
            : READING_METRICS.filter((m) => m !== "sleep");
    const syncMap = await syncCoverageFor(store, personId, coverageMetrics);
    const lastSyncedAt = [...syncMap.values()].reduce<string | null>(
      (acc, c) => maxStr(acc, c.last_synced_at),
      null,
    );
    const allowedFrom = [...syncMap.values()].reduce<string | null>(
      (acc, c) => minStr(acc, c.allowed_from),
      null,
    );
    const historyFrom = [...syncMap.values()].reduce<string | null>(
      (acc, c) => minStr(acc, c.history_from),
      null,
    );
    const guardedMetrics = [...syncMap.entries()]
      .filter(([, c]) => c.status === "empty_guarded")
      .map(([m]) => m)
      .toSorted();

    const coverage = {
      last_synced_at: lastSyncedAt,
      allowed_from: allowedFrom,
      history_from: historyFrom,
      status:
        guardedMetrics.length > 0
          ? "empty_guarded"
          : lastSyncedAt !== null
            ? "ok"
            : "no_data",
      ...(guardedMetrics.length > 0 && { guarded_metrics: guardedMetrics }),
    };

    const buildEnvelope = (
      items: Record<string, unknown>[],
      complete: boolean,
      next: string | undefined,
    ) => ({
      kind: input.kind,
      reporting_zone: reportingZone,
      items,
      returned: items.length,
      complete,
      ...(next !== undefined && { next }),
      coverage,
    });

    const filters = {
      ...(fromMs !== undefined && { fromMs }),
      ...(toMs !== undefined && { toMs }),
      ...(cursor && { after: cursor }),
      limit: limit + 1,
    };
    if (input.kind === "readings") {
      const rows = await readingPage(store, personId, filters, input.metric);
      return paginateToByteBudget({
        rows,
        limit,
        format: (row) => formatReadingRow(row, reportingZone),
        makeCursor: (row) =>
          signReadingsCursor({
            ...scope,
            s: row.start_ms,
            y: row.system,
            e: row.external_id,
          }),
        buildEnvelope,
      });
    }

    if (input.kind === "workouts") {
      const rows = await workoutPage(store, personId, filters, input.activity);
      return paginateToByteBudget({
        rows,
        limit,
        format: (row) => formatWorkoutRow(row, reportingZone),
        makeCursor: (row) =>
          signReadingsCursor({
            ...scope,
            s: row.start_ms,
            y: row.system,
            e: row.external_id,
          }),
        buildEnvelope,
      });
    }

    const episodes = summarizeSleepNights(
      await selectSleep(store, personId, filters),
      {
        reportingZone,
        ...(input.from !== undefined && { fromDate: input.from }),
        ...(input.to !== undefined && { toDate: input.to }),
      },
    )
      .sort(
        (a, b) =>
          b.wake_date.localeCompare(a.wake_date) ||
          b.sleep_start_ms - a.sleep_start_ms,
      )
      .filter((ep) => {
        if (cursor === undefined || cursor.w === undefined) return true;
        return (
          ep.wake_date < cursor.w ||
          (ep.wake_date === cursor.w && ep.sleep_start_ms < cursor.s)
        );
      });

    return paginateToByteBudget({
      rows: episodes,
      limit,
      format: (ep: SleepEpisodeSummary) => ({
        wake_date: ep.wake_date,
        kind: ep.kind,
        sleep_start: ep.sleep_start,
        sleep_end: ep.sleep_end,
        utc_offset: ep.utc_offset,
        ...(ep.in_bed_start !== undefined && {
          in_bed_start: ep.in_bed_start,
          in_bed_end: ep.in_bed_end,
          in_bed_min: ep.in_bed_min,
        }),
        asleep_min: ep.asleep_min,
        core_min: ep.core_min,
        deep_min: ep.deep_min,
        rem_min: ep.rem_min,
        ...(ep.unspecified_min > 0 && {
          unspecified_min: ep.unspecified_min,
        }),
        awake_min: ep.awake_min,
        awakenings: ep.awakenings,
        ...(ep.unknown_min !== undefined && { unknown_min: ep.unknown_min }),
        producer: ep.producer_name,
      }),
      makeCursor: (ep) =>
        signReadingsCursor({
          ...scope,
          w: ep.wake_date,
          s: ep.sleep_start_ms,
        }),
      buildEnvelope,
    });
  },
});
