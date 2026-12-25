/**
 * What the widgets on Focus read, from what the page has read: the same
 * values the iPhone gives its own (WidgetSnapshotPublisher.swift and
 * WidgetSnapshot.swift). What isn't recorded stays missing, and shows as a
 * dash or a gap.
 */
import type { DeviceOverviewSchema } from "@rufi/contracts/devices";
import type { Overview, Today } from "@rufi/contracts/record";
import type { JsonObject, Providers } from "@rufi/widgets";
import { whenDue, upcoming, visitTitle } from "../due.ts";
import type { RichWidget } from "../focus-look.ts";

type DoseShown = "open" | "taken" | "skipped" | "pending";
interface ShownDose {
  medicineId: string;
  time: string;
  name: string;
  strength: string | null;
  /** How much to take: two doses can differ in this alone. */
  amount: string | null;
  past: boolean;
  state: DoseShown;
}
/** Seven values, the day itself last. */
type Week = readonly (number | null)[];
type Weeks = Readonly<Record<"steps" | "sleep" | "restingHr" | "hrv", Week>>;

/** Names a dose: by its time on its own day, by day and time among days. */
export const doseId = (medicineId: string, at: string) => `${medicineId}@${at}`;

/** Halves away from zero, as the iPhone rounds. */
const rounded = (value: number) =>
  Math.sign(value) * Math.round(Math.abs(value));
const hours = (minutes: number) => {
  const whole = rounded(minutes);
  return `${String(Math.trunc(whole / 60))}h ${String(whole % 60).padStart(2, "0")}m`;
};

const DELTA_UNITS = {
  steps: "%",
  sleep: "m",
  restingHr: " bpm",
  hrv: " ms",
} as const;
const NAMES = ["steps", "sleep", "restingHr", "hrv"] as const;

/** The seven days up to `day`, earliest first. */
function daysTo(day: string): string[] {
  const last = Date.parse(`${day}T00:00:00Z`);
  return Array.from({ length: 7 }, (_, at) =>
    new Date(last - (6 - at) * 86_400_000).toISOString().slice(0, 10),
  );
}
const weekday = (day: string, width: "narrow" | "short") =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: width,
    timeZone: "UTC",
  });

function signalsToday(day: string, weeks: Weeks): JsonObject {
  const dates = daysTo(day);
  const readings = NAMES.map((name) => {
    const week = weeks[name];
    const known = week.filter((value) => value !== null);
    const average =
      known.length === 0
        ? null
        : known.reduce((sum, value) => sum + value, 0) / known.length;
    const at = week.findLastIndex((value) => value !== null);
    const value = week[at] ?? null;
    let delta: string | null = null;
    if (value !== null && average !== null && known.length >= 2) {
      const apart = value - average;
      const share = average > 0 ? (apart / average) * 100 : null;
      const amount = name === "steps" ? share : apart;
      if (amount !== null) {
        const whole = rounded(amount);
        delta = `${whole > 0 ? "+" : ""}${String(whole)}${DELTA_UNITS[name]}`;
      }
    }
    const date = dates[at];
    // An earlier reading says its day, in place of its difference.
    const earlier =
      date === undefined || date === day ? null : weekday(date, "short");
    return { name, week, value, average, delta, earlier };
  });
  const fields = readings.map(
    ({ name, week, value, average, delta, earlier }): JsonObject => ({
      [`${name}Week`]: week,
      [`${name}DeltaText`]: delta,
      [`${name}Day`]: earlier,
      [`${name}Note`]: earlier ?? delta,
      ...(name === "sleep"
        ? {
            sleepMinutes: value,
            sleepText: value === null ? null : hours(value),
            sleepAvgMinutes: average,
            sleepAvgText: average === null ? null : hours(average),
          }
        : { [name]: value, [`${name}Avg`]: average }),
    }),
  );
  return Object.assign(
    {
      ...Object.fromEntries(
        dates.map((date, at) => [
          `weekday${String(at)}`,
          weekday(date, "narrow"),
        ]),
      ),
      // Only Morning Brief asks, and it doesn't show HRV.
      hasEarlier: readings.some(
        ({ name, earlier }) => name !== "hrv" && earlier !== null,
      ),
    },
    ...fields,
  ) as JsonObject;
}

function dosesToday(
  day: string,
  all: readonly ShownDose[],
  held?: string,
): JsonObject {
  const doses = all.toSorted((a, b) => a.time.localeCompare(b.time));
  const count = (state: DoseShown) =>
    doses.filter((dose) => dose.state === state).length;
  const [taken, skipped] = [count("taken"), count("skipped")];
  // The dose just pressed keeps its place; else the first one left, else
  // the last one still on its way.
  const [heldAt, openAt, pendingAt] = [
    doses.findIndex(
      (dose) => doseId(dose.medicineId, `${day}T${dose.time}`) === held,
    ),
    doses.findIndex((dose) => dose.state === "open"),
    doses.findLastIndex((dose) => dose.state === "pending"),
  ];
  return {
    day,
    takenCount: taken,
    skippedCount: skipped,
    pendingCount: count("pending"),
    remainingCount: count("open"),
    totalCount: doses.length,
    hasDoses: doses.length > 0,
    allDone: doses.length > 0 && taken + skipped === doses.length,
    held: heldAt >= 0,
    nextIndex: [heldAt, openAt, pendingAt].find((at) => at >= 0) ?? 0,
    items: doses.map((dose) => ({
      ...dose,
      id: doseId(dose.medicineId, dose.time),
      doseAt: `${day}T${dose.time}`,
      taken: dose.state === "taken",
      pending: dose.state === "pending",
      open: dose.state === "open",
      done: dose.state === "taken" || dose.state === "skipped",
    })),
  };
}

/** The first follow-up or visit ahead; one whose day has come since is due today. */
function comingUp(overview: Overview, day: string, now: Date): JsonObject {
  const [next] = upcoming(overview.needsYou).flatMap((item) => {
    const { title, due } =
      "followUp" in item
        ? item.followUp
        : { title: visitTitle(item), due: item.date };
    const date = typeof due === "object" ? due.date.slice(0, 10) : "";
    // A month or a year alone has no day to have passed.
    const known = date.length === 10;
    if (known && date < day) return [];
    const stands = known && date === day ? "due" : "coming_up";
    return [{ title, dueLabel: whenDue(stands, due, now) }];
  });
  return { hasNext: next !== undefined, ...next };
}

export interface FocusData {
  now: Date;
  today: Today | undefined;
  overview: Overview | undefined;
  devices: typeof DeviceOverviewSchema.Type | undefined;
  /** Doses whose log is on its way, by `doseId` with their day. */
  pending?: readonly string[] | undefined;
  /** The dose just pressed, named the same: its row stays a moment. */
  held?: string | undefined;
}

export function focusProviders(data: FocusData): Providers {
  const { now, today, overview, devices, pending = [], held } = data;
  const day = today?.day ?? devices?.today;
  if (day === undefined) return {};
  const week = (key: string): Week => {
    const days = devices?.metrics.find((metric) => metric.key === key)?.days;
    return daysTo(day).map(
      (date) => days?.find((each) => each.date === date)?.value ?? null,
    );
  };
  return {
    meta: { day, zone: today?.zone ?? devices?.reportingZone ?? null },
    ...(devices && {
      "signals.today": signalsToday(day, {
        steps: week("steps"),
        sleep: week("sleep"),
        restingHr: week("resting_heart_rate"),
        hrv: week("hrv_sdnn"),
      }),
    }),
    ...(today && {
      "doses.today": dosesToday(
        day,
        today.doses.map(({ at, past, medicine, logged }) => ({
          medicineId: medicine.id,
          time: at,
          name: medicine.display_name ?? medicine.name,
          strength: medicine.strength ?? null,
          amount: medicine.amount ?? null,
          past,
          state: pending.includes(doseId(medicine.id, `${day}T${at}`))
            ? "pending"
            : (logged?.state ?? "open"),
        })),
        held,
      ),
    }),
    ...(overview && { "comingUp.next": comingUp(overview, day, now) }),
  };
}

/** Fictional values, for a preview in Add to Focus with nothing to show. */
const EXAMPLE_DAY = "2026-10-11";
const EXAMPLE: Providers = {
  meta: { day: EXAMPLE_DAY, zone: null },
  "signals.today": signalsToday(EXAMPLE_DAY, {
    steps: [4720, 8512, 6351, 3928, 9620, 5302, 7140],
    sleep: [417, 465, 389, 428, 484, 395, 452],
    restingHr: [62, 61, 64, 59, 60, 62, 61],
    hrv: [42, 38, 49, 53, 44, 39, 47],
  }),
  "doses.today": dosesToday(
    EXAMPLE_DAY,
    [
      { medicineId: "a", time: "08:00", name: "Vitamin D", state: "taken" },
      { medicineId: "b", time: "19:00", name: "Calcium", state: "open" },
    ].map(
      (dose) =>
        ({ ...dose, strength: null, amount: null, past: false }) as ShownDose,
    ),
  ),
  "comingUp.next": {
    hasNext: true,
    title: "Dental checkup",
    dueLabel: "Due tomorrow",
  },
};

/** The person's own values when the widget has any, else the example. */
export function previewProviders(
  widget: RichWidget,
  data: FocusData,
): { example: boolean; providers: Providers } {
  const { today, overview, devices } = data;
  const reading = (...keys: string[]) =>
    devices?.metrics.some(
      ({ key, days }) =>
        keys.includes(key) && days?.some(({ value }) => value !== null),
    ) ?? false;
  const doses = (today?.doses.length ?? 0) > 0;
  const signals = reading("steps", "sleep", "resting_heart_rate", "hrv_sdnn");
  const own = {
    doses,
    sleep: reading("sleep"),
    signals,
    "morning-brief":
      doses || signals || upcoming(overview?.needsYou).length > 0,
  }[widget];
  return { example: !own, providers: own ? focusProviders(data) : EXAMPLE };
}
