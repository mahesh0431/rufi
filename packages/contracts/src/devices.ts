// Device data (docs/adr/0039): contracts for Settings › Data › Device data
// and for `POST /api/device/sync` on the remote door. All names are
// vendor-neutral; source adapters (such as Apple Health on iOS) map into
// these canonical keys and units before sending.
import { Schema } from "effect";

/** How long device data is kept, for everyone in the data folder. */
export const KeepValues = Schema.Literals(["30d", "12m", "forever"]);
export type KeepValues = typeof KeepValues.Type;

export const SUMMARY_METRICS = [
  "heart_rate",
  "steps",
  "active_energy",
  "resting_heart_rate",
  "walking_heart_rate_average",
  "hrv_sdnn",
  "spo2",
  "respiratory_rate",
  "vo2_max",
  "wrist_temperature",
  "distance_walking_running",
  "exercise_minutes",
  "flights_climbed",
] as const;

export const READING_METRICS = [
  "sleep",
  "blood_pressure",
  "weight",
  "body_fat",
  "blood_glucose",
  "afib_burden",
  "high_heart_rate_alert",
  "low_heart_rate_alert",
  "irregular_rhythm_alert",
  "hypertension_alert",
  "ecg",
] as const;

export const SLEEP_STAGES = [
  "in_bed",
  "awake",
  "asleep_unspecified",
  "core",
  "deep",
  "rem",
  "unknown",
] as const;

export const WORKOUT_ACTIVITIES = [
  "running",
  "walking",
  "cycling",
  "swimming",
  "strength_training",
  "yoga",
  "hiit",
  "hiking",
  "rowing",
  "elliptical",
  "pilates",
  "core_training",
  "mixed_cardio",
  "functional_strength",
  "cooldown",
  "dance",
  "badminton",
  "tennis",
  "cricket",
  "basketball",
  "soccer",
  "stair_climbing",
  "other",
] as const;

export const SummaryMetricKey = Schema.Literals(SUMMARY_METRICS);
export type SummaryMetricKey = typeof SummaryMetricKey.Type;

export const ReadingMetricKey = Schema.Literals(READING_METRICS);
export type ReadingMetricKey = typeof ReadingMetricKey.Type;

export const SleepStage = Schema.Literals(SLEEP_STAGES);
export type SleepStage = typeof SleepStage.Type;

export const WorkoutActivityKey = Schema.Literals(WORKOUT_ACTIVITIES);
export type WorkoutActivityKey = typeof WorkoutActivityKey.Type;

export const SummaryGrain = Schema.Literals(["15m", "day"]);
export type SummaryGrain = typeof SummaryGrain.Type;

const ShortId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(200),
);
const OptionalDate = Schema.NullOr(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40)),
);
const LocalDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
const UtcOffset = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(-1080),
  Schema.isLessThanOrEqualTo(1080),
);
const EpochMs = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(8_640_000_000_000_000),
);
const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const DetailValue = Schema.NullOr(
  Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]),
);
const Details = Schema.NullOr(Schema.Record(Schema.String, DetailValue));

export const SummaryRow = Schema.Struct({
  startMs: EpochMs,
  endMs: EpochMs,
  localDate: Schema.optionalKey(LocalDate),
  utcOffset: Schema.optionalKey(UtcOffset),
  sum: Schema.optionalKey(Schema.Finite),
  avg: Schema.optionalKey(Schema.Finite),
  min: Schema.optionalKey(Schema.Finite),
  max: Schema.optionalKey(Schema.Finite),
  sampleCount: Schema.optionalKey(NonNegativeInt),
});
export type SummaryRow = typeof SummaryRow.Type;

export const SummarySlice = Schema.Struct({
  metric: SummaryMetricKey,
  grain: SummaryGrain,
  rangeStartMs: EpochMs,
  rangeEndMs: EpochMs,
  rows: Schema.Array(SummaryRow),
  allowedFrom: Schema.optionalKey(OptionalDate),
  historyFrom: Schema.optionalKey(OptionalDate),
  backfillDone: Schema.optionalKey(Schema.Boolean),
  reset: Schema.optionalKey(Schema.Boolean),
});
export type SummarySlice = typeof SummarySlice.Type;

export const ReadingRow = Schema.Struct({
  externalId: ShortId,
  startMs: EpochMs,
  endMs: EpochMs,
  utcOffset: Schema.optionalKey(Schema.NullOr(UtcOffset)),
  timeZone: Schema.optionalKey(Schema.NullOr(ShortId)),
  value: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  value2: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  label: Schema.optionalKey(Schema.NullOr(ShortId)),
  producerId: ShortId,
  producerName: ShortId,
  device: Schema.optionalKey(Schema.NullOr(ShortId)),
  details: Schema.optionalKey(Details),
});
export type ReadingRow = typeof ReadingRow.Type;

export const ReadingSlice = Schema.Struct({
  metric: ReadingMetricKey,
  upsert: Schema.Array(ReadingRow),
  delete: Schema.Array(ShortId),
  allowedFrom: Schema.optionalKey(OptionalDate),
  historyFrom: Schema.optionalKey(OptionalDate),
  backfillDone: Schema.optionalKey(Schema.Boolean),
  reset: Schema.optionalKey(Schema.Boolean),
});
export type ReadingSlice = typeof ReadingSlice.Type;

export const WorkoutRow = Schema.Struct({
  externalId: ShortId,
  activity: WorkoutActivityKey,
  startMs: EpochMs,
  endMs: EpochMs,
  durationS: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  utcOffset: Schema.optionalKey(Schema.NullOr(UtcOffset)),
  timeZone: Schema.optionalKey(Schema.NullOr(ShortId)),
  distanceM: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  activeEnergyKcal: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  avgHr: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  maxHr: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  indoor: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  producerId: ShortId,
  producerName: ShortId,
  device: Schema.optionalKey(Schema.NullOr(ShortId)),
  details: Schema.optionalKey(Details),
});
export type WorkoutRow = typeof WorkoutRow.Type;

export const WorkoutSlice = Schema.Struct({
  upsert: Schema.Array(WorkoutRow),
  delete: Schema.Array(ShortId),
  allowedFrom: Schema.optionalKey(OptionalDate),
  historyFrom: Schema.optionalKey(OptionalDate),
  backfillDone: Schema.optionalKey(Schema.Boolean),
  reset: Schema.optionalKey(Schema.Boolean),
});
export type WorkoutSlice = typeof WorkoutSlice.Type;

/**
 * `POST /api/device/sync` request body (gzipped JSON over Bearer auth).
 * Never carries a person or source ID: those come strictly from the paired app.
 */
export const DeviceSyncRequest = Schema.Struct({
  syncId: ShortId,
  reportingZone: Schema.optionalKey(ShortId),
  policyVersion: PositiveInt,
  generation: Schema.optionalKey(PositiveInt),
  summaries: Schema.optionalKey(Schema.Array(SummarySlice)),
  readings: Schema.optionalKey(Schema.Array(ReadingSlice)),
  workouts: Schema.optionalKey(WorkoutSlice),
});
export type DeviceSyncRequest = typeof DeviceSyncRequest.Type;

/** `POST /api/device/sync` success response. */
export const DeviceSyncAnswer = Schema.Struct({
  ok: Schema.Literal(true),
  syncedAt: Schema.String,
  counts: Schema.Struct({
    summaries: Schema.Number,
    readings: Schema.Number,
    workouts: Schema.Number,
    deleted: Schema.Number,
  }),
  /** Metrics where an empty read over existing Mac rows was preserved. */
  guarded: Schema.Array(Schema.String),
});
export type DeviceSyncAnswer = typeof DeviceSyncAnswer.Type;

export const DeviceSource = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  system: Schema.Literal("apple_health"),
  person: Schema.Struct({ id: Schema.String, name: Schema.String }),
  summaries: Schema.Number,
  readings: Schema.Number,
  workouts: Schema.Number,
  lastSyncAt: Schema.NullOr(Schema.String),
  reportingZone: Schema.NullOr(Schema.String),
  /** Metrics whose last empty read was guarded so existing history stayed. */
  guardedMetrics: Schema.Array(Schema.String),
  /** Newest history cutoff reported by the source when it limits older history, else null. */
  allowedFrom: Schema.NullOr(Schema.String),
});
export type DeviceSource = typeof DeviceSource.Type;

export const DeviceData = Schema.Struct({
  sources: Schema.Array(DeviceSource),
  /** A clean-up runs or is about to: values older than kept are going. */
  cleaning: Schema.Boolean,
});
export type DeviceData = typeof DeviceData.Type;

/** What keeping values for a shorter time would delete now. */
export const KeepPreview = Schema.Struct({
  values: Schema.Number,
  /** Values measured before this instant go; null for forever. */
  before: Schema.NullOr(Schema.String),
});
export type KeepPreview = typeof KeepPreview.Type;

/** One local calendar day of synced device health history (read-only). */
export const HealthHistoryDay = Schema.Struct({
  /** Local calendar date 'YYYY-MM-DD' in the person's reporting zone. */
  date: LocalDate,
  /** Total steps for the day (cumulative sum), null if not recorded. */
  steps: Schema.NullOr(Schema.Finite),
  /** Active energy burned in kcal (cumulative sum), null if not recorded. */
  activeEnergyKcal: Schema.NullOr(Schema.Finite),
  /** Resting heart rate in bpm (daily average), null if not recorded. */
  restingHrBpm: Schema.NullOr(Schema.Finite),
  /** Heart rate variability (SDNN) in ms (daily average), null if not recorded. */
  hrvMs: Schema.NullOr(Schema.Finite),
  /** Exercise minutes (cumulative sum), null if not recorded. */
  exerciseMin: Schema.NullOr(Schema.Finite),
  /** Main episode by wake date, excluding naps. */
  sleepAsleepMin: Schema.NullOr(Schema.Finite),
  sleepNapMin: Schema.NullOr(Schema.Finite),
  distanceM: Schema.NullOr(Schema.Finite),
  workouts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      activity: Schema.String,
      startMs: EpochMs,
      endMs: EpochMs,
      durationS: Schema.Finite,
      distanceM: Schema.NullOr(Schema.Finite),
      energyKcal: Schema.NullOr(Schema.Finite),
      rawActivity: Schema.NullOr(Schema.String),
    }),
  ),
  /** Number of workouts starting on this local date. */
  workoutCount: NonNegativeInt,
  /** Longest workout activity key for this date (e.g. 'running'), null if none. */
  topWorkout: Schema.NullOr(Schema.String),
});
export type HealthHistoryDay = typeof HealthHistoryDay.Type;

/** Read-only person-scoped daily health history (`GET /api/people/:personId/health-history`). */
export const HealthHistory = Schema.Struct({
  from: LocalDate,
  to: LocalDate,
  reportingZone: Schema.String,
  hasSource: Schema.Boolean,
  lastSyncAt: Schema.NullOr(Schema.String),
  days: Schema.Array(HealthHistoryDay),
});
export type HealthHistory = typeof HealthHistory.Type;

interface DeviceConnection {
  name: string;
  system: string;
}

export interface DeviceCoverage extends DeviceConnection {
  sourceId: string;
  syncedAt: string | null;
  allowedFrom: string | null;
  historyFrom: string | null;
  backfillDone: boolean | null;
  status: "ok" | "empty_guarded" | null;
}

interface DeviceEvent {
  id: string;
  startedAt: string;
  endedAt: string;
  tzOffsetMin: number;
  sourceId: string;
  producer: string;
  producerId: string;
  device: string | null;
  details: Record<string, unknown> | null;
}
export interface DeviceWorkout extends DeviceEvent {
  activity: string;
  activeMin: number;
  distanceM: number | null;
  energyKcal: number | null;
  hrAvgBpm: number | null;
  hrMaxBpm: number | null;
  indoor: boolean | null;
}
export interface DeviceReading extends DeviceEvent {
  value: number | null;
  value2: number | null;
  label: string | null;
}

export interface DeviceBucket {
  date: string;
  sourceId: string;
  startedAt: string;
  endedAt: string;
  tzOffsetMin: number;
  sum: number | null;
  mean: number | null;
  min: number | null;
  max: number | null;
  sampleCount: number | null;
}

export interface DeviceMonthBucket {
  /** Local calendar month 'YYYY-MM'. */
  month: string;
  /** Recorded days (summary/sleep) or events (reading/workout) in this month. */
  count: number;
  /** Number of readings with a numeric primary `value` in this month (defaults to `count` when omitted). */
  valueCount?: number;
  /** Number of readings with a numeric secondary `value2` in this month (defaults to `count` when omitted). */
  value2Count?: number;
  /** Total across the month when cumulative (steps, energy, sleep min, workout min), else null. */
  sum: number | null;
  /** Average across recorded days/events in this month, else null. */
  mean: number | null;
  /** Secondary average (e.g. diastolic blood pressure), else null. */
  mean2: number | null;
  /** Minimum recorded value in this month, else null. */
  min: number | null;
  /** Maximum recorded value in this month, else null. */
  max: number | null;
}

export interface DeviceNight {
  date: string;
  mainMin: number;
  napMin: number;
  totalMin: number;
  episodes: {
    kind: "main" | "nap";
    startedAt: string;
    endedAt: string;
    producer: string;
    producerId: string;
    sourceId: string | null;
    asleepMin: number;
    deepMin: number | null;
    coreMin: number | null;
    remMin: number | null;
    awakeMin: number;
    unspecifiedMin: number;
    stages: { startMs: number; endMs: number; stage: SleepStage }[];
  }[];
}

export interface DevicePreview {
  date: string;
  observedAt?: string;
  value: number | null;
  value2?: number | null;
  label?: string | null;
  napMin?: number;
  sourceId: string | null;
  producer: string | null;
  producerId?: string;
}

export type DeviceMetricKey = SummaryMetricKey | ReadingMetricKey;

export interface SignalGroupSpec {
  readonly id:
    | "sleep"
    | "activity"
    | "heart"
    | "vitals_breathing"
    | "body"
    | "metabolic";
  readonly title: string;
  readonly metrics: readonly DeviceMetricKey[];
}

/** The 24 canonical device signals organized into 6 calm groups (Workouts sit beside them). */
export const SIGNAL_GROUPS: readonly SignalGroupSpec[] = [
  {
    id: "sleep",
    title: "Sleep",
    metrics: ["sleep", "wrist_temperature"],
  },
  {
    id: "activity",
    title: "Activity",
    metrics: [
      "steps",
      "active_energy",
      "exercise_minutes",
      "distance_walking_running",
      "flights_climbed",
      "vo2_max",
    ],
  },
  {
    id: "heart",
    title: "Heart",
    metrics: [
      "resting_heart_rate",
      "heart_rate",
      "walking_heart_rate_average",
      "hrv_sdnn",
      "ecg",
      "afib_burden",
      "high_heart_rate_alert",
      "low_heart_rate_alert",
      "irregular_rhythm_alert",
    ],
  },
  {
    id: "vitals_breathing",
    title: "Vitals & Breathing",
    metrics: [
      "blood_pressure",
      "spo2",
      "respiratory_rate",
      "hypertension_alert",
    ],
  },
  {
    id: "body",
    title: "Body",
    metrics: ["weight", "body_fat"],
  },
  {
    id: "metabolic",
    title: "Metabolic",
    metrics: ["blood_glucose"],
  },
] as const;

export interface DeviceOverviewProducer {
  id: string;
  name: string;
  metrics: string[];
  latestAt: string | null;
}

export interface DeviceOverviewSource extends DeviceConnection {
  id: string;
  reportingZone: string | null;
  lastSyncAt: string;
  latestReadingAt: string | null;
  metrics: string[];
  producers: DeviceOverviewProducer[];
}

export interface DeviceOverview {
  reportingZone: string;
  today: string;
  lastSyncAt: string | null;
  sources: DeviceOverviewSource[];
  metrics: {
    key: DeviceMetricKey;
    kind: "summary" | "sleep" | "reading";
    unit: string | null;
    supports15m: boolean;
    latest: DevicePreview | null;
    days?: { date: string; value: number | null }[];
  }[];
  recentWorkouts: DeviceWorkout[];
}

const DeviceOverviewPreview = Schema.Struct({
  date: Schema.String,
  observedAt: Schema.optionalKey(Schema.String),
  value: Schema.NullOr(Schema.Finite),
  value2: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  napMin: Schema.optionalKey(Schema.Finite),
  sourceId: Schema.NullOr(Schema.String),
  producer: Schema.NullOr(Schema.String),
  producerId: Schema.optionalKey(Schema.String),
});

const DeviceOverviewWorkout = Schema.Struct({
  id: Schema.String,
  startedAt: Schema.String,
  endedAt: Schema.String,
  tzOffsetMin: Schema.Number,
  sourceId: Schema.String,
  producer: Schema.String,
  producerId: Schema.String,
  device: Schema.NullOr(Schema.String),
  details: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  activity: Schema.String,
  activeMin: Schema.Finite,
  distanceM: Schema.NullOr(Schema.Finite),
  energyKcal: Schema.NullOr(Schema.Finite),
  hrAvgBpm: Schema.NullOr(Schema.Finite),
  hrMaxBpm: Schema.NullOr(Schema.Finite),
  indoor: Schema.NullOr(Schema.Boolean),
});

const DeviceCoverageSchema = Schema.Struct({
  sourceId: Schema.String,
  name: Schema.String,
  system: Schema.String,
  syncedAt: Schema.NullOr(Schema.String),
  allowedFrom: Schema.NullOr(Schema.String),
  historyFrom: Schema.NullOr(Schema.String),
  backfillDone: Schema.NullOr(Schema.Boolean),
  status: Schema.NullOr(Schema.Literals(["ok", "empty_guarded"])),
});

const DeviceBucketSchema = Schema.Struct({
  date: Schema.String,
  sourceId: Schema.String,
  startedAt: Schema.String,
  endedAt: Schema.String,
  tzOffsetMin: Schema.Number,
  sum: Schema.NullOr(Schema.Finite),
  mean: Schema.NullOr(Schema.Finite),
  min: Schema.NullOr(Schema.Finite),
  max: Schema.NullOr(Schema.Finite),
  sampleCount: Schema.NullOr(Schema.Number),
});

const DeviceMonthBucketSchema = Schema.Struct({
  month: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/)),
  count: NonNegativeInt,
  valueCount: Schema.optionalKey(NonNegativeInt),
  value2Count: Schema.optionalKey(NonNegativeInt),
  sum: Schema.NullOr(Schema.Finite),
  mean: Schema.NullOr(Schema.Finite),
  mean2: Schema.NullOr(Schema.Finite),
  min: Schema.NullOr(Schema.Finite),
  max: Schema.NullOr(Schema.Finite),
});

const DeviceNightSchema = Schema.Struct({
  date: Schema.String,
  mainMin: Schema.Finite,
  napMin: Schema.Finite,
  totalMin: Schema.Finite,
  episodes: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["main", "nap"]),
      startedAt: Schema.String,
      endedAt: Schema.String,
      producer: Schema.String,
      producerId: Schema.String,
      sourceId: Schema.NullOr(Schema.String),
      asleepMin: Schema.Finite,
      deepMin: Schema.NullOr(Schema.Finite),
      coreMin: Schema.NullOr(Schema.Finite),
      remMin: Schema.NullOr(Schema.Finite),
      awakeMin: Schema.Finite,
      unspecifiedMin: Schema.Finite,
      stages: Schema.Array(
        Schema.Struct({
          startMs: Schema.Number,
          endMs: Schema.Number,
          stage: SleepStage,
        }),
      ),
    }),
  ),
});

const DeviceReadingSchema = Schema.Struct({
  id: Schema.String,
  startedAt: Schema.String,
  endedAt: Schema.String,
  tzOffsetMin: Schema.Number,
  sourceId: Schema.String,
  producer: Schema.String,
  producerId: Schema.String,
  device: Schema.NullOr(Schema.String),
  details: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  value: Schema.NullOr(Schema.Finite),
  value2: Schema.NullOr(Schema.Finite),
  label: Schema.NullOr(Schema.String),
});

const NonSleepReadingMetricKey = Schema.Literals([
  "blood_pressure",
  "weight",
  "body_fat",
  "blood_glucose",
  "afib_burden",
  "high_heart_rate_alert",
  "low_heart_rate_alert",
  "irregular_rhythm_alert",
  "hypertension_alert",
  "ecg",
]);

/** Runtime decoder for `GET /api/people/:personId/device-data`. */
export const DeviceOverviewSchema = Schema.Struct({
  reportingZone: Schema.String,
  today: LocalDate,
  lastSyncAt: Schema.NullOr(Schema.String),
  sources: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      system: Schema.String,
      reportingZone: Schema.NullOr(Schema.String),
      lastSyncAt: Schema.String,
      latestReadingAt: Schema.NullOr(Schema.String),
      metrics: Schema.Array(Schema.String),
      producers: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          metrics: Schema.Array(Schema.String),
          latestAt: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  ),
  metrics: Schema.Array(
    Schema.Struct({
      key: Schema.Union([SummaryMetricKey, ReadingMetricKey]),
      kind: Schema.Literals(["summary", "sleep", "reading"]),
      unit: Schema.NullOr(Schema.String),
      supports15m: Schema.Boolean,
      latest: Schema.NullOr(DeviceOverviewPreview),
      days: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            date: LocalDate,
            value: Schema.NullOr(Schema.Finite),
          }),
        ),
      ),
    }),
  ),
  recentWorkouts: Schema.Array(DeviceOverviewWorkout),
});

const DeviceDetailBase = {
  reportingZone: Schema.String,
  coverage: Schema.Array(DeviceCoverageSchema),
  from: Schema.NullOr(Schema.String),
  to: Schema.NullOr(Schema.String),
  unit: Schema.NullOr(Schema.String),
  next: Schema.NullOr(Schema.String),
  monthly: Schema.optionalKey(Schema.Array(DeviceMonthBucketSchema)),
};

/** Runtime decoder for `GET /api/people/:personId/device-data/:metric`. */
export const DeviceDetailSchema = Schema.Union([
  Schema.Struct({
    ...DeviceDetailBase,
    metric: SummaryMetricKey,
    kind: Schema.Literal("summary"),
    grain: SummaryGrain,
    items: Schema.Array(DeviceBucketSchema),
  }),
  Schema.Struct({
    ...DeviceDetailBase,
    metric: Schema.Literal("sleep"),
    kind: Schema.Literal("sleep"),
    items: Schema.Array(DeviceNightSchema),
    rawIntervals: Schema.Number,
  }),
  Schema.Struct({
    ...DeviceDetailBase,
    metric: NonSleepReadingMetricKey,
    kind: Schema.Literal("reading"),
    items: Schema.Array(DeviceReadingSchema),
  }),
  Schema.Struct({
    ...DeviceDetailBase,
    metric: Schema.Literal("workout"),
    kind: Schema.Literal("workout"),
    items: Schema.Array(DeviceOverviewWorkout),
  }),
]);

export type DeviceDetail = {
  reportingZone: string;
  coverage: DeviceCoverage[];
  from: string | null;
  to: string | null;
  unit: string | null;
  next: string | null;
  monthly?: DeviceMonthBucket[];
} & (
  | {
      metric: SummaryMetricKey;
      kind: "summary";
      grain: SummaryGrain;
      items: DeviceBucket[];
    }
  | {
      metric: "sleep";
      kind: "sleep";
      items: DeviceNight[];
      rawIntervals: number;
    }
  | {
      metric: Exclude<ReadingMetricKey, "sleep">;
      kind: "reading";
      items: DeviceReading[];
    }
  | { metric: "workout"; kind: "workout"; items: DeviceWorkout[] }
);
