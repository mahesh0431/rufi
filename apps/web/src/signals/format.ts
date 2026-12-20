export const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const WEEKDAYS_SHORT = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

export const pad2 = (n: number) => String(n).padStart(2, "0");

export const plural = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;

/** Local calendar date 'YYYY-MM-DD' without UTC shift. */
export function localIsoDate(date: Date): string {
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Noon local Date for 'YYYY-MM-DD' so DST never shifts the day. */
export function parseLocalIso(iso: string): Date {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

export function shiftDays(iso: string, delta: number): string {
  const d = parseLocalIso(iso);
  d.setDate(d.getDate() + delta);
  return localIsoDate(d);
}

export function shiftMonth(ym: string, delta: number): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1, 12, 0, 0);
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}`;
}

export function formatDayShort(iso: string): string {
  const d = parseLocalIso(iso);
  return `${WEEKDAYS_SHORT[d.getDay()] ?? ""}, ${String(d.getDate())} ${MONTHS_SHORT[d.getMonth()] ?? ""}`;
}

export function formatRangeShort(startIso: string, endIso: string): string {
  const s = parseLocalIso(startIso);
  const e = parseLocalIso(endIso);
  const sMonth = MONTHS_SHORT[s.getMonth()] ?? "";
  const eMonth = MONTHS_SHORT[e.getMonth()] ?? "";
  if (s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()) {
    return `${sMonth} ${String(s.getDate())} – ${String(e.getDate())}`;
  }
  return `${sMonth} ${String(s.getDate())} – ${eMonth} ${String(e.getDate())}`;
}

export function formatMonthLong(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  return `${MONTHS_LONG[m - 1] ?? ""} ${String(y)}`;
}

export function formatInstantShort(iso: string | null | undefined): string {
  if (!iso) return "Not synced";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function formatSleep(minutes: number | null): string {
  if (minutes === null) return "—";
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return `${String(h)}h ${pad2(m)}m`;
}

export function formatWorkoutLabel(activity: string): string {
  return activity
    .split("_")
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

export function formatDurationMinutes(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${String(mins)}m`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${String(h)}h` : `${String(h)}h ${String(rem)}m`;
}

export function formatActiveMinutes(minutes: number): string {
  return formatDurationMinutes(minutes * 60);
}

export function avgOf(values: readonly (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return present.reduce((sum, v) => sum + v, 0) / present.length;
}
