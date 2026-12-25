// When a follow-up is due, in plain words.
import type {
  FollowUpRow,
  FollowUps,
  Overview,
  VisitRow,
} from "@rufi/contracts/record";
import { printedDate } from "./dates.ts";

/** The local day of `at`, as stored dates write it: "2026-10-11". */
function dayOf(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/**
 * A due as people read it, at its precision, with today and tomorrow as
 * words: "Sep 2026", "today at 16:00", "tomorrow", "3 Dec 2026".
 */
export function dueDate(date: string, now: Date): string {
  const time = /T(\d{2}:\d{2})$/.exec(date)?.[1];
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = date.slice(0, 10);
  const named =
    day === dayOf(now)
      ? "today"
      : day === dayOf(tomorrow)
        ? "tomorrow"
        : printedDate(day);
  return time === undefined ? named : `${named} at ${time}`;
}

/**
 * When a follow-up is due, from where it stands at the local time `now`:
 * "Overdue · was due Sep 2026", "Due this month", "Due today at 16:00",
 * "Due tomorrow", "Due 3 Nov 2026". A rough date stays rough.
 */
export function whenDue(
  group: FollowUps["groups"][number]["group"],
  due: FollowUpRow["due"],
  now: Date,
): string {
  if (due === "next_visit") return "At the next visit";
  if (due === undefined) return "No date";
  const date = due.date;
  switch (group) {
    case "overdue":
      return `Overdue · was due ${dueDate(date, now)}`;
    case "due":
      if (date.length === 4) return "Due this year";
      if (date.length === 7) return "Due this month";
      return `Due ${dueDate(date, now)}`;
    case "done":
    case "dropped":
      return `Was due ${dueDate(date, now)}`;
    // Not due yet. A date can't stand at the next visit or at no date.
    case "coming_up":
    case "later":
    case "next_visit":
    case "no_date":
      return date.length === 4 ? `Due in ${date}` : `Due ${dueDate(date, now)}`;
  }
}

export const visitTitle = (row: VisitRow) =>
  [row.doctor, row.place].filter(Boolean).join(" · ") || row.reason || "Visit";

/** The same chronological list for Today and its morning widget. */
export function upcoming(needs: Overview["needsYou"] | undefined) {
  const rows = [
    ...(needs?.visits ?? []),
    ...(needs?.followUps ?? []).filter((need) => need.state === "coming_up"),
  ];
  const date = (row: (typeof rows)[number]) =>
    "followUp" in row
      ? typeof row.followUp.due === "object"
        ? row.followUp.due.date
        : ""
      : (row.date?.date ?? "");
  return rows.sort((a, b) => date(a).localeCompare(date(b)));
}
