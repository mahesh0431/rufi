// Rufi's vendor-neutral device metric list (docs/adr/0039): master data in
// code. Every stored row names only its key. A shipped key is never removed or
// renamed, and its meaning and canonical unit never change: a new meaning or
// unit is a new key, or a migration of the stored rows. Labels may change.
import {
  READING_METRICS,
  SUMMARY_METRICS,
  type ReadingMetricKey,
  type SummaryGrain,
  type SummaryMetricKey,
} from "@rufi/contracts/devices";

interface SummaryMetricSpec {
  readonly key: SummaryMetricKey;
  readonly label: string;
  readonly storage: "summary";
  readonly grains: readonly SummaryGrain[];
  readonly aggregation: "sum" | "discrete";
  /** Canonical storage unit (UCUM code). */
  readonly unit: string;
  /** Standard LOINC code when one exists. */
  readonly loinc: string | null;
}

interface ReadingMetricSpec {
  readonly key: ReadingMetricKey;
  readonly label: string;
  readonly storage: "reading";
  /** Whether the reading stores a paired second number (blood pressure). */
  readonly paired?: true;
  /** Whether the reading carries a numeric value, a canonical label, or both. */
  readonly shape: "scalar" | "pair" | "interval" | "event";
  /** Canonical storage unit (UCUM code), or null for pure categories. */
  readonly unit: string | null;
  /** Standard LOINC code when one exists. */
  readonly loinc: string | null;
}

interface WorkoutMetricSpec {
  readonly key: "workout";
  readonly label: string;
  readonly storage: "workout";
  readonly unit: null;
  readonly loinc: null;
}

export type DeviceType =
  | SummaryMetricSpec
  | ReadingMetricSpec
  | WorkoutMetricSpec;

const SUMMARY_SPECS: readonly SummaryMetricSpec[] = [
  {
    key: "heart_rate",
    label: "Heart rate",
    storage: "summary",
    grains: ["15m", "day"],
    aggregation: "discrete",
    unit: "/min",
    loinc: "8867-4",
  },
  {
    key: "steps",
    label: "Steps",
    storage: "summary",
    grains: ["15m", "day"],
    aggregation: "sum",
    unit: "{steps}",
    loinc: "55423-8",
  },
  {
    key: "active_energy",
    label: "Active energy",
    storage: "summary",
    grains: ["15m", "day"],
    aggregation: "sum",
    unit: "kcal",
    loinc: "41981-2",
  },
  {
    key: "resting_heart_rate",
    label: "Resting heart rate",
    storage: "summary",
    grains: ["day"],
    aggregation: "discrete",
    unit: "/min",
    loinc: "40443-4",
  },
  {
    key: "walking_heart_rate_average",
    label: "Walking heart rate average",
    storage: "summary",
    grains: ["day"],
    aggregation: "discrete",
    unit: "/min",
    loinc: null,
  },
  {
    key: "hrv_sdnn",
    label: "Heart rate variability",
    storage: "summary",
    grains: ["day"],
    aggregation: "discrete",
    unit: "ms",
    loinc: "80404-7",
  },
  {
    key: "spo2",
    label: "Blood oxygen",
    storage: "summary",
    grains: ["day"],
    aggregation: "discrete",
    unit: "%",
    loinc: "59408-5",
  },
  {
    key: "respiratory_rate",
    label: "Respiratory rate",
    storage: "summary",
    grains: ["day"],
    aggregation: "discrete",
    unit: "/min",
    loinc: "9279-1",
  },
  {
    key: "vo2_max",
    label: "Cardio fitness (VO2 max)",
    storage: "summary",
    grains: ["day"],
    aggregation: "discrete",
    unit: "mL/kg/min",
    loinc: "60842-2",
  },
  {
    key: "wrist_temperature",
    label: "Sleeping wrist temperature (delta)",
    storage: "summary",
    grains: ["day"],
    aggregation: "discrete",
    unit: "Cel",
    loinc: null,
  },
  {
    key: "distance_walking_running",
    label: "Walking and running distance",
    storage: "summary",
    grains: ["day"],
    aggregation: "sum",
    unit: "m",
    loinc: "55430-3",
  },
  {
    key: "exercise_minutes",
    label: "Exercise minutes",
    storage: "summary",
    grains: ["day"],
    aggregation: "sum",
    unit: "min",
    loinc: "55411-3",
  },
  {
    key: "flights_climbed",
    label: "Flights climbed",
    storage: "summary",
    grains: ["day"],
    aggregation: "sum",
    unit: "{flights}",
    loinc: null,
  },
];

const READING_SPECS: readonly ReadingMetricSpec[] = [
  {
    key: "sleep",
    label: "Sleep",
    storage: "reading",
    shape: "interval",
    unit: null,
    loinc: "93832-4",
  },
  {
    key: "blood_pressure",
    label: "Blood pressure",
    storage: "reading",
    paired: true,
    shape: "pair",
    unit: "mm[Hg]",
    loinc: "85354-9",
  },
  {
    key: "weight",
    label: "Body weight",
    storage: "reading",
    shape: "scalar",
    unit: "kg",
    loinc: "29463-7",
  },
  {
    key: "body_fat",
    label: "Body fat",
    storage: "reading",
    shape: "scalar",
    unit: "%",
    loinc: "41982-0",
  },
  {
    key: "blood_glucose",
    label: "Blood glucose",
    storage: "reading",
    shape: "scalar",
    unit: "mg/dL",
    loinc: "2339-0",
  },
  {
    key: "afib_burden",
    label: "AFib burden",
    storage: "reading",
    shape: "scalar",
    unit: "%",
    loinc: null,
  },
  {
    key: "high_heart_rate_alert",
    label: "High heart rate alert",
    storage: "reading",
    shape: "event",
    unit: "/min",
    loinc: null,
  },
  {
    key: "low_heart_rate_alert",
    label: "Low heart rate alert",
    storage: "reading",
    shape: "event",
    unit: "/min",
    loinc: null,
  },
  {
    key: "irregular_rhythm_alert",
    label: "Irregular rhythm alert",
    storage: "reading",
    shape: "event",
    unit: null,
    loinc: null,
  },
  {
    key: "hypertension_alert",
    label: "Hypertension alert",
    storage: "reading",
    shape: "event",
    unit: null,
    loinc: null,
  },
  {
    key: "ecg",
    label: "ECG",
    storage: "reading",
    shape: "event",
    unit: "/min",
    loinc: "11524-6",
  },
];

const WORKOUT_SPEC: WorkoutMetricSpec = {
  key: "workout",
  label: "Workout",
  storage: "workout",
  unit: null,
  loinc: null,
};

export const DEVICE_TYPES: readonly DeviceType[] = [
  ...SUMMARY_SPECS,
  ...READING_SPECS,
  WORKOUT_SPEC,
];

const SUMMARY_BY_KEY = new Map<SummaryMetricKey, SummaryMetricSpec>(
  SUMMARY_SPECS.map((spec) => [spec.key, spec]),
);

export const summarySpec = (key: SummaryMetricKey): SummaryMetricSpec => {
  const spec = SUMMARY_BY_KEY.get(key);
  if (spec === undefined) throw new Error(`Unknown summary metric: ${key}`);
  return spec;
};

// Exhaustive runtime check at module load: every contract key has a spec.
if (
  SUMMARY_METRICS.some((k) => !SUMMARY_BY_KEY.has(k)) ||
  READING_METRICS.some((k) => !READING_SPECS.some((s) => s.key === k))
) {
  throw new Error("Device metric registry is out of sync with contracts.");
}
