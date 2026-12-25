// What the record's screens get from Rufi's local API: Overview, a page per
// kind (Lab results by test), a test's page, and a row with its sources and
// history. Rows carry their fields by the names save_changes uses, as
// stored.
import { Schema } from "effect";

/** A date at the precision known: YYYY, YYYY-MM, YYYY-MM-DD or YYYY-MM-DDTHH:MM. */
export const RecordDate = Schema.String.check(
  Schema.isPattern(/^\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2})?)?)?$/),
);

/** A date with the words it was said or printed in. */
const Dated = Schema.Struct({
  date: RecordDate,
  words: Schema.optionalKey(Schema.String),
});

const Text = Schema.optionalKey(Schema.String);
const When = Schema.optionalKey(Dated);
const Id = Schema.String;

/** A result is a lab result or a measurement; each has its own page. */
export const ResultCategory = Schema.Literals(["lab", "measurement"]);
export type ResultCategory = typeof ResultCategory.Type;

export const ResultRow = Schema.Struct({
  kind: Schema.Literal("result"),
  id: Id,
  test: Schema.String,
  value: Schema.String,
  category: ResultCategory,
  ref_low: Schema.optionalKey(Schema.Number),
  ref_high: Schema.optionalKey(Schema.Number),
  document: Text,
  comparator: Text,
  number: Schema.optionalKey(Schema.Number),
  second_number: Schema.optionalKey(Schema.Number),
  unit: Text,
  range: Text,
  flag: Text,
  context: Text,
  measured: When,
  /** The result this amended one replaces. */
  replaces: Text,
  /** The person's test it is in. */
  in_test: Id,
  /** Its numbers in its test's unit, when the AI could give them. */
  test_number: Schema.optionalKey(Schema.Number),
  test_second_number: Schema.optionalKey(Schema.Number),
});
export type ResultRow = typeof ResultRow.Type;

/** One of the person's tests: its name, section and unit, in the AI's words. */
export const TestRow = Schema.Struct({
  kind: Schema.Literal("test"),
  id: Id,
  name: Schema.String,
  category: Schema.optionalKey(ResultCategory),
  canonical_key: Schema.optionalKey(
    Schema.Literals(["blood_pressure", "weight"]),
  ),
  section: Text,
  unit: Text,
});
export type TestRow = typeof TestRow.Type;

export const MedicineUseRow = Schema.Struct({
  kind: Schema.Literal("medicine_use"),
  id: Id,
  name: Schema.String,
  display_name: Text,
  strength: Text,
  amount: Text,
  /** How to take it, as printed or said. */
  directions: Text,
  /** Local times of day, 'HH:MM', earliest first. */
  times: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Which days, an RFC 5545 rule as saved; none: every day. */
  days: Text,
  /** The days in plain words, when Rufi can say the rule fully. */
  days_words: Text,
  route: Text,
  purpose: Text,
  status: Schema.Literals([
    "current",
    "paused",
    "stopped",
    "completed",
    "unknown",
  ]),
  started: When,
  /** The last dose of a course. */
  until: When,
  ended: When,
  /** A Mac notice at its times. */
  remind: Schema.Boolean,
});
export type MedicineUseRow = typeof MedicineUseRow.Type;

/** A visit that happened, with the doctor's words as written. */
const RecordLink = Schema.Struct({ kind: Schema.String, id: Id });
export const VisitRow = Schema.Struct({
  kind: Schema.Literal("visit"),
  id: Id,
  status: Schema.Literals(["planned", "completed", "cancelled"]),
  links: Schema.optionalKey(Schema.Array(RecordLink)),
  setting: Schema.String,
  /** When it happened; a hospital stay's admission. */
  date: When,
  /** A hospital stay's discharge. */
  ended: When,
  doctor: Text,
  place: Text,
  reason: Text,
  /** The doctor's words as written, in Markdown. */
  as_written: Text,
  /** On the Visits page: how many current records cite it now. */
  cited: Schema.optionalKey(Schema.Int),
});
export type VisitRow = typeof VisitRow.Type;

export const SymptomRow = Schema.Struct({
  kind: Schema.Literal("symptom"),
  id: Id,
  name: Schema.String,
  status: Schema.Literals(["ongoing", "resolved", "unknown"]),
  onset: When,
  ended: When,
  severity: Text,
  location: Text,
  intermittent: Schema.optionalKey(Schema.Boolean),
  details: Text,
});

export const ConditionRow = Schema.Struct({
  kind: Schema.Literal("condition"),
  id: Id,
  name: Schema.String,
  certainty: Schema.Literals(["suspected", "diagnosed", "unknown"]),
  status: Schema.Literals(["ongoing", "resolved", "unknown"]),
  recognised: When,
  resolved: When,
  details: Text,
});

export const AllergyRow = Schema.Struct({
  kind: Schema.Literal("allergy"),
  id: Id,
  substance: Schema.String,
  reaction: Text,
  status: Schema.Literals(["active", "inactive", "unknown"]),
  certainty: Schema.Literals(["confirmed", "suspected", "unknown"]),
  reacted: When,
  /** The day the user said it. */
  asserted: Schema.optionalKey(RecordDate),
});

export const CareEventRow = Schema.Struct({
  kind: Schema.Literal("care_event"),
  id: Id,
  type: Schema.Literals(["procedure", "immunisation"]),
  name: Schema.String,
  status: Schema.Literals(["planned", "done", "not_done", "unknown"]),
  date: When,
  provider: Text,
  details: Text,
});

export const NoneKnownRow = Schema.Struct({
  kind: Schema.Literal("none_known"),
  id: Id,
  category: Schema.Literal("allergies"),
  asserted: Schema.optionalKey(RecordDate),
});

export const FollowUpRow = Schema.Struct({
  kind: Schema.Literal("follow_up"),
  id: Id,
  title: Schema.String,
  due: Schema.optionalKey(Schema.Union([Dated, Schema.Literal("next_visit")])),
  status: Schema.Literals(["open", "done", "dropped"]),
  outcome: Text,
  about: Schema.optionalKey(RecordLink),
  links: Schema.optionalKey(Schema.Array(RecordLink)),
});
export type FollowUpRow = typeof FollowUpRow.Type;

/** The person's profile: shown where a visit or a page it rests on lists it. */
export const ProfileRow = Schema.Struct({
  kind: Schema.Literal("profile"),
  id: Id,
  birth_date: When,
  sex_for_ranges: Schema.optionalKey(Schema.Literals(["female", "male"])),
  blood_group: Text,
  height: Schema.optionalKey(
    Schema.Struct({ value: Schema.Number, unit: Schema.String }),
  ),
});

/** A stored row that doesn't fit its shape: shown as "can't show this row". */
export const BadRow = Schema.Struct({
  kind: Schema.String,
  id: Id,
  problem: Schema.String,
});
export type BadRow = typeof BadRow.Type;

export const ThreadRow = Schema.Struct({
  kind: Schema.Literal("thread"),
  id: Id,
  name: Schema.String,
  main_test: Text,
  members: Schema.Array(RecordLink),
});
export type ThreadRow = typeof ThreadRow.Type;
/** One stored record, as the screens show it. */
export const RecordRow = Schema.Union([
  ResultRow,
  TestRow,
  MedicineUseRow,
  VisitRow,
  SymptomRow,
  ConditionRow,
  AllergyRow,
  CareEventRow,
  NoneKnownRow,
  FollowUpRow,
  ProfileRow,
  ThreadRow,
]);
export type RecordRow = typeof RecordRow.Type;

export const ShownRow = Schema.Union([RecordRow, BadRow]);
export type ShownRow = typeof ShownRow.Type;

/**
 * The record's pages: one per kind, but results have two, Lab results and
 * Measurements, by their category; "none known" shows with allergies.
 */
export const PageKind = Schema.Literals([
  "lab_result",
  "measurement",
  "medicine_use",
  "visit",
  "condition",
  "allergy",
  "symptom",
  "care_event",
]);
export type PageKind = typeof PageKind.Type;

/**
 * A group on a page: on Lab results, a report (its lab results) or a day of
 * lab results typed in the chat; on Measurements, the day they were taken;
 * a day can be a month or year, at the precision known. On other pages,
 * one row.
 */
export const RecordGroup = Schema.Struct({
  id: Schema.String,
  type: Schema.Literals(["report", "chat", "day", "row"]),
  /** The group's date; none for an undated group. */
  date: Schema.optionalKey(Schema.String),
  /** A report's lab or clinic, as printed. */
  issuer: Schema.optionalKey(Schema.String),
  rows: Schema.Array(ShownRow),
});
export type RecordGroup = typeof RecordGroup.Type;

/** A page of a kind's groups, newest first; `next` reads on. */
export const RecordPage = Schema.Struct({
  groups: Schema.Array(RecordGroup),
  next: Schema.NullOr(Schema.String),
  /**
   * On a results page, a row's small trend, by the row's id: the latest
   * values of its test's line up to it, oldest first, a few at most, each
   * with a date and a number in the test's unit. Only for a row with two or
   * more.
   */
  trends: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Array(ResultRow)),
  ),
});
export type RecordPage = typeof RecordPage.Type;

/** A test on Lab results: its latest current lab result, and how many there are. */
export const LabTest = Schema.Struct({
  test: ShownRow,
  latest: ShownRow,
  count: Schema.Int,
});
export type LabTest = typeof LabTest.Type;
/** A value on a test's page: a result, and the report it was printed in. */
export const TestValue = Schema.Struct({
  row: ShownRow,
  /** Its report, with the lab or clinic as printed; null: not from a report. */
  report: Schema.NullOr(
    Schema.Struct({ issuer: Schema.optionalKey(Schema.String) }),
  ),
});
export type TestValue = typeof TestValue.Type;
/**
 * One value on a test's line (line.ts), as both screens draw it: where it
 * goes (its numbers in the test's unit, its date) and what a chart says of
 * it (its label and its date as kept).
 */
export const LineValue = Schema.Struct({
  /** As printed, or the comparator with the test's numbers ("<0.5"). */
  value: Schema.String,
  /** In the test's unit. */
  number: Schema.Number,
  /** A two-value result's second number (blood pressure), in the test's unit. */
  second_number: Schema.optionalKey(Schema.Number),
  /** The lab's flag, as printed. */
  flag: Text,
  /** As printed, with its printed unit and its lab. */
  range: Text,
  measured: Dated,
});
export type LineValue = typeof LineValue.Type;
/**
 * A test's page: the test, and its current values newest first, by sample
 * date, then the undated ones, the later saved first; and its line, oldest
 * first.
 */
export const TestPage = Schema.Struct({
  test: ShownRow,
  values: Schema.Array(TestValue),
  line: Schema.Array(LineValue),
});
export type TestPage = typeof TestPage.Type;
/** A blood pressure or weight a device took at home. */
export const VitalReading = Schema.Struct({
  id: Schema.String,
  /** When, in the local time of the reading: YYYY-MM-DDTHH:MM. */
  at: Schema.String,
  value: Schema.Number,
  second: Schema.optionalKey(Schema.Number),
  /** The device or app, as it names itself. */
  device: Schema.optionalKey(Schema.String),
});
export type VitalReading = typeof VitalReading.Type;
/**
 * Vitals: each of the person's body measurements once, with the values in
 * their record (as a test's page has them) and the ones taken at home, both
 * newest first. Blood pressure and weight come first.
 */
export const Vitals = Schema.Struct({
  vitals: Schema.Array(
    Schema.Struct({
      /** `blood_pressure`, `weight`, or its test's id. */
      key: Schema.String,
      name: Schema.String,
      unit: Schema.optionalKey(Schema.String),
      /** None when only devices took it. */
      test: Schema.optionalKey(ShownRow),
      values: Schema.optionalKey(Schema.Array(TestValue)),
      line: Schema.optionalKey(Schema.Array(LineValue)),
      home: Schema.Array(VitalReading),
    }),
  ),
});
export type Vitals = typeof Vitals.Type;
/**
 * A thread at a glance: its main test's latest value and line, its
 * conditions, the medicines taken now and what comes next.
 */
const threadSummary = {
  thread: ShownRow,
  main: Schema.optionalKey(
    Schema.Struct({
      test: ShownRow,
      latest: Schema.NullOr(ShownRow),
      line: Schema.Array(LineValue),
    }),
  ),
  conditions: Schema.Array(ShownRow),
  medicines: Schema.Array(ShownRow),
  /** The planned visit or open follow-up. */
  next: Schema.optionalKey(ShownRow),
};
export const ThreadSummary = Schema.Struct(threadSummary);
export type ThreadSummary = typeof ThreadSummary.Type;
export const Threads = Schema.Struct({ threads: Schema.Array(ThreadSummary) });
/** A thread's page: its tests, and every other record in it, newest first. */
export const ThreadPage = Schema.Struct({
  ...threadSummary,
  tests: Schema.Array(LabTest),
  records: Schema.Array(ShownRow),
});
export type ThreadPage = typeof ThreadPage.Type;
/**
 * Lab results: each of the person's tests that has a current lab result,
 * by section in name order, no section last; a section's tests by name.
 * Its latest is the newest by sample date, undated only when none is dated.
 */
export const LabResults = Schema.Struct({
  sections: Schema.Array(
    Schema.Struct({
      /** In the AI's words; none for tests with no section. */
      section: Schema.NullOr(Schema.String),
      tests: Schema.Array(LabTest),
    }),
  ),
  /** Full pages for the catalog, only with include=values. */
  pages: Schema.optionalKey(Schema.Array(TestPage)),
  /** A test's small trend, by its latest's id, as on a results page. */
  trends: Schema.Record(Schema.String, Schema.Array(ResultRow)),
});
export type LabResults = typeof LabResults.Type;
/** Where a record came from. */
export const RecordSource = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("document"),
    document: Id,
    page: Schema.Int,
    quote: Text,
    bbox: Schema.optionalKey(Schema.Array(Schema.Number)),
    file: Schema.String,
    /** The document was deleted: its name and page stay, nothing to open. */
    deleted: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("message"),
    quote: Text,
    entry: Id,
    /** The user's own words. */
    text: Schema.String,
    at: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("visit"),
    visit: Id,
    /** Its doctor, place and date: "Dr A. Fictional · Lakeview Family Clinic · 20 Aug 2026". */
    label: Schema.String,
    /** The visit was removed: its name stays, nothing to open. */
    removed: Schema.Boolean,
  }),
]);
export type RecordSource = typeof RecordSource.Type;

/** One field a change changed: its value before and after (absent: not known). */
const FieldChange = Schema.Struct({
  field: Schema.String,
  before: Schema.optionalKey(Schema.Unknown),
  after: Schema.optionalKey(Schema.Unknown),
});

/** One change a save made to this record, in the order of saves. */
export const RecordChange = Schema.Struct({
  /** The save; its receipt in the chat has the same id. */
  save: Id,
  at: Schema.String,
  action: Schema.Literals([
    "add",
    "change",
    "remove",
    "restore",
    "link",
    "unlink",
  ]),
  /** For a change: only what changed. */
  fields: Schema.Array(FieldChange),
  /** The save rested on a message of the user's. */
  fromMessage: Schema.Boolean,
  /** The save rested on a visit. */
  fromVisit: Schema.Boolean,
});
export type RecordChange = typeof RecordChange.Type;

/** A row opened: its sources, its history and, for a result, its versions. */
export const RecordDetail = Schema.Struct({
  row: ShownRow,
  removed: Schema.Boolean,
  sources: Schema.Array(RecordSource),
  history: Schema.Array(RecordChange),
  linked: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ kind: Schema.String, id: Id, label: Schema.String }),
    ),
  ),
  /** The earlier result this amended one replaces. */
  replaces: Schema.optionalKey(ShownRow),
  /** The amended result that replaces this one. */
  replacedBy: Schema.optionalKey(ShownRow),
  /** For a result: when it entered Rufi. */
  entered: Schema.optionalKey(Schema.String),
  /** For a visit: the current records that cite it now, From this visit. */
  fromVisit: Schema.optionalKey(Schema.Array(ShownRow)),
});
export type RecordDetail = typeof RecordDetail.Type;

/** A page's tile on Overview: what it counts, worked out from the record. */
export const Tile = Schema.Struct({
  kind: PageKind,
  /** Current records on the page; on Lab results, its tests. */
  count: Schema.Int,
  /**
   * Those that apply now: medicines taken now, conditions ongoing, allergies
   * active; absent for the other kinds.
   */
  now: Schema.optionalKey(Schema.Int),
  /** Names of those that apply now, or of the latest, a few at most. */
  names: Schema.Array(Schema.String),
  /** The latest group: a report, a day of results, or a row. */
  latest: Schema.optionalKey(
    Schema.Struct({
      label: Schema.String,
      date: Schema.optionalKey(Schema.String),
      /** A results group's count, and how many carry a lab's flag. */
      results: Schema.optionalKey(Schema.Int),
      flagged: Schema.optionalKey(Schema.Int),
    }),
  ),
  /** Allergies: the day "none known" was said, when it is current. */
  noneKnown: Schema.optionalKey(Schema.String),
});
export type Tile = typeof Tile.Type;

/**
 * A document waiting for you: read with results not saved, or read with
 * pages that couldn't be read.
 */
export const WaitingDocument = Schema.Struct({
  id: Id,
  name: Schema.String,
  state: Schema.Literals(["to_save", "unread_pages"]),
  results: Schema.Int,
  toCheck: Schema.Int,
});
export type WaitingDocument = typeof WaitingDocument.Type;

/** One of the latest saves, with its receipt. */
export const RecentChange = Schema.Struct({
  id: Id,
  at: Schema.String,
  receipt: Schema.String,
});
export type RecentChange = typeof RecentChange.Type;

/**
 * Where an open follow-up stands now, by the core's due rules
 * (docs/help/follow-ups.md): coming up is due in the next 30 days.
 */
export const DueClass = Schema.Literals([
  "overdue",
  "due",
  "coming_up",
  "later",
  "next_visit",
  "no_date",
]);
export type DueClass = typeof DueClass.Type;

/** An open follow-up that needs the person: overdue, due now or coming up. */
export const FollowUpNeed = Schema.Struct({
  state: Schema.Literals(["overdue", "due", "coming_up"]),
  followUp: FollowUpRow,
});
export type FollowUpNeed = typeof FollowUpNeed.Type;

/** A person's Overview: what needs them, their record as tiles, the latest saves. */
export const Overview = Schema.Struct({
  person: Schema.String,
  needsYou: Schema.Struct({
    documents: Schema.Array(WaitingDocument),
    /** Overdue first, then due now, then coming up. */
    visits: Schema.optionalKey(Schema.Array(VisitRow)),
    followUps: Schema.Array(FollowUpNeed),
  }),
  tiles: Schema.Array(Tile),
  recent: Schema.Array(RecentChange),
  /** How many follow-ups are open. */
  openFollowUps: Schema.Int,
});
export type Overview = typeof Overview.Type;

/**
 * The person's follow-ups in the Follow-ups page's groups, in its order:
 * the open ones by where they stand, then done, then dropped. A group with
 * no follow-up is left out.
 */
export const FollowUps = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({
      group: Schema.Union([DueClass, Schema.Literals(["done", "dropped"])]),
      rows: Schema.Array(ShownRow),
    }),
  ),
});
export type FollowUps = typeof FollowUps.Type;

/** A dose: its local date and time, 'YYYY-MM-DDTHH:MM'. */
const DoseAt = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
);
/** A moment in UTC, ISO 8601 with seconds: '2026-11-02T15:32:00.000Z'. */
const Instant = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/),
);

/** What the person said happened to a dose; cleared is an undo. */
export const DoseState = Schema.Literals(["taken", "skipped", "cleared"]);
export type DoseState = typeof DoseState.Type;

/**
 * A dose log, as the device it was made on sends it (docs/adr/0033). The
 * id is made there and kept across a retry: the same log again is taken
 * once. `takenAt`, only with taken: when it was taken, when said.
 */
export const LogDose = Schema.Struct({
  id: Schema.String.check(
    Schema.isTrimmed(),
    Schema.isMinLength(1),
    Schema.isMaxLength(200),
  ),
  medicineUseId: Schema.String,
  doseAt: DoseAt,
  state: DoseState,
  loggedAt: Instant,
  takenAt: Schema.optionalKey(Instant),
});
export type LogDose = typeof LogDose.Type;

/**
 * Who logged a dose, as stored: 'mac' (Rufi's screens on the Mac),
 * 'rufi_ai', or 'app:<paired app id>'.
 */
const LoggedBy = Schema.String;

/** One row of the dose log, as it came, with the medicine it is for. */
export const DoseLogRow = Schema.Struct({
  id: Schema.String,
  /** The medicine as it is now: also a stopped or removed one. */
  medicine: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    display_name: Text,
    strength: Text,
  }),
  doseAt: DoseAt,
  state: DoseState,
  takenAt: Schema.optionalKey(Instant),
  loggedAt: Instant,
  /** When Rufi stored it: later than loggedAt when it waited on a phone. */
  receivedAt: Schema.String,
  by: LoggedBy,
});
export type DoseLogRow = typeof DoseLogRow.Type;

/** The dose log's rows on some days, by dose, then in the order logged. */
export const Doses = Schema.Struct({ doses: Schema.Array(DoseLogRow) });
export type Doses = typeof Doses.Type;

/** What a medicine reminder shows: the time, how many, or which ones. */
export const ReminderShow = Schema.Literals(["time", "count", "names"]);
export type ReminderShow = typeof ReminderShow.Type;
/** Where a person's medicine reminders ring. */
export const ReminderRing = Schema.Literals(["iphone", "mac", "both"]);
export type ReminderRing = typeof ReminderRing.Type;

/**
 * A person's reminder setting, as it applies now: `ring` is the Mac while
 * no iPhone is paired for them, whatever was chosen; `iphones` are theirs.
 */
export const Reminders = Schema.Struct({
  show: ReminderShow,
  ring: ReminderRing,
  iphones: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String }),
  ),
});
export type Reminders = typeof Reminders.Type;

/** A change to a person's reminder setting: both choices, as picked. */
export const SaveReminders = Schema.Struct({
  show: ReminderShow,
  ring: ReminderRing,
});
export type SaveReminders = typeof SaveReminders.Type;

/**
 * A person's reminder plan: the doses with reminders on for the calendar
 * days a paired app asked for, in its own calendar, grouped by local time
 * ('YYYY-MM-DDTHH:MM'), then the first time after those days any of them is
 * due. `logged`: the medicines whose dose at that time is already taken or
 * skipped. The app rings what is left, where `ring` says.
 */
export const ReminderPlan = Schema.Struct({
  show: ReminderShow,
  ring: ReminderRing,
  doses: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      medicines: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          strength: Schema.optionalKey(Schema.String),
          amount: Schema.optionalKey(Schema.String),
        }),
      ),
      logged: Schema.Array(Schema.String),
    }),
  ),
});
export type ReminderPlan = typeof ReminderPlan.Type;

/** One dose of a day: its time and medicine, and its latest log. */
const DayDose = Schema.Struct({
  at: Schema.String,
  past: Schema.Boolean,
  medicine: MedicineUseRow,
  logged: Schema.optionalKey(
    Schema.Struct({
      state: Schema.Literals(["taken", "skipped"]),
      takenAt: Schema.optionalKey(Instant),
      loggedAt: Instant,
      by: LoggedBy,
    }),
  ),
});

/**
 * Today on the Medicines page: each current medicine's doses on the Mac's
 * local day, by time, then name. A past dose is only earlier today. A
 * dose's `logged` is its latest log, taken or skipped; with none, or an
 * undo last, it is not logged. `upcoming`: a dose of one of them falls
 * after today. `zone`: the Mac's time zone, which says when `day` ends.
 * `tomorrow`: the next day's doses, for the iPhone to show from midnight
 * before it reads again.
 */
export const Today = Schema.Struct({
  day: RecordDate,
  zone: Schema.String,
  doses: Schema.Array(DayDose),
  upcoming: Schema.Boolean,
  tomorrow: Schema.optionalKey(
    Schema.Struct({ day: RecordDate, doses: Schema.Array(DayDose) }),
  ),
});
export type Today = typeof Today.Type;

/**
 * The person's profile: their name, never empty, and the few facts their
 * record is read with, each null until given. A birth date is at the
 * precision given, with its words; a height is a number and its unit.
 */
export const BirthDate = Schema.Struct({
  date: RecordDate,
  words: Schema.String,
});
export const SexForRanges = Schema.Literals(["female", "male"]);
export const ProfileValues = Schema.Struct({
  name: Schema.String.check(
    Schema.isTrimmed(),
    Schema.isMinLength(1),
    Schema.isMaxLength(200),
  ),
  birth_date: Schema.NullOr(BirthDate),
  sex_for_ranges: Schema.NullOr(SexForRanges),
  blood_group: Schema.NullOr(
    Schema.Literals(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]),
  ),
  height: Schema.NullOr(
    Schema.Struct({
      value: Schema.Finite,
      unit: Schema.Literals(["cm", "in"]),
    }),
  ),
});
export type ProfileValues = typeof ProfileValues.Type;
export type ProfileField = keyof ProfileValues;

/** Where a save was made: in the chat, or entered in a form. */
export const MadeIn = Schema.Literals([
  "chat",
  "welcome",
  "profile",
  "settings",
]);
export type MadeIn = typeof MadeIn.Type;

/** A field of the profile, before and after a save: null when not set. */
const fieldChange = <K extends ProfileField>(field: K) =>
  Schema.Struct({
    field: Schema.Literal(field),
    before: ProfileValues.fields[field],
    after: ProfileValues.fields[field],
  });

/** One save that changed the profile: when, where, and each field it changed. */
export const ProfileChange = Schema.Struct({
  save: Id,
  at: Schema.String,
  madeIn: MadeIn,
  fields: Schema.Array(
    Schema.Union([
      fieldChange("name"),
      fieldChange("birth_date"),
      fieldChange("sex_for_ranges"),
      fieldChange("blood_group"),
      fieldChange("height"),
    ]),
  ),
});
export type ProfileChange = typeof ProfileChange.Type;

/**
 * The profile page: the values now, the age today from the birth date
 * (youngest and oldest it can be, the same when the date settles it), and
 * each save that changed it, oldest first.
 */
export const Profile = Schema.Struct({
  values: ProfileValues,
  age: Schema.NullOr(Schema.Tuple([Schema.Int, Schema.Int])),
  history: Schema.Array(ProfileChange),
});
export type Profile = typeof Profile.Type;

/**
 * A change entered in the profile's form: only the fields changed, in one
 * sending, named by the form so the same sending again saves once.
 */
export const SaveProfile = Schema.Struct({
  sending: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  in: Schema.Literals(["profile", "settings"]),
  changes: Schema.Struct({
    name: Schema.optionalKey(ProfileValues.fields.name),
    birth_date: Schema.optionalKey(ProfileValues.fields.birth_date),
    sex_for_ranges: Schema.optionalKey(ProfileValues.fields.sex_for_ranges),
    blood_group: Schema.optionalKey(ProfileValues.fields.blood_group),
    height: Schema.optionalKey(ProfileValues.fields.height),
  }),
});
export type SaveProfile = typeof SaveProfile.Type;

/** The kind of a record or document returned by person-scoped search. */
export const SearchKind = Schema.Literals([
  "medicine_use",
  "test",
  "lab_result",
  "measurement",
  "condition",
  "allergy",
  "visit",
  "symptom",
  "care_event",
  "follow_up",
  "document",
  "brief",
]);
export type SearchKind = typeof SearchKind.Type;

/** One search match scoped to a single person's record or documents. */
export const SearchItem = Schema.Struct({
  id: Id,
  kind: SearchKind,
  title: Schema.String,
  subtitle: Schema.optionalKey(Schema.String),
  path: Schema.String,
});
export type SearchItem = typeof SearchItem.Type;

/** Person-scoped search results (`GET /api/people/:personId/search?q=...`). */
export const SearchResults = Schema.Struct({
  items: Schema.Array(SearchItem),
});
export type SearchResults = typeof SearchResults.Type;
