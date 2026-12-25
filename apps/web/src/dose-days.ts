// The last 14 days of a medicine's doses, one mark a day: what the person
// logged, with a correction kept as one. Nothing is worked out from the
// times: a day with no log is not logged, never missed, and nothing is
// counted.
import type { DoseLogRow, MedicineUseRow } from "@rufi/contracts/record";

export const DAYS = 14;

export type DayMark =
  | "taken"
  | "skipped"
  /** Logged one way, then the other. */
  | "corrected"
  | "not_logged"
  /** No dose is known for the day: before it started, or not its day. */
  | "none";

export interface DoseDay {
  /** "2026-12-20". */
  day: string;
  mark: DayMark;
  /** The day's logs, in the order they were logged. */
  rows: readonly DoseLogRow[];
}

/** The days up to `day`, earliest first. */
export function daysTo(day: string, count = DAYS): string[] {
  const last = Date.parse(`${day}T00:00:00Z`);
  return Array.from({ length: count }, (_, at) =>
    new Date(last - (count - 1 - at) * 86_400_000).toISOString().slice(0, 10),
  );
}

/** One dose, from its logs in the order made. */
function markOf(rows: readonly DoseLogRow[]): DayMark {
  const last = rows.at(-1);
  if (!last || last.state === "cleared") return "not_logged";
  return rows.some((row) => row.state !== "cleared" && row.state !== last.state)
    ? "corrected"
    : last.state;
}

/**
 * A medicine's days up to `today`; `at`: only its dose at this time, where a
 * medicine has several.
 */
export function doseDays(
  medicine: MedicineUseRow,
  rows: readonly DoseLogRow[],
  today: string,
  at?: string,
): DoseDay[] {
  const times = at === undefined ? (medicine.times ?? []) : [at];
  const mine = rows.filter(
    (row) =>
      row.medicine.id === medicine.id &&
      (at === undefined || row.doseAt.endsWith(`T${at}`)),
  );
  const started = medicine.started?.date;
  const ended = medicine.ended?.date;
  return daysTo(today).map((day) => {
    const logged = mine.filter((row) => row.doseAt.startsWith(day));
    const doses = Map.groupBy(logged, (row) => row.doseAt);
    const marks = [...doses.values()].map(markOf);
    if (logged.length === 0) {
      const off =
        times.length === 0 ||
        // Which days its rule has is the core's to say.
        medicine.days !== undefined ||
        (started !== undefined && day < started) ||
        (ended !== undefined && day > ended);
      return { day, rows: [], mark: off ? "none" : "not_logged" };
    }
    const mark =
      marks.find((one) => one === "skipped") ??
      marks.find((one) => one === "corrected") ??
      (marks.length < times.length ? "not_logged" : undefined) ??
      marks.find((one) => one === "not_logged") ??
      "taken";
    return { day, rows: logged, mark };
  });
}
