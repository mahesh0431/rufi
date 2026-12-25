// The kinds of record the AI can change, with the fewest fields each needs
// (PLAN.md §3.2, the M2.2 plan). A change sets only the fields it gives;
// the others stay unknown. One list, so the save, its receipt and the
// overview read every kind the same way.
import { Schema } from "effect";
import { daysWords } from "../timing/doses.ts";
import { dateProblem, shownDate } from "./dates.ts";

const Text = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));
const Short = Text(200).annotate({ identifier: "Text" });
const Long = Text(1_000).annotate({ identifier: "LongText" });
/** The longest words as written a Visit keeps: a discharge summary's pages. */
const AS_WRITTEN_MAX = 30_000;

/** A date as the user said it: the date the AI worked out, and their words. */
const DateSaid = Schema.Struct({
  date: Schema.String.check(
    Schema.makeFilter((text: string) => dateProblem(text)),
  ),
  words: Text(100),
}).annotate({ identifier: "DateSaid" });

/** A local time of day, 24 h: '08:00', '21:30'. */
const Time = Schema.String.check(
  Schema.makeFilter((text: string) =>
    /^([01]\d|2[0-3]):[0-5]\d$/.test(text)
      ? undefined
      : "Use HH:MM, a local time of day on the 24-hour clock: 08:00, 21:30.",
  ),
).annotate({ identifier: "Time" });

/** Which message of the user's a change rests on: a change's and a fix's source. */
export const Position = Schema.Int.check(Schema.isGreaterThan(0));

/** One of the person's tests: its id, or the ref of a test this save adds. */
export const TestRef = Schema.Union([
  Short,
  Schema.Struct({ ref: Short }),
]).annotate({ identifier: "TestRef" });

export interface Field {
  /** The column it is stored in. */
  column: string;
  /** Its word on a receipt. */
  shown: string;
  /** Its word on a receipt's card, when another; "": its value says it all. */
  card?: string;
  /** What the AI may give; null forgets it. */
  input: Schema.Codec<unknown, unknown>;
  /**
   * How it is stored: as given; a yes/no as 1/0; a date with its words in
   * `<column>_words`; a due date or 'next_visit'; a link to another record
   * in record_links; a number with its unit in
   * `<column>_unit`; one of the person's tests, by its id or the ref of a
   * test the same save adds, in its column; times of day as a JSON array,
   * sorted and each once.
   */
  type:
    | "value"
    | "boolean"
    | "date"
    | "due"
    | "links"
    | "amount"
    | "test"
    | "times";
  /** What the save tool's description says it takes, when its type doesn't say. */
  takes?: string;
  /** How a receipt says its stored value, when not as stored. */
  said?: (stored: unknown) => string;
  /** Where a date's words are kept, when not in `<column>_words`. */
  wordsColumn?: string;
  /** The AI must give it when adding, and can't forget it. */
  required?: true;
  /**
   * The field of an add that names an earlier record of the kind (an
   * amended result's replaces): when the add leaves this field out, it
   * takes the earlier record's value, before required is checked.
   */
  inheritsVia?: string;
  /** Always known in the record: "unknown" stands for not known. */
  notNull?: true;
}

/** A record's row as stored. */
export type Row = Record<string, unknown>;

export interface Kind {
  /** The name the AI uses. */
  name: string;
  table: string;
  /** Its word for a person, for one record. */
  noun: string;
  /** Fields by the name the AI uses. */
  fields: Record<string, Field>;
  /** What a receipt calls one, from its row. */
  label: (row: Row) => string;
  /** Fields the label already shows, so an added record's receipt doesn't say them twice. */
  inLabel: readonly string[];
  /** Set by Rufi, never the AI: the day the user said it. */
  asserted?: true;
  /**
   * The field get_records' from and to are compared with ("asserted" for
   * Rufi's own date); none for a kind with no date (a test).
   */
  dated?: string;
  /**
   * One per person, made with them, its id theirs: only changed, never
   * added, removed or restored (the profile).
   */
  single?: true;
  /** Never removed or restored: only added and changed (a test). */
  kept?: true;
}

const text = (column: string, shown = column): Field => ({
  column,
  shown,
  input: Short,
  type: "value",
});
const long = (column: string, shown = column): Field => ({
  column,
  shown,
  input: Long,
  type: "value",
});
const number = (column: string, shown: string): Field => ({
  column,
  shown,
  input: Schema.Finite,
  type: "value",
});
const choice = (
  column: string,
  values: readonly [string, ...string[]],
  shown = column,
): Field => ({ column, shown, input: Schema.Literals(values), type: "value" });
/** A status or certainty: its column always holds one, "unknown" at least. */
const state = (column: string, values: readonly [string, ...string[]]) => ({
  ...choice(column, values),
  notNull: true as const,
});
const date = (column: string, shown: string): Field => ({
  column,
  shown,
  input: DateSaid,
  type: "date",
});
/** A field whose value needs no word before it on a receipt's card. */
const plain = (field: Field): Field => ({ ...field, card: "" });
const required = (field: Field): Field => ({ ...field, required: true });

const join = (...parts: unknown[]) =>
  parts.filter((part) => typeof part === "string" && part !== "").join(" ");

/** A visit's name from its fields: its doctor and place, else its reason, else none. */
export function visitName(row: Row): string {
  const named = [row["doctor"], row["place"]]
    .filter((part) => typeof part === "string" && part !== "")
    .join(" · ");
  if (named !== "") return named;
  return typeof row["reason"] === "string" ? row["reason"] : "";
}

/** A visit's name on the person's own screen: without one, its words' start. */
function visitLabel(row: Row): string {
  const name = visitName(row);
  if (name !== "") return name;
  const written = row["as_written"];
  const words = (typeof written === "string" ? written : "")
    .replace(/[#*_>`]/g, "")
    .trim()
    .split("\n")[0];
  return words === undefined || words === "" ? "visit" : words.slice(0, 60);
}

/**
 * A Visit as a source names it: its doctor and place, and its date. To share,
 * never by its words: a visit told in the chat keeps the person's own.
 */
export function visitWords(row: Row, toShare = false): string {
  const date = row["date"];
  return [
    toShare ? visitName(row) : visitLabel(row),
    typeof date === "string" && shownDate(date),
  ]
    .filter((part) => typeof part === "string" && part !== "")
    .join(" · ");
}

const Link = Schema.Struct({
  kind: Schema.Literals([
    "test",
    "result",
    "medicine_use",
    "symptom",
    "condition",
    "allergy",
    "visit",
    "care_event",
    "follow_up",
  ]),
  id: Short,
});
export type RecordLink = typeof Link.Type;
const links = (shown: string): Field => ({
  column: "links",
  shown,
  input: Schema.Array(Link),
  type: "links",
});

export const KINDS: readonly Kind[] = [
  {
    name: "medicine_use",
    table: "medicine_uses",
    noun: "medicine use",
    fields: {
      name: required(text("name")),
      display_name: text("display_name", "display name"),
      strength: text("strength"),
      amount: plain(text("amount")),
      // As printed or said, whole; the timing beside it is Rufi AI's
      // reading of it with the person (docs/adr/0031).
      directions: plain(text("directions")),
      times: {
        column: "times",
        shown: "times",
        input: Schema.Array(Time).check(Schema.isMinLength(1)),
        type: "times",
      },
      days: {
        ...text("days"),
        takes:
          ' (calendar-day RFC 5545 rule: "FREQ=WEEKLY;BYDAY=SU", "FREQ=MONTHLY;BYMONTHDAY=1", "DTSTART;VALUE=DATE:20261101\\nRRULE:FREQ=DAILY;INTERVAL=2"; optional WKST, no COUNT/UNTIL or clock times — put course end in until; none: every day)',
        said: (stored) => daysWords(String(stored)) ?? String(stored),
      },
      route: plain(text("route")),
      purpose: { ...text("purpose"), card: "for" },
      status: state("status", [
        "current",
        "paused",
        "stopped",
        "completed",
        "unknown",
      ]),
      started: { ...date("started", "start"), card: "since" },
      until: date("until", "until"),
      ended: date("ended", "end"),
      remind: {
        column: "remind",
        shown: "reminders",
        input: Schema.Boolean,
        type: "boolean",
        notNull: true,
        said: (stored) => (stored === 1 ? "on" : "off"),
      },
    },
    label: (row) => join(row["name"], row["strength"]),
    inLabel: ["name", "strength"],
    dated: "started",
  },
  {
    name: "symptom",
    table: "symptoms",
    noun: "symptom",
    fields: {
      name: required(text("name")),
      status: state("status", ["ongoing", "resolved", "unknown"]),
      onset: { ...date("onset", "onset"), card: "since" },
      ended: { ...date("ended", "end"), card: "until" },
      severity: plain(text("severity")),
      location: plain(text("location")),
      intermittent: {
        column: "intermittent",
        shown: "comes and goes",
        input: Schema.Boolean,
        type: "boolean",
      },
      details: plain(long("details")),
    },
    label: (row) => join(row["name"]),
    inLabel: ["name"],
    dated: "onset",
  },
  {
    name: "condition",
    table: "conditions",
    noun: "condition",
    fields: {
      name: required(text("name")),
      certainty: state("certainty", ["suspected", "diagnosed", "unknown"]),
      status: state("status", ["ongoing", "resolved", "unknown"]),
      recognised: { ...date("recognised", "recognised"), card: "since" },
      resolved: date("resolved", "resolved"),
      details: plain(long("details")),
    },
    label: (row) => join(row["name"]),
    inLabel: ["name"],
    dated: "recognised",
  },
  {
    name: "allergy",
    table: "allergies",
    noun: "allergy",
    fields: {
      substance: required(text("substance")),
      reaction: plain(text("reaction")),
      status: state("status", ["active", "inactive", "unknown"]),
      certainty: state("certainty", ["confirmed", "suspected", "unknown"]),
      reacted: date("reacted", "reaction date"),
    },
    label: (row) => join(row["substance"]),
    inLabel: ["substance"],
    dated: "reacted",
    asserted: true,
  },
  {
    name: "result",
    table: "results",
    noun: "result",
    fields: {
      test: required(text("test_name", "test")),
      value: required(text("value_text", "value")),
      comparator: choice("comparator", ["<", "<=", ">", ">="]),
      number: number("value_number", "number"),
      second_number: number("second_number", "second number"),
      unit: text("unit"),
      range: text("reference_range", "range"),
      flag: text("flag_text", "flag"),
      context: plain(text("context_text", "context")),
      measured: {
        ...plain(date("measured_at", "measured")),
        wordsColumn: "measured_words",
      },
      replaces: text("replaces_id", "replaces"),
      // Which of the person's tests it is, and its numbers in the test's
      // unit: the AI's choice and the AI's numbers, never worked out from
      // the printed name or unit (docs/adr/0028).
      in_test: {
        column: "test_id",
        shown: "in test",
        input: TestRef,
        type: "test",
        required: true,
        inheritsVia: "replaces",
      },
      test_number: number("test_number", "in the test's unit"),
      test_second_number: number(
        "test_second_number",
        "second in the test's unit",
      ),
    },
    label: (row) => join(row["test_name"], row["value_text"], row["unit"]),
    // The printed value already shows its numbers.
    inLabel: ["test", "value", "unit", "number", "second_number"],
    dated: "measured",
  },
  {
    // A visit that happened, with the doctor's words as written; the
    // records saved from it cite it (docs/adr/0021).
    name: "visit",
    table: "visits",
    noun: "visit",
    fields: {
      status: state("status", ["planned", "completed", "cancelled"]),
      about: links("about"),
      setting: {
        ...plain(text("setting")),
        notNull: true,
      },
      date: plain(date("date", "date")),
      ended: date("ended", "discharged"),
      doctor: text("doctor"),
      place: text("place"),
      reason: plain(text("reason")),
      as_written: {
        column: "as_written",
        shown: "as written",
        card: "",
        input: Text(AS_WRITTEN_MAX),
        type: "value",
      },
    },
    label: visitLabel,
    inLabel: ["doctor", "place"],
    dated: "date",
  },
  {
    name: "care_event",
    table: "care_events",
    noun: "care event",
    fields: {
      type: required(plain(choice("type", ["procedure", "immunisation"]))),
      name: required(text("name")),
      status: state("status", ["planned", "done", "not_done", "unknown"]),
      date: plain(date("date", "date")),
      provider: plain(text("provider")),
      details: plain(long("details")),
    },
    label: (row) => join(row["name"]),
    inLabel: ["name"],
    dated: "date",
  },
  {
    name: "none_known",
    table: "none_known",
    noun: "statement",
    fields: {
      category: required(choice("category", ["allergies"])),
    },
    label: (row) =>
      `no known ${String(row["category"])}${typeof row["asserted"] === "string" ? ` (as of ${shownDate(row["asserted"])})` : ""}`,
    inLabel: ["category"],
    dated: "asserted",
    asserted: true,
  },
  {
    // The person's profile: their name and what their record is read with,
    // such as which lab range fits. Height is the person's own value, apart
    // from height measurements. Its table is a view: the name stays in
    // people, and a save puts it back there.
    name: "profile",
    table: "profile_rows",
    noun: "profile",
    fields: {
      name: required({
        column: "name",
        shown: "name",
        input: Schema.String.check(
          Schema.isTrimmed(),
          Schema.isMinLength(1),
          Schema.isMaxLength(200),
        ).annotate({ identifier: "Name" }),
        type: "value",
      }),
      birth_date: date("birth_date", "birth date"),
      sex_for_ranges: choice(
        "sex_for_ranges",
        ["female", "male"],
        "sex for lab ranges",
      ),
      blood_group: choice(
        "blood_group",
        ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"],
        "blood group",
      ),
      height: {
        column: "height",
        shown: "height",
        input: Schema.Struct({
          value: Schema.Finite.check(Schema.isGreaterThan(0)),
          unit: Schema.Literals(["cm", "in"]),
        }).annotate({ identifier: "Height" }),
        type: "amount",
      },
    },
    label: () => "your profile",
    inLabel: [],
    dated: "birth_date",
    single: true,
  },
  {
    // One of the person's tests, such as Creatinine: what their results
    // are shown under, whatever each lab printed. Its name, section and
    // unit are the AI's words; never removed (docs/adr/0028).
    name: "test",
    table: "tests",
    noun: "test",
    fields: {
      name: required(text("name")),
      category: required(plain(choice("category", ["lab", "measurement"]))),
      canonical_key: choice(
        "canonical_key",
        ["blood_pressure", "weight"],
        "device measure",
      ),
      section: plain(text("section")),
      unit: plain(text("unit")),
    },
    label: (row) => join(row["name"]),
    inLabel: ["name"],
    kept: true,
  },
  {
    name: "thread",
    table: "threads",
    noun: "health thread",
    fields: {
      name: required(text("name")),
      main_test: {
        column: "main_test_id",
        shown: "main test",
        card: "",
        input: TestRef,
        type: "test",
      },
      members: { ...links("members"), card: "with" },
    },
    label: (row) => join(row.name),
    inLabel: ["name"],
  },
  {
    name: "follow_up",
    table: "follow_ups",
    noun: "follow-up",
    fields: {
      title: required(text("title")),
      due: {
        column: "due_date",
        wordsColumn: "due_words",
        shown: "due",
        input: Schema.Union([DateSaid, Schema.Literal("next_visit")]),
        type: "due",
      },
      status: state("status", ["open", "done", "dropped"]),
      outcome: long("outcome"),
      about: links("about"),
    },
    label: (row) => join(row["title"]),
    inLabel: ["title"],
    dated: "due",
  },
];

/** The column a kind's records are dated by; none for a kind with no date. */
export const dateColumn = (kind: Kind) =>
  kind.dated === undefined
    ? undefined
    : (kind.fields[kind.dated]?.column ?? kind.dated);

/** The column a date field keeps the user's words in. */
export const wordsColumn = (field: Field) =>
  field.wordsColumn ?? `${field.column}_words`;

/** The column an amount keeps its unit in. */
export const unitColumn = (field: Field) => `${field.column}_unit`;

export const kindNamed = (name: string) =>
  KINDS.find((kind) => kind.name === name);

/** A field's value as its columns, as save_changes stores it. */
export function columnsOf(field: Field, value: unknown): Row {
  switch (field.type) {
    case "value":
      return { [field.column]: value };
    case "boolean":
      return { [field.column]: value === null ? null : value ? 1 : 0 };
    case "due": {
      const due = value as
        | { date: string; words: string }
        | "next_visit"
        | null;
      return due && due !== "next_visit"
        ? { due_kind: "date", due_date: due.date, due_words: due.words }
        : { due_kind: due ?? "none", due_date: null, due_words: null };
    }
    case "date": {
      const said = value as { date: string; words: string } | null;
      return {
        [field.column]: said?.date ?? null,
        [wordsColumn(field)]: said?.words ?? null,
      };
    }
    case "links":
      return { links: value ?? [] };
    case "amount": {
      const amount = value as { value: number; unit: string } | null;
      return {
        [field.column]: amount?.value ?? null,
        [unitColumn(field)]: amount?.unit ?? null,
      };
    }
    case "test":
      // A ref stays as given until the save writes the test it names.
      return { [field.column]: value };
    case "times":
      return {
        [field.column]:
          value === null
            ? null
            : JSON.stringify([...new Set(value as string[])].toSorted()),
      };
  }
}

/**
 * A value as literal Markdown text: on one line, and with every mark that
 * could format it, link it or hide it as HTML escaped.
 */
export const literal = (text: string) =>
  text.replace(/\s*\n\s*/g, " ").replace(/[\\`*_[\]<>~|&!#]/g, "\\$&");
