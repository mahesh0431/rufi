/**
 * Fictional values to draw a widget with before it has real ones. A design is
 * looked at with each of these, because a checker can't see a gap or a cut
 * name, and a picture can.
 */
import { readingsData } from "./data.ts";
import type { Json, JsonObject } from "./spec.ts";
import type { Providers } from "./expr.ts";

const TODAY = "2026-11-14";

const week = (name: string, values: (number | null)[], average: number) => ({
  [`${name}Week`]: values,
  [name]: values.at(-1) ?? null,
  [`${name}Avg`]: average,
});

const letters = Object.fromEntries(
  "SMTWTFS".split("").map((letter, day) => [`weekday${String(day)}`, letter]),
);

const signals: JsonObject = {
  ...letters,
  ...week("steps", [6120, 9480, 7310, 10240, 5460, 8090, 8432], 7876),
  stepsDeltaText: "+7%",
  sleepWeek: [402, 436, 388, 451, 419, 476, 458],
  sleepMinutes: 458,
  sleepText: "7h 38m",
  sleepAvgMinutes: 433,
  sleepAvgText: "7h 13m",
  sleepDeltaText: "+25m",
  sleepAboveAvg: true,
  stepsAboveAvg: true,
  ...week("restingHr", [62, 61, 63, 60, 61, 58, 59], 61),
  restingHrDeltaText: "-2 bpm",
  ...week("hrv", [44, 41, 48, 52, 45, 47, 51], 47),
  hrvDeltaText: "+4 ms",
};

/** Some days without readings, and signals without any. */
const patchySignals: JsonObject = {
  ...letters,
  ...week("steps", [null, 0, 4210, null, null, 6830, null], 3680),
  steps: 6830,
  stepsDay: "Fri",
  sleepWeek: [null, null, null, 402, null, null, null],
  sleepMinutes: 402,
  sleepText: "6h 42m",
  sleepDay: "Wed",
  sleepAvgMinutes: 402,
  sleepAvgText: "6h 42m",
  restingHrWeek: [null, null, null, null, null, null, null],
  hrvWeek: [0, 0, 0, 0, 0, 0, 0],
};

type DoseState = "open" | "taken" | "skipped" | "pending";
export interface SampleDose {
  name: string;
  strength: string | null;
  amount?: string;
  time: string;
  state: DoseState;
  past: boolean;
}

/** Today's doses, counted as the iPhone counts them. */
export function dosesData(doses: readonly SampleDose[]): JsonObject {
  const count = (state: DoseState) =>
    doses.filter((dose) => dose.state === state).length;
  const items = doses.map((dose): JsonObject => {
    const { name, strength, amount = null, time, state, past } = dose;
    const medicineId = name.toLowerCase().replaceAll(" ", "-");
    return {
      id: `${medicineId}@${time}`,
      medicineId,
      doseAt: `${TODAY}T${time}`,
      time,
      name,
      strength,
      amount,
      past,
      state,
      taken: state === "taken",
      pending: state === "pending",
      open: state === "open",
      done: state === "taken" || state === "skipped",
    };
  });
  return {
    day: TODAY,
    zone: "Europe/Berlin",
    takenCount: count("taken"),
    pendingCount: count("pending"),
    skippedCount: count("skipped"),
    remainingCount: count("open"),
    totalCount: doses.length,
    hasDoses: doses.length > 0,
    allDone:
      doses.length > 0 && count("taken") + count("skipped") === doses.length,
    held: false,
    nextIndex: Math.max(
      0,
      doses.findIndex((dose) => dose.state === "open"),
    ),
    items,
  };
}

const dose = (
  time: string,
  name: string,
  strength: string | null,
  state: DoseState = "open",
  past = false,
): SampleDose => ({ name, strength, time, state, past });

export const DOSES: readonly SampleDose[] = [
  dose("08:00", "Metformin", "500 mg", "taken", true),
  dose("08:00", "Vitamin D", "1000 IU", "taken", true),
  dose("13:00", "Calcium", "500 mg", "open", true),
  dose("20:00", "Metformin", "500 mg"),
  dose("22:00", "Magnesium", "200 mg"),
];

const comingUp: Json = {
  hasNext: true,
  title: "Dental checkup",
  dueLabel: "Due tomorrow",
};

const RANGE = { range: "4.0–5.6%", low: 4, high: 5.6 };
const a1c = [
  { date: "2026-01-14", text: "6.1%", value: 6.1, ...RANGE },
  { date: "2026-04-20", text: "5.9%", value: 5.9, ...RANGE },
  { date: "2026-11-12", text: "5.5%", value: 5.5, ...RANGE },
];

/** A usual day. */
export const usual: Providers = {
  meta: { day: TODAY, zone: "Europe/Berlin", updatedAt: `${TODAY}T09:41:00Z` },
  "signals.today": signals,
  "doses.today": dosesData(DOSES),
  "comingUp.next": comingUp,
  "data.a1c": readingsData(a1c, TODAY),
};

/** Little to show: missing days, no doses, a result printed as `<5.7%`. */
export const sparse: Providers = {
  ...usual,
  "signals.today": patchySignals,
  "doses.today": dosesData([]),
  "comingUp.next": { hasNext: false },
  "data.a1c": readingsData(
    [
      {
        date: "2026-04-20",
        text: "5.4%",
        value: 5.4,
        range: "<5.7%",
        high: 5.7,
      },
      {
        date: "2026-11-12",
        text: "<5.7%",
        value: null,
        range: "<5.7%",
        high: 5.7,
      },
    ],
    TODAY,
  ),
};

/** More than fits: many doses, long names, two years of results. */
export const crowded: Providers = {
  ...usual,
  "doses.today": dosesData([
    ...DOSES,
    dose("21:00", "Hydrochlorothiazide and Lisinopril", "12.5 mg / 20 mg"),
    dose("22:00", "Omega-3", "1000 mg", "pending"),
    dose("22:30", "Melatonin", "0.5 mg"),
    dose("23:00", "Vitamin B12", "1000 mcg"),
  ]),
  "comingUp.next": {
    hasNext: true,
    title: "Follow-up with the endocrinologist about the thyroid ultrasound",
    dueLabel: "Due in 3 weeks",
  },
  "data.a1c": readingsData(
    [
      { date: "2024-11-05", text: "6.8%", value: 6.8, ...RANGE },
      { date: "2025-02-11", text: "6.4%", value: 6.4, ...RANGE },
      { date: "2025-03-02", text: "6.5%", value: 6.5, ...RANGE },
      { date: "2025-09-18", text: "6.2%", value: 6.2, ...RANGE },
      ...a1c,
    ],
    TODAY,
  ),
};
