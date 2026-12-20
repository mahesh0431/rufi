// Shared catalog of all 24 synced device signals + Workouts, organized into the
// 6 calm groups from `@rufi/contracts/devices`, with formatting and search terms.
import {
  SIGNAL_GROUPS,
  type DeviceMetricKey,
  type DevicePreview,
  type DeviceReading,
  type SignalGroupSpec,
} from "@rufi/contracts/devices";

export type SignalKey = DeviceMetricKey | "workout";

export interface SignalCatalogEntry {
  readonly key: SignalKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly groupId: SignalGroupSpec["id"] | "workouts";
  readonly groupTitle: string;
  readonly kind: "summary" | "sleep" | "reading" | "workout";
  readonly supports15m: boolean;
  readonly chartKind: "bars" | "line";
  readonly dotClass: string;
  readonly chartVar: string;
  readonly unitLabel: string;
  readonly subtitle: string;
  readonly keywords: readonly string[];
}

export const SIGNAL_CATALOG: readonly SignalCatalogEntry[] = [
  // 1. Sleep (2)
  {
    key: "sleep",
    label: "Sleep",
    shortLabel: "Main sleep",
    groupId: "sleep",
    groupTitle: "Sleep",
    kind: "sleep",
    supports15m: false,
    chartKind: "bars",
    dotClass: "bg-chart-1",
    chartVar: "var(--chart-1)",
    unitLabel: "",
    subtitle: "Main sleep, naps, and stages",
    keywords: ["sleep", "nap", "rem", "deep", "core", "bedtime"],
  },
  {
    key: "wrist_temperature",
    label: "Sleeping wrist temperature",
    shortLabel: "Wrist temp",
    groupId: "sleep",
    groupTitle: "Sleep",
    kind: "summary",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-1",
    chartVar: "var(--chart-1)",
    unitLabel: "°C",
    subtitle: "Overnight wrist temperature",
    keywords: ["wrist temperature", "temperature", "temp", "sleeping wrist"],
  },
  // 2. Activity (6)
  {
    key: "steps",
    label: "Steps",
    shortLabel: "Steps",
    groupId: "activity",
    groupTitle: "Activity",
    kind: "summary",
    supports15m: true,
    chartKind: "bars",
    dotClass: "bg-chart-2",
    chartVar: "var(--chart-2)",
    unitLabel: "steps",
    subtitle: "Daily totals and 15-minute buckets",
    keywords: ["steps", "walking", "pedometer"],
  },
  {
    key: "active_energy",
    label: "Active energy",
    shortLabel: "Active Energy",
    groupId: "activity",
    groupTitle: "Activity",
    kind: "summary",
    supports15m: true,
    chartKind: "bars",
    dotClass: "bg-chart-5",
    chartVar: "var(--chart-5)",
    unitLabel: "kcal",
    subtitle: "Active calories burned and 15-minute buckets",
    keywords: ["active energy", "calories", "kcal", "burn", "move"],
  },
  {
    key: "exercise_minutes",
    label: "Exercise minutes",
    shortLabel: "Exercise",
    groupId: "activity",
    groupTitle: "Activity",
    kind: "summary",
    supports15m: false,
    chartKind: "bars",
    dotClass: "bg-chart-2",
    chartVar: "var(--chart-2)",
    unitLabel: "min",
    subtitle: "Daily exercise time",
    keywords: ["exercise", "exercise minutes", "activity", "minutes"],
  },
  {
    key: "distance_walking_running",
    label: "Walking & running distance",
    shortLabel: "Distance",
    groupId: "activity",
    groupTitle: "Activity",
    kind: "summary",
    supports15m: false,
    chartKind: "bars",
    dotClass: "bg-chart-2",
    chartVar: "var(--chart-2)",
    unitLabel: "km",
    subtitle: "Daily walking and running distance",
    keywords: ["distance", "walking", "running", "km", "miles"],
  },
  {
    key: "flights_climbed",
    label: "Flights climbed",
    shortLabel: "Flights",
    groupId: "activity",
    groupTitle: "Activity",
    kind: "summary",
    supports15m: false,
    chartKind: "bars",
    dotClass: "bg-chart-2",
    chartVar: "var(--chart-2)",
    unitLabel: "flights",
    subtitle: "Daily flights of stairs climbed",
    keywords: ["flights", "stairs", "climbed"],
  },
  {
    key: "vo2_max",
    label: "Cardio fitness (VO₂ max)",
    shortLabel: "VO₂ max",
    groupId: "activity",
    groupTitle: "Activity",
    kind: "summary",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-4",
    chartVar: "var(--chart-4)",
    unitLabel: "mL/kg/min",
    subtitle: "Estimated aerobic fitness",
    keywords: ["vo2", "vo2 max", "cardio fitness", "aerobic"],
  },
  // 3. Heart (9)
  {
    key: "resting_heart_rate",
    label: "Resting heart rate",
    shortLabel: "Resting HR",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "summary",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-3",
    chartVar: "var(--chart-3)",
    unitLabel: "bpm",
    subtitle: "Daily resting heart rate",
    keywords: ["resting hr", "resting heart rate", "rhr", "pulse"],
  },
  {
    key: "heart_rate",
    label: "Heart rate",
    shortLabel: "Heart rate",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "summary",
    supports15m: true,
    chartKind: "line",
    dotClass: "bg-chart-3",
    chartVar: "var(--chart-3)",
    unitLabel: "bpm",
    subtitle: "Daily average and 15-minute intervals",
    keywords: ["heart rate", "hr", "pulse", "bpm"],
  },
  {
    key: "walking_heart_rate_average",
    label: "Walking heart rate average",
    shortLabel: "Walking HR",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "summary",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-3",
    chartVar: "var(--chart-3)",
    unitLabel: "bpm",
    subtitle: "Average heart rate while walking",
    keywords: ["walking hr", "walking heart rate", "heart rate"],
  },
  {
    key: "hrv_sdnn",
    label: "Heart rate variability",
    shortLabel: "HRV (SDNN)",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "summary",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-4",
    chartVar: "var(--chart-4)",
    unitLabel: "ms",
    subtitle: "Daily HRV (SDNN) average",
    keywords: ["hrv", "sdnn", "heart rate variability", "variability"],
  },
  {
    key: "ecg",
    label: "ECG",
    shortLabel: "ECG",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-3",
    chartVar: "var(--chart-3)",
    unitLabel: "bpm",
    subtitle: "Recorded ECG classifications",
    keywords: ["ecg", "ekg", "electrocardiogram", "sinus rhythm", "afib"],
  },
  {
    key: "afib_burden",
    label: "AFib burden",
    shortLabel: "AFib burden",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-3",
    chartVar: "var(--chart-3)",
    unitLabel: "%",
    subtitle: "Atrial fibrillation history",
    keywords: ["afib", "afib burden", "atrial fibrillation", "rhythm"],
  },
  {
    key: "high_heart_rate_alert",
    label: "High heart rate alerts",
    shortLabel: "High HR alerts",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-3",
    chartVar: "var(--chart-3)",
    unitLabel: "bpm",
    subtitle: "High heart rate notifications",
    keywords: ["high hr", "high heart rate", "alert", "tachycardia"],
  },
  {
    key: "low_heart_rate_alert",
    label: "Low heart rate alerts",
    shortLabel: "Low HR alerts",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-3",
    chartVar: "var(--chart-3)",
    unitLabel: "bpm",
    subtitle: "Low heart rate notifications",
    keywords: ["low hr", "low heart rate", "alert", "bradycardia"],
  },
  {
    key: "irregular_rhythm_alert",
    label: "Irregular rhythm alerts",
    shortLabel: "Irregular rhythm",
    groupId: "heart",
    groupTitle: "Heart",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-3",
    chartVar: "var(--chart-3)",
    unitLabel: "",
    subtitle: "Irregular rhythm notifications",
    keywords: ["irregular rhythm", "rhythm alert", "afib", "arrhythmia"],
  },
  // 4. Vitals & Breathing (4)
  {
    key: "blood_pressure",
    label: "Blood pressure",
    shortLabel: "Blood pressure",
    groupId: "vitals_breathing",
    groupTitle: "Vitals & Breathing",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-6",
    chartVar: "var(--chart-6)",
    unitLabel: "mmHg",
    subtitle: "Synced systolic and diastolic readings",
    keywords: ["blood pressure", "bp", "systolic", "diastolic", "cuff"],
  },
  {
    key: "spo2",
    label: "Blood oxygen",
    shortLabel: "Blood oxygen",
    groupId: "vitals_breathing",
    groupTitle: "Vitals & Breathing",
    kind: "summary",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-1",
    chartVar: "var(--chart-1)",
    unitLabel: "%",
    subtitle: "Daily SpO₂ average",
    keywords: ["spo2", "blood oxygen", "oxygen", "saturation", "o2"],
  },
  {
    key: "respiratory_rate",
    label: "Respiratory rate",
    shortLabel: "Respiratory rate",
    groupId: "vitals_breathing",
    groupTitle: "Vitals & Breathing",
    kind: "summary",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-1",
    chartVar: "var(--chart-1)",
    unitLabel: "/min",
    subtitle: "Breaths per minute",
    keywords: ["respiratory", "respiratory rate", "breathing", "breaths"],
  },
  {
    key: "hypertension_alert",
    label: "Hypertension alerts",
    shortLabel: "Hypertension alerts",
    groupId: "vitals_breathing",
    groupTitle: "Vitals & Breathing",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-6",
    chartVar: "var(--chart-6)",
    unitLabel: "",
    subtitle: "Hypertension notifications",
    keywords: ["hypertension", "blood pressure alert", "high bp"],
  },
  // 5. Body (2)
  {
    key: "weight",
    label: "Body weight",
    shortLabel: "Weight",
    groupId: "body",
    groupTitle: "Body",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-4",
    chartVar: "var(--chart-4)",
    unitLabel: "kg",
    subtitle: "Synced weight measurements",
    keywords: ["weight", "body weight", "scale", "kg", "mass"],
  },
  {
    key: "body_fat",
    label: "Body fat",
    shortLabel: "Body fat",
    groupId: "body",
    groupTitle: "Body",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-4",
    chartVar: "var(--chart-4)",
    unitLabel: "%",
    subtitle: "Synced body fat percentage",
    keywords: ["body fat", "fat percentage", "composition"],
  },
  // 6. Metabolic (1)
  {
    key: "blood_glucose",
    label: "Blood glucose",
    shortLabel: "Blood glucose",
    groupId: "metabolic",
    groupTitle: "Metabolic",
    kind: "reading",
    supports15m: false,
    chartKind: "line",
    dotClass: "bg-chart-5",
    chartVar: "var(--chart-5)",
    unitLabel: "mg/dL",
    subtitle: "Synced glucose readings and meal context",
    keywords: ["glucose", "blood glucose", "blood sugar", "cgm", "sugar"],
  },
  // Workouts
  {
    key: "workout",
    label: "Workouts",
    shortLabel: "Workouts",
    groupId: "workouts",
    groupTitle: "Workouts",
    kind: "workout",
    supports15m: false,
    chartKind: "bars",
    dotClass: "bg-chart-4",
    chartVar: "var(--chart-4)",
    unitLabel: "",
    subtitle: "Synced exercise sessions",
    keywords: [
      "workout",
      "workouts",
      "running",
      "cycling",
      "swimming",
      "strength",
      "yoga",
      "training",
    ],
  },
];

export function recordedSections(keys: ReadonlySet<SignalKey>) {
  const recorded = (...ordered: SignalKey[]) =>
    ordered.filter((key) => keys.has(key));
  const body = recorded("weight", "body_fat");
  const metabolic = recorded("blood_glucose");
  return [
    {
      id: "activity",
      title: "Activity & Sleep",
      keys: recorded(
        "sleep",
        "steps",
        "active_energy",
        "workout",
        "exercise_minutes",
        "distance_walking_running",
        "flights_climbed",
      ),
    },
    {
      id: "heart",
      title: "Heart & Vitals",
      keys: recorded(
        "resting_heart_rate",
        "heart_rate",
        "walking_heart_rate_average",
        "hrv_sdnn",
        "vo2_max",
        "ecg",
        "afib_burden",
        "high_heart_rate_alert",
        "low_heart_rate_alert",
        "irregular_rhythm_alert",
        "hypertension_alert",
        "blood_pressure",
        "spo2",
        "respiratory_rate",
        "wrist_temperature",
      ),
    },
    {
      id: "body",
      title: !body.length
        ? "Metabolic"
        : !metabolic.length
          ? "Body"
          : "Body & Metabolic",
      keys: [...body, ...metabolic],
    },
  ].filter((section) => section.keys.length > 0);
}

const BY_KEY = new Map<string, SignalCatalogEntry>(
  SIGNAL_CATALOG.map((entry) => [entry.key, entry]),
);

export function signalCatalogFor(key: string): SignalCatalogEntry | undefined {
  return BY_KEY.get(key);
}

export const SIGNAL_GROUP_LIST: readonly SignalGroupSpec[] = SIGNAL_GROUPS;

export function formatSystemLabel(system: string): string {
  switch (system) {
    case "apple_health":
      return "Apple Health";
    default:
      return system
        .split("_")
        .map((p) => (p ? p.charAt(0).toUpperCase() + p.slice(1) : ""))
        .join(" ");
  }
}

export function ecgRateQualifier(label: string | null | undefined) {
  if (!label) return;
  switch (label) {
    case "inconclusive_low_hr":
    case "inconclusive_low_heart_rate":
      return { short: "Low HR", full: "Inconclusive (low HR)" };
    case "inconclusive_high_hr":
    case "inconclusive_high_heart_rate":
      return { short: "High HR", full: "Inconclusive (high HR)" };
    default:
      return undefined;
  }
}

function formatEventLabel(label: string | null | undefined): string {
  if (!label) return "";
  const qualifier = ecgRateQualifier(label);
  if (qualifier) return qualifier.full;
  switch (label) {
    case "sinus_rhythm":
      return "Sinus rhythm";
    case "atrial_fibrillation":
      return "Atrial fibrillation";
    case "inconclusive_poor_reading":
      return "Poor reading";
    case "inconclusive_other":
      return "Inconclusive";
    case "preprandial":
      return "Before meal";
    case "postprandial":
      return "After meal";
    case "fasting":
      return "Fasting";
    case "high_heart_rate":
      return "High heart rate";
    case "low_heart_rate":
      return "Low heart rate";
    case "irregular_rhythm":
      return "Irregular rhythm";
    case "hypertension":
      return "Hypertension";
    default:
      return label
        .split("_")
        .map((p) => (p ? p.charAt(0).toUpperCase() + p.slice(1) : ""))
        .join(" ");
  }
}

function formatSleepMinutes(minutes: number): string {
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return `${String(h)}h ${String(m).padStart(2, "0")}m`;
}

/** Formats a numeric metric value cleanly with its human unit. */
export function formatSignalNumber(
  key: DeviceMetricKey,
  value: number | null,
  value2?: number | null,
  label?: string | null,
): { value: string; unit?: string } {
  if (key === "sleep") {
    return { value: value === null ? "—" : formatSleepMinutes(value) };
  }
  if (key === "blood_pressure") {
    if (value === null) return { value: "—" };
    const sys = Math.round(value);
    const dia =
      value2 !== null && value2 !== undefined ? Math.round(value2) : null;
    return {
      value: dia !== null ? `${String(sys)}/${String(dia)}` : String(sys),
      unit: "mmHg",
    };
  }
  if (key === "ecg") {
    const cls = formatEventLabel(label);
    if (value !== null) {
      return {
        value: cls !== "" ? cls : `${String(Math.round(value))} bpm`,
        ...(cls !== "" && { unit: `${String(Math.round(value))} bpm` }),
      };
    }
    return { value: cls !== "" ? cls : "Recorded" };
  }
  if (key === "high_heart_rate_alert" || key === "low_heart_rate_alert") {
    if (value !== null) {
      const op = key === "high_heart_rate_alert" ? ">" : "<";
      return {
        value: `${op} ${String(Math.round(value))}`,
        unit: "bpm threshold",
      };
    }
    const text = formatEventLabel(label);
    return {
      value:
        text !== ""
          ? text
          : key === "high_heart_rate_alert"
            ? "High heart rate"
            : "Low heart rate",
    };
  }
  if (key === "irregular_rhythm_alert" || key === "hypertension_alert") {
    if (value !== null) {
      return { value: String(Math.round(value)), unit: "bpm" };
    }
    const text = formatEventLabel(label);
    return { value: text !== "" ? text : "Recorded" };
  }
  if (value === null) return { value: "—" };
  switch (key) {
    case "steps":
      return { value: Math.round(value).toLocaleString("en-US") };
    case "active_energy":
      return {
        value: Math.round(value).toLocaleString("en-US"),
        unit: "kcal",
      };
    case "exercise_minutes":
      return { value: String(Math.round(value)), unit: "min" };
    case "flights_climbed":
      return {
        value: String(Math.round(value)),
        unit: Math.round(value) === 1 ? "flight" : "flights",
      };
    case "distance_walking_running":
      if (value >= 1000) {
        return { value: (value / 1000).toFixed(2), unit: "km" };
      }
      return { value: String(Math.round(value)), unit: "m" };
    case "heart_rate":
    case "resting_heart_rate":
    case "walking_heart_rate_average":
      return { value: String(Math.round(value)), unit: "bpm" };
    case "hrv_sdnn":
      return { value: String(Math.round(value)), unit: "ms" };
    case "spo2":
      return { value: String(Math.round(value)), unit: "%" };
    case "respiratory_rate":
      return { value: value.toFixed(1), unit: "/min" };
    case "vo2_max":
      return { value: value.toFixed(1), unit: "mL/kg/min" };
    case "wrist_temperature":
      return { value: value.toFixed(1), unit: "°C" };
    case "weight":
      return { value: value.toFixed(1), unit: "kg" };
    case "body_fat":
    case "afib_burden":
      return { value: value.toFixed(1), unit: "%" };
    case "blood_glucose":
      return { value: String(Math.round(value)), unit: "mg/dL" };
  }
}

export function formatPreviewDisplay(
  key: DeviceMetricKey,
  preview: DevicePreview | null,
): { value: string; unit?: string } {
  if (!preview) return { value: "—" };
  return formatSignalNumber(
    key,
    preview.value,
    preview.value2 ?? null,
    preview.label ?? null,
  );
}

export function formatReadingContext(
  key: DeviceMetricKey,
  reading: DeviceReading,
): string[] {
  const tags: string[] = [];
  if (key === "blood_glucose" && reading.label) {
    tags.push(formatEventLabel(reading.label));
  }
  const symptoms = reading.details?.["symptomsStatus"];
  if (typeof symptoms === "string" && symptoms !== "" && symptoms !== "none") {
    tags.push(`Symptoms: ${formatEventLabel(symptoms)}`);
  }
  if (reading.details?.["userEntered"] === true) {
    tags.push("Manual entry");
  }
  return tags;
}

/** Extracts `HH:MM` from an ISO-like local timestamp `2026-10-02T08:15:00+05:30`. */
export function localClockTime(isoLocal: string): string {
  const match = /T(\d{2}:\d{2})/.exec(isoLocal);
  return match?.[1] ?? isoLocal;
}

/** Extracts `YYYY-MM-DD` from an ISO-like local timestamp. */
export function localDatePart(isoLocal: string): string {
  return isoLocal.slice(0, 10);
}

/** Extracts the UTC offset suffix (e.g. `+05:30`, `-04:00`, or `+00:00` for `Z`) from an ISO local timestamp. */
export function localUtcOffset(isoLocal: string): string {
  const match = /([+-]\d{2}:\d{2}|Z)$/.exec(isoLocal);
  if (!match) return "";
  return match[1] === "Z" ? "+00:00" : (match[1] ?? "");
}

export type SignalDetailPeriod = "day" | "week" | "month" | "year";

const pad2Num = (n: number) => String(n).padStart(2, "0");

function parseNoonIso(iso: string): Date {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function toIsoDate(d: Date): string {
  return `${String(d.getFullYear())}-${pad2Num(d.getMonth() + 1)}-${pad2Num(d.getDate())}`;
}

function lastDayOfMonth(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const last = new Date(y, m, 0, 12, 0, 0).getDate();
  return `${String(y)}-${pad2Num(m)}-${pad2Num(last)}`;
}

/** Resolves query parameters and bounds for Day / Week / Month / Year signal detail views. */
export function signalPeriodQuery(
  period: SignalDetailPeriod,
  anchorIso: string,
  supports15m: boolean,
):
  | {
      kind: "range";
      from: string;
      to: string;
      grain: "15m" | "day";
    }
  | {
      kind: "year";
      year: number;
      from: string;
      to: string;
    } {
  if (period === "year") {
    const year = Number(anchorIso.slice(0, 4)) || 2026;
    return {
      kind: "year",
      year,
      from: `${String(year)}-01-01`,
      to: `${String(year)}-12-31`,
    };
  }
  if (period === "month") {
    const ym = anchorIso.slice(0, 7);
    return {
      kind: "range",
      from: `${ym}-01`,
      to: lastDayOfMonth(ym),
      grain: "day",
    };
  }
  if (period === "day") {
    return {
      kind: "range",
      from: anchorIso,
      to: anchorIso,
      grain: supports15m ? "15m" : "day",
    };
  }
  const d = parseNoonIso(anchorIso);
  d.setDate(d.getDate() - 6);
  return {
    kind: "range",
    from: toIsoDate(d),
    to: anchorIso,
    grain: "day",
  };
}

/** Steps an anchor date backward or forward by one period, clamping to `todayIso` (`null` means latest). */
export function stepSignalPeriodAnchor(
  period: SignalDetailPeriod,
  anchorIso: string,
  todayIso: string,
  direction: -1 | 1,
): string | null {
  if (period === "year") {
    const currentYear = Number(todayIso.slice(0, 4)) || 2026;
    const anchorYear = Number(anchorIso.slice(0, 4)) || currentYear;
    const nextYear = anchorYear + direction;
    if (nextYear >= currentYear) return null;
    return `${String(Math.max(1970, nextYear))}-01-01`;
  }
  if (period === "month") {
    const currentYm = todayIso.slice(0, 7);
    const [y = 2026, m = 1] = anchorIso.slice(0, 7).split("-").map(Number);
    const shifted = new Date(y, m - 1 + direction, 1, 12, 0, 0);
    const nextYm = `${String(shifted.getFullYear())}-${pad2Num(shifted.getMonth() + 1)}`;
    if (nextYm >= currentYm) return null;
    return `${nextYm}-01`;
  }
  const delta = period === "day" ? 1 : 7;
  const d = parseNoonIso(anchorIso);
  d.setDate(d.getDate() + direction * delta);
  const candidate = toIsoDate(d);
  return candidate >= todayIso ? null : candidate;
}

/** Whether stepping forward is disabled (already at current day/week/month/year). */
export function isAtLatestSignalPeriod(
  period: SignalDetailPeriod,
  anchorIso: string,
  todayIso: string,
): boolean {
  if (period === "year") {
    return anchorIso.slice(0, 4) >= todayIso.slice(0, 4);
  }
  if (period === "month") {
    return anchorIso.slice(0, 7) >= todayIso.slice(0, 7);
  }
  return anchorIso >= todayIso;
}

/** Computes weighted year Average / Min / Max and totals across 12 monthly buckets. */
export function summarizeYearMonths(
  months: readonly {
    month: string;
    count: number;
    valueCount?: number;
    value2Count?: number;
    sum: number | null;
    mean: number | null;
    mean2: number | null;
    min: number | null;
    max: number | null;
  }[],
): {
  recordedMonths: number;
  totalCount: number;
  measuredCount: number;
  totalSum: number | null;
  average: number | null;
  average2: number | null;
  min: number | null;
  max: number | null;
} {
  let recordedMonths = 0;
  let totalCount = 0;
  let sumAcc = 0;
  let hasSum = false;
  let weightedMeanSum = 0;
  let weightedMeanCount = 0;
  let weightedMean2Sum = 0;
  let weightedMean2Count = 0;
  let minVal: number | null = null;
  let maxVal: number | null = null;

  for (const m of months) {
    if (m.count <= 0) continue;
    recordedMonths += 1;
    totalCount += m.count;
    if (m.sum !== null && Number.isFinite(m.sum)) {
      hasSum = true;
      sumAcc += m.sum;
    }
    const v1Weight = m.valueCount ?? m.count;
    if (m.mean !== null && Number.isFinite(m.mean) && v1Weight > 0) {
      weightedMeanSum += m.mean * v1Weight;
      weightedMeanCount += v1Weight;
    }
    const v2Weight = m.value2Count ?? m.count;
    if (m.mean2 !== null && Number.isFinite(m.mean2) && v2Weight > 0) {
      weightedMean2Sum += m.mean2 * v2Weight;
      weightedMean2Count += v2Weight;
    }
    if (m.min !== null && Number.isFinite(m.min)) {
      minVal = minVal === null ? m.min : Math.min(minVal, m.min);
    }
    if (m.max !== null && Number.isFinite(m.max)) {
      maxVal = maxVal === null ? m.max : Math.max(maxVal, m.max);
    }
  }

  return {
    recordedMonths,
    totalCount,
    measuredCount: weightedMeanCount,
    totalSum: hasSum ? sumAcc : null,
    average: weightedMeanCount > 0 ? weightedMeanSum / weightedMeanCount : null,
    average2:
      weightedMean2Count > 0 ? weightedMean2Sum / weightedMean2Count : null,
    min: minVal,
    max: maxVal,
  };
}
