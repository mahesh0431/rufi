// Vendor-neutral AI read tools for device data (docs/adr/0039):
// - get_device_trends: daily, weekly, or monthly merged trends (<= 400 periods)
// - get_device_window: high-resolution <= 72 h view (15m buckets, sleep
//   hypnograms, readings, workouts) in reporting_zone with actual UTC offsets
// - get_device_readings: bounded reverse-chronological list of clinical
//   readings, workouts, or sleep nights (<= 300 items and <= 32,768 UTF-8
//   bytes total response, cursor paged)
//
// Strictly read-only and person-scoped from ToolContext.personId, matching
// get_records and read_doses. Never zero-fills missing days.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  READING_METRICS,
  SUMMARY_METRICS,
  WORKOUT_ACTIVITIES,
  type SummaryMetricKey,
} from "@rufi/contracts/devices";
import { Schema } from "effect";
import { sql } from "kysely";
import {
  averageClockTimeFrom1800,
  formatInZone,
  localToUtcMs,
  resolveStrictLocalToUtcMs,
  SLEEP_QUERY_PAD_MS,
  sleepHypnogram,
  summarizeSleepNights,
  type SleepEpisodeSummary,
} from "../devices/sleep.ts";
import { DEVICE_TYPES, summarySpec } from "../devices/types.ts";
import type { Store } from "../store/database.ts";
import { defineTool, Refusal } from "./registry.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_MAX_MS = 72 * 60 * 60 * 1000;
const TREND_PERIODS_MAX = 400;
const READINGS_LIMIT_DEFAULT = 100;
const READINGS_LIMIT_MAX = 300;
const MAX_READINGS_BYTES = 32_768;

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
).annotate({ description: "A local day in the reporting zone, 'YYYY-MM-DD'." });

const WindowTime = Schema.String.check(
  Schema.isMinLength(16),
  Schema.isMaxLength(40),
).annotate({
  description:
    "A local time 'YYYY-MM-DDTHH:MM' (in reporting_zone; nonexistent or repeated DST times require an explicit offset) or ISO 8601 instant with offset/Z.",
});

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Parses a real 'YYYY-MM-DD' into UTC midnight ms, or undefined if invalid. */
function parseDayUtcMs(text: string): number | undefined {
  const ms = Date.parse(`${text}T00:00:00Z`);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text
    ? undefined
    : ms;
}

function addDays(day: string, delta: number): string {
  const ms = parseDayUtcMs(day);
  if (ms === undefined) return day;
  return new Date(ms + delta * DAY_MS).toISOString().slice(0, 10);
}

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

/** Resolves the person's reporting IANA time zone (persisted on source, else Mac local). */
async function resolveReportingZone(
  store: Store,
  personId: string,
): Promise<string> {
  const row = await store.query
    .selectFrom("device_sources")
    .select("reporting_zone")
    .where("person_id", "=", personId)
    .where("reporting_zone", "is not", null)
    .orderBy("last_sync_at", "desc")
    .orderBy("created_at", "desc")
    .limit(1)
    .executeTakeFirst();
  return (
    row?.reporting_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  );
}

/** Preference order of a person's device sources (most recently synced first). */
async function sourceRank(
  store: Store,
  personId: string,
): Promise<Map<string, number>> {
  const rows = await store.query
    .selectFrom("device_sources")
    .select("id")
    .where("person_id", "=", personId)
    .orderBy("last_sync_at", "desc")
    .orderBy("created_at", "desc")
    .execute();
  return new Map(rows.map((r, i) => [r.id, i]));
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

function parseDetails(
  text: string | null,
): Record<string, unknown> | undefined {
  if (text === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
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

// Per-process HMAC key binding opaque pagination cursors to person & filters.
const CURSOR_SECRET = randomBytes(32);

interface CursorPayload {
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

function signCursor(payload: CursorPayload): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", CURSOR_SECRET)
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

function verifyCursor(
  token: string,
  expected: Pick<CursorPayload, "p" | "k" | "m" | "a" | "f" | "t">,
): CursorPayload | undefined {
  const parts = token.split(".");
  if (parts.length !== 2) return undefined;
  const [body = "", sig = ""] = parts;
  const want = createHmac("sha256", CURSOR_SECRET)
    .update(body)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const wantBuf = Buffer.from(want);
  if (sigBuf.length !== wantBuf.length || !timingSafeEqual(sigBuf, wantBuf)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const obj = parsed as Partial<CursorPayload>;
  if (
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
  return obj as CursorPayload;
}

/**
 * Packs formatted items into the response envelope so the FULL serialized
 * UTF-8 JSON (outer envelope + items + `next` cursor) stays <= MAX_READINGS_BYTES.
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
    const size = Buffer.byteLength(JSON.stringify(trial), "utf8");
    if (size <= MAX_READINGS_BYTES) {
      items.push(candidate);
      lastIncluded = row;
      continue;
    }
    if (items.length > 0) {
      capped = true;
      break;
    }
    // Single item alone exceeds 32 KB: strip optional `details` and mark omitted.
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
// 1. get_device_trends
// ---------------------------------------------------------------------------

const TrendsInput = Schema.Struct({
  metrics: Schema.Array(Schema.Literals(TREND_METRICS))
    .check(Schema.isMinLength(1), Schema.isMaxLength(10))
    .annotate({
      description:
        "1 to 10 device metrics to read (daily summaries, sleep, workout, weight, body_fat, blood_pressure, blood_glucose, afib_burden).",
    }),
  from: Day,
  to: Day,
  by: Schema.optionalKey(
    Schema.Literals(["day", "week", "month"]).annotate({
      description:
        "Period grouping: day (default), week (ISO Monday-start), or month.",
    }),
  ),
});

export const getDeviceTrends = defineTool({
  name: "get_device_trends",
  description: `The active person's device data trends across 1 to 10 metrics (${TREND_METRICS.join(", ")}) from local day \`from\` to \`to\`, grouped by \`day\` (default), \`week\`, or \`month\`. Caps at ${String(TREND_PERIODS_MAX)} periods per call (ask with a coarser \`by\` or shorter range beyond that). Missing days are omitted and never filled with zero: check \`coverage\` for \`days_observed\`, \`days_missing\`, \`last_synced_at\`, \`allowed_from\`, \`history_from\`, and \`status\` (\`ok\`, \`empty_guarded\`, or \`no_data\`). Sleep nights are grouped by wake date in \`reporting_zone\` (longest episode = main sleep, rest = naps; unstaged nights have null core/deep/rem), with weekly/monthly stage averages computed across staged nights only and bedtimes averaged circularly from 18:00. Read only. Rufi chooses the person, not you.`,
  input: TrendsInput,
  callers: "model",
  readOnly: true,
  destructive: false,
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
  ],
  run: async (input, { store, personId }) => {
    if (!store) return { note: "Rufi has no records yet." };
    if (personId === undefined) {
      throw new Refusal(
        "No person is chosen in Rufi, so device data can't be read. Ask the user which person they mean.",
      );
    }
    const fromMsDay = parseDayUtcMs(input.from);
    const toMsDay = parseDayUtcMs(input.to);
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
    const periods = countPeriods(input.from, input.to, by);
    if (periods > TREND_PERIODS_MAX) {
      throw new Refusal(
        `That range spans ${String(periods)} ${by} periods (at most ${String(TREND_PERIODS_MAX)} per call). Use a coarser \`by\` (week or month) or a shorter date range.`,
      );
    }

    const totalDays = Math.floor((toMsDay - fromMsDay) / DAY_MS) + 1;
    const uniqueMetrics = [...new Set(input.metrics)];
    const reportingZone = await resolveReportingZone(store, personId);
    const [ranks, syncMap] = await Promise.all([
      sourceRank(store, personId),
      syncCoverageFor(store, personId, uniqueMetrics),
    ]);

    const rangeStartMs = localToUtcMs(input.from, reportingZone);
    const rangeEndMs = localToUtcMs(addDays(input.to, 1), reportingZone);

    const series: Record<string, unknown[]> = {};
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
      const rows = await store.query
        .selectFrom("device_summaries")
        .select([
          "source_id",
          "metric",
          "local_date",
          "sum",
          "avg",
          "min",
          "max",
          "sample_count",
        ])
        .where("person_id", "=", personId)
        .where("grain", "=", "day")
        .where("metric", "in", summaryKeys)
        .where("local_date", ">=", input.from)
        .where("local_date", "<=", input.to)
        .orderBy("local_date", "asc")
        .execute();

      // Deduplicate same (metric, local_date) across multiple device sources.
      const bestByMetricDay = new Map<
        string,
        Map<string, { rank: number; row: (typeof rows)[number] }>
      >();
      for (const row of rows) {
        if (row.local_date === null) continue;
        const rank = ranks.get(row.source_id) ?? Number.MAX_SAFE_INTEGER;
        let byDay = bestByMetricDay.get(row.metric);
        if (byDay === undefined) {
          byDay = new Map();
          bestByMetricDay.set(row.metric, byDay);
        }
        const prev = byDay.get(row.local_date);
        if (prev === undefined || rank < prev.rank) {
          byDay.set(row.local_date, { rank, row });
        }
      }

      for (const metric of summaryKeys) {
        const spec = summarySpec(metric);
        const byDay = bestByMetricDay.get(metric);
        const dayRows = byDay
          ? [...byDay.entries()]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([date, v]) => ({ date, row: v.row }))
          : [];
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
      const sleepRows = await store.query
        .selectFrom("device_readings")
        .select(["start_ms", "end_ms", "label", "producer_id", "producer_name"])
        .where("person_id", "=", personId)
        .where("metric", "=", "sleep")
        .where("start_ms", "<", rangeEndMs + SLEEP_QUERY_PAD_MS)
        .where("end_ms", ">", rangeStartMs - SLEEP_QUERY_PAD_MS)
        .execute();

      const episodes = summarizeSleepNights(
        sleepRows
          .filter((r): r is typeof r & { label: string } => r.label !== null)
          .map((r) => ({
            start_ms: r.start_ms,
            end_ms: r.end_ms,
            label: r.label,
            producer_id: r.producer_id,
            producer_name: r.producer_name,
          })),
        { reportingZone, fromDate: input.from, toDate: input.to },
      );

      const byDate = new Map<
        string,
        { main?: SleepEpisodeSummary; naps: SleepEpisodeSummary[] }
      >();
      for (const ep of episodes) {
        const entry = byDate.get(ep.wake_date) ?? { naps: [] };
        if (ep.kind === "main") entry.main = ep;
        else entry.naps.push(ep);
        byDate.set(ep.wake_date, entry);
      }
      recordCoverage("sleep", byDate.size);

      if (by === "day") {
        series["sleep"] = [...byDate.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, { main, naps }]) => ({
            date,
            ...(main !== undefined && {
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
            }),
            ...(naps.length > 0 && {
              nap_count: naps.length,
              nap_asleep_min: round1(
                naps.reduce((acc, n) => acc + n.asleep_min, 0),
              ),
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
          if (main !== undefined) entry.mains.push(main);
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
        if (date < input.from || date > input.to) continue;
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
          if (date < input.from || date > input.to) continue;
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

    return {
      reporting_zone: reportingZone,
      from: input.from,
      to: input.to,
      by,
      coverage,
      series,
    };
  },
});

// ---------------------------------------------------------------------------
// 2. get_device_window
// ---------------------------------------------------------------------------

const WindowInput = Schema.Struct({
  from: WindowTime,
  to: WindowTime,
});

export const getDeviceWindow = defineTool({
  name: "get_device_window",
  description:
    "High-resolution view of the active person's device data across a short time window (at most 72 hours): 15-minute intraday buckets for heart_rate, steps, and active_energy; overlapping sleep episodes with full stage hypnograms; all clinical/alert readings (paired blood pressure, weight, glucose, rhythm/HR/hypertension alerts, ECG); and workouts. Pass `from` and `to` as local 'YYYY-MM-DDTHH:MM' (in `reporting_zone`; nonexistent spring-forward or repeated fall-back DST times require an explicit offset) or ISO 8601 instants with offset/Z. Timestamps are returned in `reporting_zone` with their actual UTC offset (e.g. +05:30), alongside per-metric sync coverage. Read only. Rufi chooses the person, not you.",
  input: WindowInput,
  callers: "model",
  readOnly: true,
  destructive: false,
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
    const reportingZone = await resolveReportingZone(store, personId);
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

    const [ranks, syncMap, intradayRows, sleepRows, readingRows, workoutRows] =
      await Promise.all([
        sourceRank(store, personId),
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
        store.query
          .selectFrom("device_readings")
          .select([
            "start_ms",
            "end_ms",
            "label",
            "producer_id",
            "producer_name",
          ])
          .where("person_id", "=", personId)
          .where("metric", "=", "sleep")
          .where("start_ms", "<", toMs + SLEEP_QUERY_PAD_MS)
          .where("end_ms", ">", fromMs - SLEEP_QUERY_PAD_MS)
          .execute(),
        store.query
          .selectFrom("device_readings")
          .select([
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
          .execute(),
        store.query
          .selectFrom("device_workouts")
          .select([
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
          .execute(),
      ]);

    // Deduplicate 15m buckets across sources by source rank.
    const intradayBest = new Map<
      string,
      Map<number, { rank: number; row: (typeof intradayRows)[number] }>
    >();
    for (const row of intradayRows) {
      const rank = ranks.get(row.source_id) ?? Number.MAX_SAFE_INTEGER;
      let byStart = intradayBest.get(row.metric);
      if (byStart === undefined) {
        byStart = new Map();
        intradayBest.set(row.metric, byStart);
      }
      const prev = byStart.get(row.start_ms);
      if (prev === undefined || rank < prev.rank) {
        byStart.set(row.start_ms, { rank, row });
      }
    }

    const formatIntraday = (
      metric: "heart_rate" | "steps" | "active_energy",
    ) => {
      const byStart = intradayBest.get(metric);
      if (byStart === undefined) return [];
      const spec = summarySpec(metric);
      return [...byStart.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, { row }]) => {
          const s = formatInZone(row.start_ms, reportingZone);
          const e = formatInZone(row.end_ms, reportingZone);
          return {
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
          };
        });
    };

    const sleep = sleepHypnogram(
      sleepRows
        .filter((r): r is typeof r & { label: string } => r.label !== null)
        .map((r) => ({
          start_ms: r.start_ms,
          end_ms: r.end_ms,
          label: r.label,
          producer_id: r.producer_id,
          producer_name: r.producer_name,
        })),
      { reportingZone, fromMs, toMs },
    );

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

    return {
      reporting_zone: reportingZone,
      from: fromLocal.local,
      to: toLocal.local,
      utc_offset: fromLocal.utcOffset,
      intraday: {
        heart_rate: formatIntraday("heart_rate"),
        steps: formatIntraday("steps"),
        active_energy: formatIntraday("active_energy"),
      },
      sleep,
      readings: readingRows.map((r) => formatReadingRow(r, reportingZone)),
      workouts: workoutRows.map((w) => formatWorkoutRow(w, reportingZone)),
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
    };
  },
});

// ---------------------------------------------------------------------------
// 3. get_device_readings
// ---------------------------------------------------------------------------

const ReadingsInput = Schema.Struct({
  kind: Schema.Literals(["readings", "workouts", "sleep_nights"]).annotate({
    description:
      "What to list: clinical/alert readings, workouts, or summarized sleep nights.",
  }),
  metric: Schema.optionalKey(
    Schema.Literals(READING_METRICS).annotate({
      description:
        "Only with kind 'readings': filter to one reading metric (e.g. blood_pressure, weight, blood_glucose, ecg). Leave out for all non-sleep readings.",
    }),
  ),
  activity: Schema.optionalKey(
    Schema.Literals(WORKOUT_ACTIVITIES).annotate({
      description:
        "Only with kind 'workouts': filter to one canonical activity (e.g. running, walking).",
    }),
  ),
  from: Schema.optionalKey(Day),
  to: Schema.optionalKey(Day),
  limit: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(READINGS_LIMIT_MAX),
    ).annotate({
      description: `Maximum rows to return (1..${String(READINGS_LIMIT_MAX)}, default ${String(READINGS_LIMIT_DEFAULT)}).`,
    }),
  ),
  after: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The `next` cursor from the previous answer, to continue reading with the exact same filters.",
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
  description: `Bounded reverse-chronological list of the active person's discrete device events: clinical/alert \`readings\` (blood pressure pairs, weight, body fat, blood glucose, AFib burden, HR/rhythm/hypertension alerts, ECG), \`workouts\`, or summarized \`sleep_nights\` (main sleep and naps). Returns at most ${String(READINGS_LIMIT_MAX)} items (default ${String(READINGS_LIMIT_DEFAULT)}) and ${String(MAX_READINGS_BYTES)} UTF-8 bytes of JSON total per call (including envelope and cursor); when more exist, \`complete\` is false and \`next\` gives an opaque cursor bound to the same filters to pass as \`after\`. Read only. Rufi chooses the person, not you.`,
  input: ReadingsInput,
  callers: "model",
  readOnly: true,
  destructive: false,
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

    let cursor: CursorPayload | undefined;
    if (input.after !== undefined) {
      cursor = verifyCursor(input.after, scope);
      if (cursor === undefined) {
        throw new Refusal(
          "That `after` cursor isn't valid for this query: read again without it.",
        );
      }
    }

    const limit = input.limit ?? READINGS_LIMIT_DEFAULT;
    const reportingZone = await resolveReportingZone(store, personId);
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

    if (input.kind === "readings") {
      const afterSql =
        cursor !== undefined && cursor.y !== undefined && cursor.e !== undefined
          ? sql`AND (start_ms < ${cursor.s}
              OR (start_ms = ${cursor.s} AND system < ${cursor.y})
              OR (start_ms = ${cursor.s} AND system = ${cursor.y} AND external_id < ${cursor.e}))`
          : sql``;
      const metricSql =
        input.metric !== undefined
          ? sql`AND metric = ${input.metric}`
          : sql`AND metric != 'sleep'`;
      const fromSql =
        fromMs !== undefined ? sql`AND start_ms >= ${fromMs}` : sql``;
      const toSql = toMs !== undefined ? sql`AND start_ms < ${toMs}` : sql``;

      const { rows } = await sql<{
        system: string;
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
      }>`SELECT system, external_id, metric, start_ms, end_ms, value, value2, label, producer_name, device, details
        FROM device_readings
        WHERE person_id = ${personId}
        ${metricSql}
        ${fromSql}
        ${toSql}
        ${afterSql}
        ORDER BY start_ms DESC, system DESC, external_id DESC
        LIMIT ${limit + 1}`.execute(store.query);

      return paginateToByteBudget({
        rows,
        limit,
        format: (row) => formatReadingRow(row, reportingZone),
        makeCursor: (row) =>
          signCursor({
            ...scope,
            s: row.start_ms,
            y: row.system,
            e: row.external_id,
          }),
        buildEnvelope,
      });
    }

    if (input.kind === "workouts") {
      const afterSql =
        cursor !== undefined && cursor.y !== undefined && cursor.e !== undefined
          ? sql`AND (start_ms < ${cursor.s}
              OR (start_ms = ${cursor.s} AND system < ${cursor.y})
              OR (start_ms = ${cursor.s} AND system = ${cursor.y} AND external_id < ${cursor.e}))`
          : sql``;
      const actSql =
        input.activity !== undefined
          ? sql`AND activity = ${input.activity}`
          : sql``;
      const fromSql =
        fromMs !== undefined ? sql`AND start_ms >= ${fromMs}` : sql``;
      const toSql = toMs !== undefined ? sql`AND start_ms < ${toMs}` : sql``;

      const { rows } = await sql<{
        system: string;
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
      }>`SELECT system, external_id, activity, start_ms, end_ms, duration_s, distance_m, active_energy_kcal, avg_hr, max_hr, indoor, producer_name, device, details
        FROM device_workouts
        WHERE person_id = ${personId}
        ${actSql}
        ${fromSql}
        ${toSql}
        ${afterSql}
        ORDER BY start_ms DESC, system DESC, external_id DESC
        LIMIT ${limit + 1}`.execute(store.query);

      return paginateToByteBudget({
        rows,
        limit,
        format: (row) => formatWorkoutRow(row, reportingZone),
        makeCursor: (row) =>
          signCursor({
            ...scope,
            s: row.start_ms,
            y: row.system,
            e: row.external_id,
          }),
        buildEnvelope,
      });
    }

    // sleep_nights
    let query = store.query
      .selectFrom("device_readings")
      .select(["start_ms", "end_ms", "label", "producer_id", "producer_name"])
      .where("person_id", "=", personId)
      .where("metric", "=", "sleep");
    if (fromMs !== undefined) {
      query = query.where("end_ms", ">", fromMs - SLEEP_QUERY_PAD_MS);
    }
    if (toMs !== undefined) {
      query = query.where("start_ms", "<", toMs + SLEEP_QUERY_PAD_MS);
    }
    const sleepRows = await query.execute();

    const episodes = summarizeSleepNights(
      sleepRows
        .filter((r): r is typeof r & { label: string } => r.label !== null)
        .map((r) => ({
          start_ms: r.start_ms,
          end_ms: r.end_ms,
          label: r.label,
          producer_id: r.producer_id,
          producer_name: r.producer_name,
        })),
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
        signCursor({
          ...scope,
          w: ep.wake_date,
          s: ep.sleep_start_ms,
        }),
      buildEnvelope,
    });
  },
});
