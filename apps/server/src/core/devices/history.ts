// Read-only person-scoped daily health history for Living Today on Mac/iPhone.
// Reads synced daily summaries (`device_summaries`), nightly sleep episodes
// (`device_readings` with `metric = 'sleep'`), and daily workouts
// (`device_workouts`), strictly scoped to one `person_id`. Never zero-fills
// missing days.
import type { HealthHistory, HealthHistoryDay } from "@rufi/contracts/devices";
import { sql } from "kysely";
import type { Store } from "../store/database.ts";
import { formatInZone, localToUtcMs } from "./sleep.ts";
import {
  addDays,
  parseDayUtcMs,
  DAY_MS,
  deviceContext,
  dailySummaries,
  readNights,
} from "./selectors.ts";

/** Default window when `from` is omitted: 90 inclusive calendar days. */
const HEALTH_HISTORY_DEFAULT_DAYS = 90;
/** Maximum inclusive calendar days per request. */
const HEALTH_HISTORY_MAX_DAYS = 400;

const HISTORY_METRICS = [
  "steps",
  "distance_walking_running",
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

type MutableDay = {
  -readonly [K in keyof HealthHistoryDay]: K extends "workouts"
    ? HealthHistoryDay["workouts"][number][]
    : HealthHistoryDay[K];
} & { topWorkoutDurationS: number };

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
      sleepNapMin: null,
      distanceM: null,
      workouts: [],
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
  const ctx = await deviceContext(store, personId);
  const { reportingZone, lastSyncAt } = ctx;
  const hasSource = ctx.sources.length > 0;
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

  const daysByDate = new Map<string, MutableDay>();
  const summaries = await dailySummaries(store, ctx, HISTORY_METRICS, from, to);
  for (const [metric, rows] of summaries) {
    for (const [date, row] of rows) {
      const day = ensureDay(daysByDate, date);
      if (metric === "steps") day.steps = row.sum;
      if (metric === "active_energy") day.activeEnergyKcal = row.sum;
      if (metric === "resting_heart_rate") day.restingHrBpm = row.avg;
      if (metric === "hrv_sdnn") day.hrvMs = row.avg;
      if (metric === "exercise_minutes") day.exerciseMin = row.sum;
      if (metric === "distance_walking_running") day.distanceM = row.sum;
    }
  }
  for (const [date, { main, napMin }] of await readNights(
    store,
    ctx,
    from,
    to,
  )) {
    const day = ensureDay(daysByDate, date);
    day.sleepAsleepMin = main.asleep_min;
    day.sleepNapMin = napMin;
  }
  const rangeStartMs = localToUtcMs(from, reportingZone);
  const rangeEndMs = localToUtcMs(addDays(to, 1), reportingZone);

  // Workouts (`device_workouts`), counted and top workout by duration per local date.
  // Pad the UTC candidate window by ±1 day so midnight DST transitions (e.g. America/Havana)
  // never clip boundary workouts before exact reporting-zone local-date filtering below.
  const workouts = await store.query
    .selectFrom("device_workouts")
    .select([
      "external_id",
      "activity",
      "start_ms",
      "end_ms",
      "duration_s",
      "distance_m",
      "active_energy_kcal",
      sql<string | null>`json_extract(details,'$.raw_activity')`.as(
        "raw_activity",
      ),
    ])
    .where("person_id", "=", personId)
    .where("start_ms", ">=", rangeStartMs - DAY_MS)
    .where("start_ms", "<", rangeEndMs + DAY_MS)
    .orderBy("start_ms", "asc")
    .execute();

  for (const w of workouts) {
    const date = formatInZone(w.start_ms, reportingZone).date;
    if (date < from || date > to) continue;
    const day = ensureDay(daysByDate, date);
    day.workouts.push({
      id: w.external_id,
      activity: w.activity,
      startMs: w.start_ms,
      endMs: w.end_ms,
      durationS: w.duration_s,
      distanceM: w.distance_m,
      energyKcal: w.active_energy_kcal,
      rawActivity: w.raw_activity,
    });
    day.workoutCount += 1;
    if (w.duration_s > day.topWorkoutDurationS) {
      day.topWorkoutDurationS = w.duration_s;
      day.topWorkout = w.activity;
    }
  }

  const days: HealthHistoryDay[] = [...daysByDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ topWorkoutDurationS: _duration, ...day }) => day);

  return {
    from,
    to,
    reportingZone,
    hasSource,
    lastSyncAt,
    days,
  };
}
