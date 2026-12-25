// A record in words: its cells, what it is called, its chip in the chat box
// and where it opens. Every page that lists records says them the same way.
import type {
  MedicineUseRow,
  PageKind,
  RecordRow,
  ResultRow,
  ShownRow,
} from "@rufi/contracts/record";
import type { LinkProps } from "@tanstack/react-router";
import { printedDate } from "./dates.ts";
import type { BoxChip } from "./draft.ts";
import { visitTitle } from "./due.ts";
import { isPageKind, pageOf } from "./record-kinds.ts";

const NOUNS: Record<RecordRow["kind"], string> = {
  result: "Result",
  thread: "Health thread",
  test: "Test",
  medicine_use: "Medicine",
  visit: "Visit",
  condition: "Condition",
  allergy: "Allergy",
  symptom: "Symptom",
  care_event: "Care event",
  none_known: "Statement",
  follow_up: "Follow-up",
  profile: "Profile",
};

export const isBad = (row: ShownRow): row is Exclude<ShownRow, RecordRow> =>
  "problem" in row;

/** The first of a list that is a result that can be shown. */
export const firstResult = (rows: readonly ShownRow[]) =>
  rows.find((row): row is ResultRow => !isBad(row) && row.kind === "result");

export const join = (...parts: (string | undefined | false)[]) =>
  parts.filter((part) => typeof part === "string" && part !== "").join(" ");

/** A stored date at its own precision, with its time when it has one. */
export const dated = (when?: { date: string }) =>
  when === undefined ? undefined : printedDate(when.date);

/** From one date to another, as known. */
export const span = (from?: { date: string }, to?: { date: string }) =>
  from && to
    ? `${dated(from) ?? ""} to ${dated(to) ?? ""}`
    : from
      ? `since ${dated(from) ?? ""}`
      : to
        ? `until ${dated(to) ?? ""}`
        : undefined;

/** A medicine's dates. Without an end, only one taken now is "since" then. */
const courseDates = ({ status, started, until, ended }: MedicineUseRow) =>
  status === "current"
    ? span(started, ended ?? until)
    : ended || !started
      ? span(started, ended)
      : `started ${dated(started) ?? ""}`;

/**
 * When a medicine was taken: in words, and as days to draw, `from` one `to`
 * another, or until today with no `to`. No days when the record doesn't say:
 * one that was paused or stopped with no date for it is in words only.
 */
export function courseOf(row: MedicineUseRow): {
  note: string;
  from?: string;
  to?: string;
} {
  const { status, started, until, ended } = row;
  const current = status === "current";
  const to = ended ?? (current ? until : undefined);
  return {
    note: [(current ? !started : !ended) && STATUS[status], courseDates(row)]
      .filter(Boolean)
      .join(" · "),
    ...(started &&
      (current || to) && {
        from: started.date,
        ...(to && { to: to.date }),
      }),
  };
}

export const STATUS: Record<string, string> = {
  current: "Taking now",
  paused: "Paused",
  stopped: "Stopped",
  completed: "Completed",
  ongoing: "Ongoing",
  resolved: "Resolved",
  active: "Active",
  inactive: "Inactive",
  planned: "Planned",
  cancelled: "Cancelled",
  done: "Done",
  not_done: "Not done",
  open: "Open",
  dropped: "Dropped",
};

/** Where a visit was; empty when not known. */
const settingOf = (visit: { setting: string }) =>
  visit.setting === "unknown" ? "" : visit.setting;

interface Cells {
  /** What the row is, as its chip names it. */
  title: string;
  /** A result's name, shown apart from its value so values line up. */
  name?: string;
  value?: string;
  /** A word after the title. */
  note?: string;
  detail?: string;
  status?: string;
  date?: string;
}

/** A row's cells; `groupDate`: the group's date, not shown again on its rows. */
export function cellsOf(row: RecordRow, groupDate?: string): Cells {
  switch (row.kind) {
    case "result": {
      // Its own date (and time) only when its group's doesn't say it.
      const measured = row.measured?.date;
      return {
        title: join(row.test, row.value, row.unit),
        name: row.test,
        value: join(row.value, row.unit),
        ...(row.replaces !== undefined && { note: "amended" }),
        ...(row.range !== undefined && { detail: row.range }),
        status: [row.flag, row.context].filter(Boolean).join(" · "),
        // Only a date that differs from its group's; on its group's day,
        // only its time.
        ...(measured !== undefined &&
          measured !== groupDate && {
            date: measured.startsWith(`${groupDate ?? ""}T`)
              ? measured.slice(11)
              : dated(row.measured),
          }),
      };
    }
    case "thread":
      return { title: row.name, detail: "" };
    case "test":
      return {
        title: row.name,
        detail: [row.section, row.unit].filter(Boolean).join(" · "),
      };
    case "medicine_use":
      return {
        title: join(row.display_name ?? row.name, row.strength),
        detail: [row.amount, row.directions, row.times?.join(", ")]
          .filter(Boolean)
          .join(" · "),
        status: STATUS[row.status] ?? "",
        date: courseDates(row) ?? "",
      };
    case "visit":
      return {
        title: visitTitle(row),
        detail: [
          row.reason,
          row.cited !== undefined &&
            `${String(row.cited)} ${row.cited === 1 ? "record" : "records"} from it`,
        ]
          .filter(Boolean)
          .join(" · "),
        status:
          row.status === "completed"
            ? settingOf(row)
            : (STATUS[row.status] ?? ""),
        date: row.ended
          ? `${dated(row.date) ?? "?"} to ${dated(row.ended) ?? ""}`
          : (dated(row.date) ?? ""),
      };
    case "symptom":
      return {
        title: row.name,
        detail: [row.severity, row.location].filter(Boolean).join(" · "),
        status: STATUS[row.status] ?? "",
        date: span(row.onset, row.ended) ?? "",
      };
    case "condition":
      return {
        title: row.name,
        detail: row.certainty === "unknown" ? "" : row.certainty,
        status: STATUS[row.status] ?? "",
        date: dated(row.recognised) ?? "",
      };
    case "allergy":
      return {
        title: row.substance,
        detail: row.reaction ?? "",
        status: STATUS[row.status] ?? "",
        date: dated(row.reacted) ?? "",
      };
    case "care_event":
      return {
        title: row.name,
        detail: [row.type, row.provider].filter(Boolean).join(" · "),
        status: STATUS[row.status] ?? "",
        date: dated(row.date) ?? "",
      };
    case "none_known":
      return {
        title: "No known allergies",
        date:
          row.asserted === undefined
            ? ""
            : `as of ${printedDate(row.asserted)}`,
      };
    case "profile":
      return {
        title: "Your profile",
        detail: [
          dated(row.birth_date),
          row.sex_for_ranges === undefined
            ? undefined
            : row.sex_for_ranges === "female"
              ? "Female"
              : "Male",
          row.blood_group?.replace("-", "−"),
          row.height && `${String(row.height.value)} ${row.height.unit}`,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    case "follow_up":
      return {
        title: row.title,
        status: STATUS[row.status] ?? "",
        date:
          row.due === undefined
            ? ""
            : row.due === "next_visit"
              ? "at the next visit"
              : (dated(row.due) ?? ""),
      };
  }
}

/** A row's quiet line, and its fact on the right. */
export function wordsOf(row: RecordRow): {
  title: string;
  sub: string;
  fact: string | undefined;
} {
  const some = (...parts: (string | undefined | false)[]) =>
    parts.filter((part) => typeof part === "string" && part !== "").join(" · ");
  const { title } = cellsOf(row);
  switch (row.kind) {
    case "visit":
      return {
        title: row.reason ?? visitTitle(row),
        sub: row.reason === undefined ? settingOf(row) : visitTitle(row),
        fact: dated(row.date),
      };
    case "condition":
      return {
        title,
        sub: some(row.certainty !== "unknown" && row.certainty, row.details),
        fact: dated(row.recognised),
      };
    case "symptom":
      return {
        title,
        sub: some(
          row.location,
          row.severity,
          row.intermittent === true && "comes and goes",
        ),
        fact: span(row.onset, row.ended),
      };
    case "allergy":
      return {
        title,
        sub: row.reaction ?? "",
        fact: row.certainty === "unknown" ? undefined : row.certainty,
      };
    case "care_event":
      return {
        title,
        sub: some(row.type, row.provider),
        fact: dated(row.date),
      };
    case "follow_up":
    case "medicine_use":
    case "none_known":
    case "profile":
    case "result":
    case "test":
    case "thread":
      return { title, sub: "", fact: cellsOf(row).date };
  }
}

/** What a row is called: a result by its category. */
export const nounOf = (row: RecordRow) =>
  row.kind === "result"
    ? row.category === "measurement"
      ? "Measurement"
      : "Lab result"
    : NOUNS[row.kind];

/** What a kind of record is called: "Visit". */
export const nounNamed = (kind: string) =>
  Object.hasOwn(NOUNS, kind) ? NOUNS[kind as RecordRow["kind"]] : "Record";

/** A row as a chip in the chat box. */
export const chipOf = (row: RecordRow): BoxChip => ({
  pointer: { type: "record", kind: row.kind, id: row.id },
  label: cellsOf(row).title,
  detail: `${nounOf(row)} in your health record`,
});

/** Where a record opens, by its kind and id; none: it has no page. */
export function linkTo(
  personId: string,
  kind: string,
  id: string,
): LinkProps | undefined {
  const params = { personId };
  switch (kind) {
    case "visit":
      return {
        to: "/people/$personId/visits/$visitId",
        params: { personId, visitId: id },
      };
    case "test":
      return {
        to: "/people/$personId/tests/$testId",
        params: { personId, testId: id },
      };
    case "thread":
      return {
        to: "/people/$personId/threads/$threadId",
        params: { personId, threadId: id },
      };
    case "follow_up":
      return {
        to: "/people/$personId/follow-ups",
        params,
        search: { open: id },
      };
    case "result":
    case "none_known":
      return openOn(personId, kind === "result" ? "result" : "allergy", id);
    default:
      return isPageKind(kind) ? openOn(personId, kind, id) : undefined;
  }
}

const openOn = (
  personId: string,
  kind: PageKind | "result",
  id: string,
): LinkProps => ({
  to: "/people/$personId/record/$kind",
  params: { personId, kind },
  search: { open: id },
});

/** Where a row opens: a result on the page of its category. */
export const linkOf = (personId: string, row: RecordRow) =>
  row.kind === "result"
    ? openOn(personId, pageOf(row) ?? "lab_result", row.id)
    : linkTo(personId, row.kind, row.id);
