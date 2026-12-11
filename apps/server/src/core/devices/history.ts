// Read-only person-scoped daily health history for Living Today on Mac/iPhone.
// Reads synced daily summaries (`device_summaries`), nightly sleep episodes
// (`device_readings` with `metric = 'sleep'`), and daily workouts
// (`device_workouts`), strictly scoped to one `person_id`. Never zero-fills
// missing days.
import type { HealthHistory, HealthHistoryDay } from "@rufi/contracts/devices";
import type { Store } from "../store/database.ts";
import {
  formatInZone,
  localToUtcMs,
  SLEEP_QUERY_PAD_MS,
  summarizeSleepNights,
} from "./sleep.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Default window when `from` is omitted: 90 inclusive calendar days. */
const HEALTH_HISTORY_DEFAULT_DAYS = 90;
/** Maximum inclusive calendar days per request. */
const HEALTH_HISTORY_MAX_DAYS = 400;

const HISTORY_METRICS = [
  "steps",
  "active_energy",
  "resting_heart_rate",
  "hrv_sdnn",
  "exercise_minutes",
] as const;

export class BadHealthHistoryRange extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadHealthHistoryRange";
  }
}

/** Parses a real 'YYYY-MM-DD' into UTC midnight ms, or undefined if invalid. */
function parseDayUtcMs(text: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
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

const round1 = (value: number) => Math.round(value * 10) / 10;

interface MutableDay {
  date: string;
  steps: number | null;
  activeEnergyKcal: number | null;
  restingHrBpm: number | null;
  hrvMs: number | null;
  exerciseMin: number | null;
  sleepAsleepMin: number | null;
  workoutCount: number;
  topWorkout: string | null;
  topWorkoutDurationS: number;
}

function ensureDay(map: Map<string, MutableDay>, date: string): MutableDay {
  let day = map.get(date);
  if (day === undefined) {
    day = {
      date,
      steps: null,
      activeEnergyKcal: null,
      restingHrBpm: null,
      hrvMs: null,
      exerciseMin: null,
      sleepAsleepMin: null,
      workoutCount: 0,
      topWorkout: null,
      topWorkoutDurationS: -1,
    };
    map.set(date, day);
  }
  return day;
}

/**
 * Reads one person's synced daily health history over `[from, to]`.
 * Defaults to the last 90 days up to today in the person's reporting zone,
 * capped to at most 400 inclusive calendar days.
 */
export async function readHealthHistory(
  store: Store,
  personId: string,
  options: {
    from?: string;
    to?: string;
    now: Date;
  },
): Promise<HealthHistory> {
  const sources = await store.query
    .selectFrom("device_sources")
    .select(["id", "last_sync_at", "reporting_zone"])
    .where("person_id", "=", personId)
    .orderBy("last_sync_at", "desc")
    .orderBy("created_at", "desc")
    .execute();

  const reportingZone =
    sources.find((s) => s.reporting_zone !== null)?.reporting_zone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  const hasSource = sources.length > 0;
  const lastSyncAt =
    sources.find((s) => s.last_sync_at !== null)?.last_sync_at ?? null;

  const todayLocal = formatInZone(options.now.getTime(), reportingZone).date;
  const to = options.to ?? todayLocal;
  const toMs = parseDayUtcMs(to);
  if (toMs === undefined) {
    throw new BadHealthHistoryRange(
      `Give from and to as calendar days (YYYY-MM-DD), at most ${String(HEALTH_HISTORY_MAX_DAYS)} days apart.`,
    );
  }
  const from = options.from ?? addDays(to, -(HEALTH_HISTORY_DEFAULT_DAYS - 1));
  const fromMs = parseDayUtcMs(from);
  if (
    fromMs === undefined ||
    toMs < fromMs ||
    Math.floor((toMs - fromMs) / DAY_MS) + 1 > HEALTH_HISTORY_MAX_DAYS
  ) {
    throw new BadHealthHistoryRange(
      `Give from and to as calendar days (YYYY-MM-DD), at most ${String(HEALTH_HISTORY_MAX_DAYS)} days apart.`,
    );
  }

  if (!hasSource) {
    return {
      from,
      to,
      reportingZone,
      hasSource: false,
      lastSyncAt: null,
      days: [],
    };
  }

  const sourceOrder = new Map<string, number>(
    sources.map((source, index) => [source.id, index]),
  );
  const rankOf = (sourceId: string) =>
    sourceOrder.get(sourceId) ?? Number.MAX_SAFE_INTEGER;

  const daysByDate = new Map<string, MutableDay>();

  // 1. Daily summaries (`device_summaries`), preferring most recently synced source per (metric, day).
  const summaryRows = await store.query
    .selectFrom("device_summaries")
    .select(["source_id", "metric", "local_date", "sum", "avg"])
    .where("person_id", "=", personId)
    .where("grain", "=", "day")
    .where("metric", "in", [...HISTORY_METRICS])
    .where("local_date", ">=", from)
    .where("local_date", "<=", to)
    .execute();

  const bestRankByMetricDay = new Map<string, number>();
  for (const row of summaryRows) {
    if (row.local_date === null) continue;
    const key = `${row.metric}:${row.local_date}`;
    const rank = rankOf(row.source_id);
    const prev = bestRankByMetricDay.get(key);
    if (prev !== undefined && prev <= rank) continue;

    let value: number | null = null;
    if (
      row.metric === "steps" ||
      row.metric === "active_energy" ||
      row.metric === "exercise_minutes"
    ) {
      value = row.sum !== null ? round1(row.sum) : null;
    } else if (
      row.metric === "resting_heart_rate" ||
      row.metric === "hrv_sdnn"
    ) {
      value = row.avg !== null ? round1(row.avg) : null;
    }
    if (value === null) continue;

    bestRankByMetricDay.set(key, rank);
    const day = ensureDay(daysByDate, row.local_date);
    if (row.metric === "steps") day.steps = Math.round(value);
    else if (row.metric === "active_energy")
      day.activeEnergyKcal = Math.round(value);
    else if (row.metric === "resting_heart_rate") day.restingHrBpm = value;
    else if (row.metric === "hrv_sdnn") day.hrvMs = value;
    else if (row.metric === "exercise_minutes")
      day.exerciseMin = Math.round(value);
  }

  // 2. Sleep episodes (`device_readings` with `metric = 'sleep'`), grouped by wake_date.
  const rangeStartMs = localToUtcMs(from, reportingZone);
  const rangeEndMs = localToUtcMs(addDays(to, 1), reportingZone);
  const sleepRows = await store.query
    .selectFrom("device_readings")
    .select(["start_ms", "end_ms", "label", "producer_id", "producer_name"])
    .where("person_id", "=", personId)
    .where("metric", "=", "sleep")
    .where("end_ms", ">=", rangeStartMs - SLEEP_QUERY_PAD_MS)
    .where("start_ms", "<=", rangeEndMs + SLEEP_QUERY_PAD_MS)
    .orderBy("start_ms", "asc")
    .execute();

  if (sleepRows.length > 0) {
    const validSleep = sleepRows.filter(
      (r): r is typeof r & { label: string } => r.label !== null,
    );
    const nights = summarizeSleepNights(validSleep, {
      reportingZone,
      fromDate: from,
      toDate: to,
    });
    for (const ep of nights) {
      const day = ensureDay(daysByDate, ep.wake_date);
      day.sleepAsleepMin = round1((day.sleepAsleepMin ?? 0) + ep.asleep_min);
    }
  }

  // 3. Workouts (`device_workouts`), counted and top workout by duration per local date.
  // Pad the UTC candidate window by ±1 day so midnight DST transitions (e.g. America/Havana)
  // never clip boundary workouts before exact reporting-zone local-date filtering below.
  const workouts = await store.query
    .selectFrom("device_workouts")
    .select(["activity", "start_ms", "duration_s"])
    .where("person_id", "=", personId)
    .where("start_ms", ">=", rangeStartMs - DAY_MS)
    .where("start_ms", "<", rangeEndMs + DAY_MS)
    .orderBy("start_ms", "asc")
    .execute();

  for (const w of workouts) {
    const date = formatInZone(w.start_ms, reportingZone).date;
    if (date < from || date > to) continue;
    const day = ensureDay(daysByDate, date);
    day.workoutCount += 1;
    if (w.duration_s > day.topWorkoutDurationS) {
      day.topWorkoutDurationS = w.duration_s;
      day.topWorkout = w.activity;
    }
  }

  const days: HealthHistoryDay[] = [...daysByDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(
      ({
        date,
        steps,
        activeEnergyKcal,
        restingHrBpm,
        hrvMs,
        exerciseMin,
        sleepAsleepMin,
        workoutCount,
        topWorkout,
      }) => ({
        date,
        steps,
        activeEnergyKcal,
        restingHrBpm,
        hrvMs,
        exerciseMin,
        sleepAsleepMin,
        workoutCount,
        topWorkout,
      }),
    );

  return {
    from,
    to,
    reportingZone,
    hasSource,
    lastSyncAt,
    days,
  };
}
