// Ephemeral, in-memory, person-scoped analytical SQLite engine (ADR 0006, ADR 0039).
// Builds a fresh `:memory:` SQLite database (`PRAGMA temp_store = MEMORY`) inside
// a single point-in-time read transaction for ONLY the active person, locks it down
// with `enableDefensive`, `PRAGMA query_only = ON`, strict `limits`, and a read-only
// `setAuthorizer` allowlist (`SQLITE_SELECT`, `SQLITE_READ`, `SQLITE_FUNCTION` on
// `main`), executes a single read-only `SELECT` query with streaming row and exact
// serialized byte caps inside a bounded Worker thread, and closes the database in
// `finally`. No shared snapshot file is written to the AI workspace.
//
// Security invariant: every source SELECT filters strictly `WHERE person_id = ?`
// (or `WHERE people.id = ?` for the single active profile row), drops
// `person_id`, never loads chat transcripts, turns, agent internals,
// paired apps, settings, files, or other people.
import {
  constants as sqliteConstants,
  DatabaseSync,
  type SQLOutputValue,
} from "node:sqlite";
import { Worker } from "node:worker_threads";
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from "./query-worker.ts";
import {
  formatInZone,
  summarizeSleepNights,
  type SleepReadingRow,
} from "../devices/sleep.ts";
import { DEVICE_TYPES } from "../devices/types.ts";

const UNIT_BY_METRIC = new Map<string, string | null>(
  DEVICE_TYPES.map((type) => [type.key, type.unit]),
);

export type AnalysisFormat = "json" | "csv";

const DEFAULT_JSON_MAX_ROWS = 500;
const DEFAULT_CSV_MAX_ROWS = 2000;
const DEFAULT_MAX_BYTES = 48 * 1024;
const DEFAULT_TIMEOUT_MS = 5_000;
/** Exact JSON wrapper overhead from answerOf(): `{"ok":true,"result":` + `}` */
const TOOL_ENVELOPE_OVERHEAD = Buffer.byteLength(
  JSON.stringify({ ok: true, result: null }),
  "utf8",
);

/** Thrown when the chosen person is not present in Rufi's database. */
export class AnalysisPersonNotFound extends Error {
  constructor() {
    super("The chosen person isn't in Rufi.");
  }
}

/** Thrown when a user-supplied SQL query is invalid, unauthorized, or oversized. */
export class AnalysisQueryError extends Error {}

export interface AnalysisOptions {
  /** Include soft-removed / superseded records and cleared/superseded dose logs. */
  includeRemoved?: boolean;
}

export interface AnalysisSchemaResult {
  reporting_zone: string;
  include_removed: boolean;
  row_counts: Record<string, number>;
  tables: Record<string, string>;
}

type SqlCell = string | number | null;

export interface AnalysisQueryJsonResult {
  columns: string[];
  rows: SqlCell[][];
  row_count: number;
  truncated: boolean;
}

export interface AnalysisQueryCsvResult {
  csv: string;
  row_count: number;
  truncated: boolean;
}

export interface AnalysisQueryOptions extends AnalysisOptions {
  /** Output format for query results (default "json"). */
  format?: "json" | "csv";
  /** Maximum rows returned before truncating (defaults: 500 json, 2000 csv). */
  maxRows?: number;
  /** Maximum serialized response bytes before truncating (default 48 KB). */
  maxBytes?: number;
}

const ANALYSIS_SCHEMA = `
CREATE TABLE profile (
  name TEXT NOT NULL,
  birth_date TEXT,
  sex_for_ranges TEXT,
  blood_group TEXT,
  height REAL,
  height_unit TEXT
) STRICT;

CREATE TABLE tests (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  section TEXT,
  unit TEXT
) STRICT;

CREATE TABLE results (
  id TEXT PRIMARY KEY,
  test_id TEXT NOT NULL,
  test_name TEXT NOT NULL,
  category TEXT NOT NULL,
  measured_at TEXT,
  entered_at TEXT NOT NULL,
  value_text TEXT NOT NULL,
  comparator TEXT,
  value_number REAL,
  second_number REAL,
  unit TEXT,
  test_number REAL,
  test_second_number REAL,
  flag_text TEXT,
  reference_range TEXT,
  context_text TEXT,
  replaces_id TEXT,
  removed INTEGER NOT NULL,
  superseded INTEGER NOT NULL
) STRICT;

CREATE TABLE medicines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  strength TEXT,
  amount TEXT,
  directions TEXT,
  route TEXT,
  purpose TEXT,
  status TEXT NOT NULL,
  started TEXT,
  ended TEXT,
  times TEXT,
  days TEXT,
  until TEXT,
  remind INTEGER NOT NULL,
  removed INTEGER NOT NULL
) STRICT;

CREATE TABLE doses (
  id TEXT PRIMARY KEY,
  medicine_id TEXT NOT NULL,
  medicine_name TEXT NOT NULL,
  strength TEXT,
  dose_date TEXT NOT NULL,
  dose_time TEXT NOT NULL,
  dose_at TEXT NOT NULL,
  state TEXT NOT NULL,
  taken_at TEXT,
  logged_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  logged_by TEXT NOT NULL,
  is_latest INTEGER NOT NULL
) STRICT;

CREATE TABLE visits (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,setting TEXT NOT NULL,
  date TEXT,
  ended TEXT,
  doctor TEXT,
  place TEXT,
  reason TEXT,
  as_written TEXT,
  removed INTEGER NOT NULL
) STRICT;

CREATE TABLE conditions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  certainty TEXT NOT NULL,
  status TEXT NOT NULL,
  recognised TEXT,
  resolved TEXT,
  details TEXT,
  removed INTEGER NOT NULL
) STRICT;

CREATE TABLE allergies (
  id TEXT PRIMARY KEY,
  substance TEXT NOT NULL,
  reaction TEXT,
  status TEXT NOT NULL,
  certainty TEXT NOT NULL,
  asserted TEXT,
  reacted TEXT,
  removed INTEGER NOT NULL
) STRICT;

CREATE TABLE symptoms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  onset TEXT,
  ended TEXT,
  severity TEXT,
  location TEXT,
  intermittent INTEGER,
  details TEXT,
  removed INTEGER NOT NULL
) STRICT;

CREATE TABLE follow_ups (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  due TEXT,
  status TEXT NOT NULL,
  outcome TEXT,
  linked_kind TEXT,
  linked_id TEXT,
  removed INTEGER NOT NULL
) STRICT;

CREATE TABLE care_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  date TEXT,
  provider TEXT,
  details TEXT,
  removed INTEGER NOT NULL
) STRICT;

CREATE TABLE device_summaries (
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  unit TEXT,
  grain TEXT NOT NULL,
  day TEXT,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  utc_offset INTEGER,
  sum REAL,
  avg REAL,
  min REAL,
  max REAL,
  sample_count INTEGER,
  PRIMARY KEY (source_id, metric, grain, start_ms)
) STRICT;

CREATE TABLE device_summaries_raw (
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  unit TEXT,
  grain TEXT NOT NULL,
  day TEXT,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  utc_offset INTEGER,
  sum REAL,
  avg REAL,
  min REAL,
  max REAL,
  sample_count INTEGER,
  PRIMARY KEY (source_id, metric, grain, start_ms)
) STRICT;

CREATE TABLE device_readings (
  system TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  unit TEXT,
  day TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  utc_offset INTEGER,
  time_zone TEXT,
  value REAL,
  value2 REAL,
  label TEXT,
  producer_id TEXT NOT NULL,
  producer_name TEXT NOT NULL,
  device TEXT,
  details TEXT,
  PRIMARY KEY (system, external_id)
) STRICT;

CREATE TABLE device_workouts (
  system TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  activity TEXT NOT NULL,
  day TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  duration_s REAL NOT NULL,
  utc_offset INTEGER,
  time_zone TEXT,
  distance_m REAL,
  active_energy_kcal REAL,
  avg_hr REAL,
  max_hr REAL,
  indoor INTEGER,
  producer_id TEXT NOT NULL,
  producer_name TEXT NOT NULL,
  device TEXT,
  details TEXT,
  PRIMARY KEY (system, external_id)
) STRICT;

CREATE TABLE sleep_episodes (
  wake_date TEXT NOT NULL,
  kind TEXT NOT NULL,
  sleep_start TEXT NOT NULL,
  sleep_end TEXT NOT NULL,
  sleep_start_ms INTEGER NOT NULL,
  sleep_end_ms INTEGER NOT NULL,
  utc_offset INTEGER NOT NULL,
  in_bed_start TEXT,
  in_bed_end TEXT,
  in_bed_min REAL,
  asleep_min REAL NOT NULL,
  core_min REAL,
  deep_min REAL,
  rem_min REAL,
  unspecified_min REAL NOT NULL,
  awake_min REAL NOT NULL,
  awakenings INTEGER NOT NULL,
  unknown_min REAL,
  producer_name TEXT NOT NULL
) STRICT;

CREATE VIEW lab_results_view AS
SELECT
  r.id,
  r.test_id,
  t.name AS test_group,
  t.section,
  t.unit AS test_unit,
  r.test_name,
  r.category,
  r.measured_at,
  r.entered_at,
  r.value_text,
  r.comparator,
  r.value_number,
  r.second_number,
  r.unit,
  r.test_number,
  r.test_second_number,
  r.flag_text,
  r.reference_range,
  r.context_text,
  r.replaces_id,
  r.removed,
  r.superseded
FROM results r
JOIN tests t ON t.id = r.test_id
WHERE r.category = 'lab';

CREATE VIEW results_view AS
SELECT
  r.id,
  r.test_id,
  t.name AS test_group,
  t.section,
  t.unit AS test_unit,
  r.test_name,
  r.category,
  r.measured_at,
  r.entered_at,
  r.value_text,
  r.comparator,
  r.value_number,
  r.second_number,
  r.unit,
  r.test_number,
  r.test_second_number,
  r.flag_text,
  r.reference_range,
  r.context_text,
  r.replaces_id,
  r.removed,
  r.superseded
FROM results r
JOIN tests t ON t.id = r.test_id;

CREATE VIEW sleep_nights AS
SELECT
  wake_date,
  COUNT(*) AS episodes,
  SUM(CASE WHEN kind = 'nap' THEN 1 ELSE 0 END) AS nap_count,
  ROUND(SUM(asleep_min), 1) AS total_asleep_min,
  ROUND(SUM(CASE WHEN kind = 'main' THEN asleep_min ELSE 0 END), 1) AS main_asleep_min,
  ROUND(SUM(CASE WHEN kind = 'nap' THEN asleep_min ELSE 0 END), 1) AS nap_asleep_min,
  CASE WHEN COUNT(core_min) > 0 THEN ROUND(SUM(core_min), 1) END AS core_min,
  CASE WHEN COUNT(deep_min) > 0 THEN ROUND(SUM(deep_min), 1) END AS deep_min,
  CASE WHEN COUNT(rem_min) > 0 THEN ROUND(SUM(rem_min), 1) END AS rem_min,
  CASE WHEN COUNT(CASE WHEN kind = 'main' THEN deep_min END) > 0
    THEN ROUND(SUM(CASE WHEN kind = 'main' THEN deep_min END), 1) END AS main_deep_min,
  ROUND(SUM(awake_min), 1) AS awake_min,
  SUM(awakenings) AS awakenings,
  MAX(CASE WHEN kind = 'main' THEN sleep_start END) AS main_sleep_start,
  MAX(CASE WHEN kind = 'main' THEN sleep_end END) AS main_sleep_end
FROM sleep_episodes
GROUP BY wake_date;
`;

const ANALYSIS_INDEXES = `
CREATE INDEX idx_results_test_measured ON results (test_id, measured_at);
CREATE INDEX idx_results_measured ON results (measured_at);
CREATE INDEX idx_results_category ON results (category, measured_at);
CREATE INDEX idx_doses_medicine_date ON doses (medicine_id, dose_date);
CREATE INDEX idx_doses_date ON doses (dose_date);
CREATE UNIQUE INDEX idx_device_summaries_day_unique ON device_summaries (metric, day) WHERE grain = 'day';
CREATE UNIQUE INDEX idx_device_summaries_15m_unique ON device_summaries (metric, start_ms) WHERE grain = '15m';
CREATE INDEX idx_device_summaries_metric_day ON device_summaries (metric, day);
CREATE INDEX idx_device_summaries_grain_day ON device_summaries (grain, day);
CREATE INDEX idx_device_summaries_raw_metric_day ON device_summaries_raw (metric, day);
CREATE INDEX idx_device_readings_metric_started ON device_readings (metric, started_at);
CREATE INDEX idx_device_readings_metric_day ON device_readings (metric, day);
CREATE INDEX idx_device_workouts_started ON device_workouts (started_at);
CREATE INDEX idx_device_workouts_activity_day ON device_workouts (activity, day);
CREATE INDEX idx_sleep_episodes_wake_date ON sleep_episodes (wake_date);
`;

const TABLE_SCHEMAS: Readonly<Record<string, string>> = {
  profile: "name, birth_date, sex_for_ranges, blood_group, height, height_unit",
  tests: "id, name, section, unit",
  results:
    "id, test_id, test_name, category, measured_at, entered_at, value_text, comparator, value_number, second_number, unit, test_number, test_second_number, flag_text, reference_range, context_text, replaces_id, removed, superseded",
  medicines:
    "id, name, strength, amount, directions, route, purpose, status, started, ended, times, days, until, remind, removed",
  doses:
    "id, medicine_id, medicine_name, strength, dose_date, dose_time, dose_at, state, taken_at, logged_at, received_at, logged_by, is_latest",
  visits:
    "id, status, setting, date, ended, doctor, place, reason, as_written, removed",
  conditions:
    "id, name, certainty, status, recognised, resolved, details, removed",
  allergies:
    "id, substance, reaction, status, certainty, asserted, reacted, removed",
  symptoms:
    "id, name, status, onset, ended, severity, location, intermittent, details, removed",
  follow_ups:
    "id, title, due, status, outcome, linked_kind, linked_id, removed",
  care_events: "id, type, name, status, date, provider, details, removed",
  device_summaries:
    "canonical (deduplicated per metric/day and metric/15m by newest source): source_id, metric, unit, grain, day, start_ms, end_ms, utc_offset, sum, avg, min, max, sample_count",
  device_summaries_raw:
    "per-source raw rows: source_id, metric, unit, grain, day, start_ms, end_ms, utc_offset, sum, avg, min, max, sample_count",
  device_readings:
    "system, external_id, source_id, metric, unit, day, started_at, ended_at, start_ms, end_ms, utc_offset, time_zone, value, value2, label, producer_id, producer_name, device, details",
  device_workouts:
    "system, external_id, source_id, activity, day, started_at, ended_at, start_ms, end_ms, duration_s, utc_offset, time_zone, distance_m, active_energy_kcal, avg_hr, max_hr, indoor, producer_id, producer_name, device, details",
  sleep_episodes:
    "wake_date, kind, sleep_start, sleep_end, sleep_start_ms, sleep_end_ms, utc_offset, in_bed_start, in_bed_end, in_bed_min, asleep_min, core_min, deep_min, rem_min, unspecified_min, awake_min, awakenings, unknown_min, producer_name",
  lab_results_view:
    "VIEW(results JOIN tests WHERE category='lab'): id, test_id, test_group, section, test_unit, test_name, category, measured_at, entered_at, value_text, comparator, value_number, second_number, unit, test_number, test_second_number, flag_text, reference_range, context_text, replaces_id, removed, superseded",
  results_view:
    "VIEW(all results JOIN tests): id, test_id, test_group, section, test_unit, test_name, category, measured_at, entered_at, value_text, comparator, value_number, second_number, unit, test_number, test_second_number, flag_text, reference_range, context_text, replaces_id, removed, superseded",
  sleep_nights:
    "VIEW(sleep_episodes by wake_date): wake_date, episodes, nap_count, total_asleep_min, main_asleep_min, nap_asleep_min, core_min, deep_min, rem_min, main_deep_min, awake_min, awakenings, main_sleep_start, main_sleep_end",
};

type Row = Record<string, SqlCell>;

/**
 * Deduplicates `device_summaries` across overlapping device sources using the
 * exact source preference from `get_device_trends` / `get_device_window`
 * (most recently synced source first, then most recently created; older
 * sources still fill gap days/buckets).
 */
function deduplicateSummaries(
  rawRows: readonly Row[],
  sourceRanks: ReadonlyMap<string, number>,
): Row[] {
  const bestDay = new Map<string, { rank: number; row: Row }>();
  const best15m = new Map<string, { rank: number; row: Row }>();

  for (const row of rawRows) {
    const sourceId = String(row["source_id"]);
    const metric = String(row["metric"]);
    const grain = String(row["grain"]);
    const rank = sourceRanks.get(sourceId) ?? Number.MAX_SAFE_INTEGER;

    if (grain === "day") {
      const day = row["day"];
      if (typeof day !== "string") continue;
      const key = `${metric}\0${day}`;
      const prev = bestDay.get(key);
      if (prev === undefined || rank < prev.rank) {
        bestDay.set(key, { rank, row });
      }
    } else if (grain === "15m") {
      const key = `${metric}\0${String(row["start_ms"])}`;
      const prev = best15m.get(key);
      if (prev === undefined || rank < prev.rank) {
        best15m.set(key, { rank, row });
      }
    }
  }

  const out: Row[] = [];
  for (const { row } of bestDay.values()) out.push(row);
  for (const { row } of best15m.values()) out.push(row);
  out.sort((a, b) => {
    const m = String(a["metric"]).localeCompare(String(b["metric"]));
    if (m !== 0) return m;
    const g = String(a["grain"]).localeCompare(String(b["grain"]));
    if (g !== 0) return g;
    return Number(a["start_ms"]) - Number(b["start_ms"]);
  });
  return out;
}

/**
 * Verifies `sql` contains exactly one non-empty SQL statement (an optional
 * trailing semicolon followed only by whitespace or comments is allowed).
 * Respects single/double/backtick/bracket quotes and `--` / `/* ... *\/` comments.
 */
function assertSingleSqlStatement(sql: string): string {
  let state:
    | "normal"
    | "single"
    | "double"
    | "backtick"
    | "bracket"
    | "line_comment"
    | "block_comment" = "normal";
  let hasTokenBeforeSemi = false;
  let seenSemi = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === undefined) break;
    const next = sql[i + 1];

    if (state === "line_comment") {
      if (ch === "\n") state = "normal";
      continue;
    }
    if (state === "block_comment") {
      if (ch === "*" && next === "/") {
        state = "normal";
        i++;
      }
      continue;
    }
    if (state === "single") {
      if (ch === "'") {
        if (next === "'") i++;
        else state = "normal";
      }
      continue;
    }
    if (state === "double") {
      if (ch === '"') {
        if (next === '"') i++;
        else state = "normal";
      }
      continue;
    }
    if (state === "backtick") {
      if (ch === "`") {
        if (next === "`") i++;
        else state = "normal";
      }
      continue;
    }
    if (state === "bracket") {
      if (ch === "]") state = "normal";
      continue;
    }

    // Normal state
    if (/\s/.test(ch)) continue;
    if (ch === "-" && next === "-") {
      state = "line_comment";
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      state = "block_comment";
      i++;
      continue;
    }
    if (ch === ";") {
      if (seenSemi) {
        throw new AnalysisQueryError(
          "Only one SQL statement is allowed per query.",
        );
      }
      seenSemi = true;
      continue;
    }
    if (seenSemi) {
      throw new AnalysisQueryError(
        "Only one SQL statement is allowed per query.",
      );
    }

    hasTokenBeforeSemi = true;
    if (ch === "'") state = "single";
    else if (ch === '"') state = "double";
    else if (ch === "`") state = "backtick";
    else if (ch === "[") state = "bracket";
  }

  if (!hasTokenBeforeSemi) {
    throw new AnalysisQueryError(
      "SQL query is empty. Omit `sql` to inspect available tables and row counts.",
    );
  }
  return sql.trim();
}

function lockReadOnlyAuthorizer(mem: DatabaseSync): void {
  mem.enableDefensive(true);
  mem.exec("PRAGMA query_only = ON;");
  mem.setAuthorizer((actionCode, _arg1, arg2, dbName) => {
    if (dbName !== null && dbName !== "main") {
      return sqliteConstants.SQLITE_DENY;
    }
    if (
      actionCode === sqliteConstants.SQLITE_FUNCTION &&
      arg2 !== null &&
      arg2.toLowerCase() === "load_extension"
    ) {
      return sqliteConstants.SQLITE_DENY;
    }
    if (
      actionCode === sqliteConstants.SQLITE_SELECT ||
      actionCode === sqliteConstants.SQLITE_READ ||
      actionCode === sqliteConstants.SQLITE_FUNCTION
    ) {
      return sqliteConstants.SQLITE_OK;
    }
    return sqliteConstants.SQLITE_DENY;
  });
}

function normalizeCell(value: SQLOutputValue): SqlCell {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "bigint") {
    const asNumber = Number(value);
    return Number.isSafeInteger(asNumber) ? asNumber : value.toString();
  }
  return Buffer.from(value).toString("hex");
}

export interface AnalysisRunOptions extends AnalysisQueryOptions {
  /** SQL query to run; omit to inspect reporting_zone, row_counts, and schemas. */
  sql?: string;
  /** Independent wall-clock deadline in milliseconds (default 5000). */
  timeoutMs?: number;
  /** Optional cancellation signal (e.g. MCP tool deadline). */
  signal?: AbortSignal;
}

function csvCell(value: SqlCell): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  if (/[",\r\n]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

function csvRow(values: readonly SqlCell[]): string {
  if (values.length === 1) {
    const cell = csvCell(values[0] ?? null);
    // Quote a sole empty/NULL field as "" so CSV parsers (such as Python's
    // csv.reader) preserve single-column NULL/empty rows instead of dropping them.
    return cell === "" ? '""' : cell;
  }
  return values.map(csvCell).join(",");
}

function encodedAnswerBytes(result: unknown): number {
  return Buffer.byteLength(JSON.stringify({ ok: true, result }), "utf8");
}

/**
 * Builds an ephemeral, strictly person-scoped `:memory:` SQLite database in a
 * single point-in-time read transaction, forces temporary storage into memory,
 * locks it down with defensive mode, `PRAGMA query_only = ON`, and a read-only
 * authorizer, runs `fn`, and always closes the database in `finally`.
 */
export function withPersonAnalysisDb<T>(
  sourceDb: DatabaseSync,
  personId: string,
  options: AnalysisOptions,
  fn: (ctx: { db: DatabaseSync; schema: AnalysisSchemaResult }) => T,
): T {
  const includeRemoved = options.includeRemoved === true;

  // Acquire a single point-in-time read snapshot on the source DB when not
  // already inside a transaction.
  const startedReadTx = !sourceDb.isTransaction;
  if (startedReadTx) sourceDb.exec("BEGIN");

  let profileRow: Row | undefined;
  let reportingZone: string;
  let sourceRanks: Map<string, number>;
  let testRows: Row[];
  let resultRows: Row[];
  let medicineRows: Row[];
  let doseRows: Row[];
  let visitRows: Row[];
  let conditionRows: Row[];
  let allergyRows: Row[];
  let symptomRows: Row[];
  let followUpRows: Row[];
  let careEventRows: Row[];
  let rawSummaryRows: Row[];
  let readingRows: Row[];
  let workoutRows: Row[];

  try {
    profileRow = sourceDb
      .prepare(
        `SELECT people.display_name AS name,
                p.birth_date, p.sex_for_ranges, p.blood_group, p.height, p.height_unit
           FROM people
           LEFT JOIN profiles p ON p.person_id = people.id
          WHERE people.id = ?`,
      )
      .get(personId) as Row | undefined;

    if (!profileRow) {
      throw new AnalysisPersonNotFound();
    }

    const sourceRows = sourceDb
      .prepare(
        `SELECT id, reporting_zone
           FROM device_sources
          WHERE person_id = ?
          ORDER BY last_sync_at DESC, created_at DESC, id ASC`,
      )
      .all(personId) as { id: string; reporting_zone: string | null }[];

    sourceRanks = new Map(sourceRows.map((r, i) => [r.id, i]));
    const preferredZone = sourceRows.find(
      (r) => r.reporting_zone !== null,
    )?.reporting_zone;
    reportingZone =
      preferredZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

    const removedClause = includeRemoved ? "" : " AND removed = 0";

    testRows = sourceDb
      .prepare(
        `SELECT id, name, section, unit
           FROM tests
          WHERE person_id = ?${removedClause}
          ORDER BY name, id`,
      )
      .all(personId) as Row[];

    resultRows = sourceDb
      .prepare(
        `SELECT r.id, r.test_id, r.test_name, t.category, r.measured_at, r.entered_at,
                r.value_text, r.comparator, r.value_number, r.second_number, r.unit,
                r.test_number, r.test_second_number, r.flag_text, r.reference_range,
                r.context_text, r.replaces_id, r.removed,
                CASE WHEN EXISTS (
                  SELECT 1 FROM results n
                   WHERE n.person_id = r.person_id
                     AND n.replaces_id = r.id
                     AND n.removed = 0
                ) THEN 1 ELSE 0 END AS superseded
           FROM results r JOIN tests t ON t.person_id=r.person_id AND t.id=r.test_id
          WHERE r.person_id = ?${
            includeRemoved
              ? ""
              : ` AND r.removed = 0 AND NOT EXISTS (
                  SELECT 1 FROM results n
                   WHERE n.person_id = r.person_id
                     AND n.replaces_id = r.id
                     AND n.removed = 0
                )`
          }
          ORDER BY r.measured_at, r.entered_at, r.id`,
      )
      .all(personId) as Row[];

    medicineRows = sourceDb
      .prepare(
        `SELECT id, name, strength, amount, directions, route, purpose, status,
                started, ended, times, days, until, remind, removed
           FROM medicine_uses
          WHERE person_id = ?${removedClause}
          ORDER BY name, id`,
      )
      .all(personId) as Row[];

    doseRows = sourceDb
      .prepare(
        `WITH ranked AS (
           SELECT d.id,
                  d.medicine_use_id AS medicine_id,
                  m.name AS medicine_name,
                  m.strength,
                  substr(d.dose_at, 1, 10) AS dose_date,
                  substr(d.dose_at, 12, 5) AS dose_time,
                  d.dose_at,
                  d.state,
                  d.taken_at,
                  d.logged_at,
                  d.received_at,
                  CASE WHEN d.logged_by LIKE 'app:%' THEN 'iphone' ELSE d.logged_by END AS logged_by,
                  CASE WHEN ROW_NUMBER() OVER (
                    PARTITION BY d.medicine_use_id, d.dose_at
                    ORDER BY julianday(d.logged_at) DESC, julianday(d.received_at) DESC, d.rowid DESC
                  ) = 1 THEN 1 ELSE 0 END AS is_latest,
                  m.removed AS medicine_removed
             FROM dose_log d
             JOIN medicine_uses m
               ON m.person_id = d.person_id AND m.id = d.medicine_use_id
            WHERE d.person_id = ?
         )
         SELECT id, medicine_id, medicine_name, strength, dose_date, dose_time,
                dose_at, state, taken_at, logged_at, received_at, logged_by, is_latest
           FROM ranked
          ${includeRemoved ? "" : "WHERE is_latest = 1 AND state != 'cleared' AND medicine_removed = 0"}
          ORDER BY dose_at, logged_at, id`,
      )
      .all(personId) as Row[];

    visitRows = sourceDb
      .prepare(
        `SELECT id, status, setting, date, ended, doctor, place, reason, as_written, removed
           FROM visits
          WHERE person_id = ?${removedClause}
          ORDER BY date, id`,
      )
      .all(personId) as Row[];

    conditionRows = sourceDb
      .prepare(
        `SELECT id, name, certainty, status, recognised, resolved, details, removed
           FROM conditions
          WHERE person_id = ?${removedClause}
          ORDER BY name, id`,
      )
      .all(personId) as Row[];

    allergyRows = sourceDb
      .prepare(
        `SELECT id, substance, reaction, status, certainty, asserted, reacted, removed
           FROM allergies
          WHERE person_id = ?${removedClause}
          ORDER BY substance, id`,
      )
      .all(personId) as Row[];

    symptomRows = sourceDb
      .prepare(
        `SELECT id, name, status, onset, ended, severity, location, intermittent, details, removed
           FROM symptoms
          WHERE person_id = ?${removedClause}
          ORDER BY onset, name, id`,
      )
      .all(personId) as Row[];

    followUpRows = sourceDb
      .prepare(
        `SELECT id, title, CASE due_kind WHEN 'next_visit' THEN 'next_visit' ELSE due_date END AS due, status, outcome,
            (SELECT to_kind FROM record_links l WHERE l.person_id=follow_ups.person_id AND l.from_kind='follow_up' AND l.from_id=follow_ups.id AND l.removed_by IS NULL ORDER BY l.rowid LIMIT 1) AS linked_kind,
            (SELECT to_id FROM record_links l WHERE l.person_id=follow_ups.person_id AND l.from_kind='follow_up' AND l.from_id=follow_ups.id AND l.removed_by IS NULL ORDER BY l.rowid LIMIT 1) AS linked_id, removed
           FROM follow_ups
          WHERE person_id = ?${removedClause}
          ORDER BY due, id`,
      )
      .all(personId) as Row[];

    careEventRows = sourceDb
      .prepare(
        `SELECT id, type, name, status, date, provider, details, removed
           FROM care_events
          WHERE person_id = ?${removedClause}
          ORDER BY date, name, id`,
      )
      .all(personId) as Row[];

    rawSummaryRows = sourceDb
      .prepare(
        `SELECT source_id, metric, grain, local_date AS day, start_ms, end_ms,
                utc_offset, sum, avg, min, max, sample_count
           FROM device_summaries
          WHERE person_id = ?
          ORDER BY metric, grain, start_ms, source_id`,
      )
      .all(personId) as Row[];

    readingRows = sourceDb
      .prepare(
        `SELECT system, external_id, source_id, metric, start_ms, end_ms,
                utc_offset, time_zone, value, value2, label,
                producer_id, producer_name, device, details
           FROM device_readings
          WHERE person_id = ?
          ORDER BY metric, start_ms, external_id`,
      )
      .all(personId) as Row[];

    workoutRows = sourceDb
      .prepare(
        `SELECT system, external_id, source_id, activity, start_ms, end_ms,
                duration_s, utc_offset, time_zone, distance_m, active_energy_kcal,
                avg_hr, max_hr, indoor, producer_id, producer_name, device, details
           FROM device_workouts
          WHERE person_id = ?
          ORDER BY start_ms, external_id`,
      )
      .all(personId) as Row[];
  } finally {
    if (startedReadTx) {
      sourceDb.exec("ROLLBACK");
    }
  }

  const canonicalSummaryRows = deduplicateSummaries(
    rawSummaryRows,
    sourceRanks,
  );

  // Compute canonical sleep episodes (winning producer dedupe + stage merge +
  // main vs nap classification) using Rufi's shared sleep module.
  const sleepInput: SleepReadingRow[] = [];
  for (const row of readingRows) {
    if (row["metric"] === "sleep" && typeof row["label"] === "string") {
      sleepInput.push({
        start_ms: Number(row["start_ms"]),
        end_ms: Number(row["end_ms"]),
        label: row["label"],
        producer_id: String(row["producer_id"]),
        producer_name: String(row["producer_name"]),
      });
    }
  }
  const sleepEpisodes =
    sleepInput.length > 0
      ? summarizeSleepNights(sleepInput, { reportingZone })
      : [];

  const mem = new DatabaseSync(":memory:", {
    allowExtension: false,
    defensive: true,
    limits: {
      attach: 0,
      length: 1_000_000,
      sqlLength: 64 * 1024,
      exprDepth: 200,
      compoundSelect: 50,
    },
  });

  try {
    mem.exec("PRAGMA temp_store = MEMORY;");
    mem.exec("PRAGMA foreign_keys = OFF;");
    mem.exec("BEGIN");
    mem.exec(ANALYSIS_SCHEMA);

    mem
      .prepare(
        `INSERT INTO profile (name, birth_date, sex_for_ranges, blood_group, height, height_unit)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        profileRow["name"] ?? "",
        profileRow["birth_date"] ?? null,
        profileRow["sex_for_ranges"] ?? null,
        profileRow["blood_group"] ?? null,
        profileRow["height"] ?? null,
        profileRow["height_unit"] ?? null,
      );

    if (testRows.length > 0) {
      const stmt = mem.prepare(
        "INSERT INTO tests (id, name, section, unit) VALUES (?, ?, ?, ?)",
      );
      for (const r of testRows) {
        stmt.run(
          r["id"] ?? null,
          r["name"] ?? null,
          r["section"] ?? null,
          r["unit"] ?? null,
        );
      }
    }

    if (resultRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO results (
           id, test_id, test_name, category, measured_at, entered_at,
           value_text, comparator, value_number, second_number, unit,
           test_number, test_second_number, flag_text, reference_range,
           context_text, replaces_id, removed, superseded
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of resultRows) {
        stmt.run(
          r["id"] ?? null,
          r["test_id"] ?? null,
          r["test_name"] ?? null,
          r["category"] ?? null,
          r["measured_at"] ?? null,
          r["entered_at"] ?? null,
          r["value_text"] ?? null,
          r["comparator"] ?? null,
          r["value_number"] ?? null,
          r["second_number"] ?? null,
          r["unit"] ?? null,
          r["test_number"] ?? null,
          r["test_second_number"] ?? null,
          r["flag_text"] ?? null,
          r["reference_range"] ?? null,
          r["context_text"] ?? null,
          r["replaces_id"] ?? null,
          r["removed"] ?? 0,
          r["superseded"] ?? 0,
        );
      }
    }

    if (medicineRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO medicines (
           id, name, strength, amount, directions, route, purpose, status,
           started, ended, times, days, until, remind, removed
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of medicineRows) {
        stmt.run(
          r["id"] ?? null,
          r["name"] ?? null,
          r["strength"] ?? null,
          r["amount"] ?? null,
          r["directions"] ?? null,
          r["route"] ?? null,
          r["purpose"] ?? null,
          r["status"] ?? null,
          r["started"] ?? null,
          r["ended"] ?? null,
          r["times"] ?? null,
          r["days"] ?? null,
          r["until"] ?? null,
          r["remind"] ?? 0,
          r["removed"] ?? 0,
        );
      }
    }

    if (doseRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO doses (
           id, medicine_id, medicine_name, strength, dose_date, dose_time,
           dose_at, state, taken_at, logged_at, received_at, logged_by, is_latest
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of doseRows) {
        stmt.run(
          r["id"] ?? null,
          r["medicine_id"] ?? null,
          r["medicine_name"] ?? null,
          r["strength"] ?? null,
          r["dose_date"] ?? null,
          r["dose_time"] ?? null,
          r["dose_at"] ?? null,
          r["state"] ?? null,
          r["taken_at"] ?? null,
          r["logged_at"] ?? null,
          r["received_at"] ?? null,
          r["logged_by"] ?? null,
          r["is_latest"] ?? 1,
        );
      }
    }

    if (visitRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO visits (
           id, status, setting, date, ended, doctor, place, reason, as_written, removed
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of visitRows) {
        stmt.run(
          r["id"] ?? null,
          r["status"] ?? null,
          r["setting"] ?? null,
          r["date"] ?? null,
          r["ended"] ?? null,
          r["doctor"] ?? null,
          r["place"] ?? null,
          r["reason"] ?? null,
          r["as_written"] ?? null,
          r["removed"] ?? 0,
        );
      }
    }

    if (conditionRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO conditions (
           id, name, certainty, status, recognised, resolved, details, removed
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of conditionRows) {
        stmt.run(
          r["id"] ?? null,
          r["name"] ?? null,
          r["certainty"] ?? null,
          r["status"] ?? null,
          r["recognised"] ?? null,
          r["resolved"] ?? null,
          r["details"] ?? null,
          r["removed"] ?? 0,
        );
      }
    }

    if (allergyRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO allergies (
           id, substance, reaction, status, certainty, asserted, reacted, removed
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of allergyRows) {
        stmt.run(
          r["id"] ?? null,
          r["substance"] ?? null,
          r["reaction"] ?? null,
          r["status"] ?? null,
          r["certainty"] ?? null,
          r["asserted"] ?? null,
          r["reacted"] ?? null,
          r["removed"] ?? 0,
        );
      }
    }

    if (symptomRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO symptoms (
           id, name, status, onset, ended, severity, location, intermittent, details, removed
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of symptomRows) {
        stmt.run(
          r["id"] ?? null,
          r["name"] ?? null,
          r["status"] ?? null,
          r["onset"] ?? null,
          r["ended"] ?? null,
          r["severity"] ?? null,
          r["location"] ?? null,
          r["intermittent"] ?? null,
          r["details"] ?? null,
          r["removed"] ?? 0,
        );
      }
    }

    if (followUpRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO follow_ups (
           id, title, due, status, outcome, linked_kind, linked_id, removed
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of followUpRows) {
        stmt.run(
          r["id"] ?? null,
          r["title"] ?? null,
          r["due"] ?? null,
          r["status"] ?? null,
          r["outcome"] ?? null,
          r["linked_kind"] ?? null,
          r["linked_id"] ?? null,
          r["removed"] ?? 0,
        );
      }
    }

    if (careEventRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO care_events (
           id, type, name, status, date, provider, details, removed
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of careEventRows) {
        stmt.run(
          r["id"] ?? null,
          r["type"] ?? null,
          r["name"] ?? null,
          r["status"] ?? null,
          r["date"] ?? null,
          r["provider"] ?? null,
          r["details"] ?? null,
          r["removed"] ?? 0,
        );
      }
    }

    if (canonicalSummaryRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO device_summaries (
           source_id, metric, unit, grain, day, start_ms, end_ms,
           utc_offset, sum, avg, min, max, sample_count
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of canonicalSummaryRows) {
        const metric = String(r["metric"]);
        stmt.run(
          r["source_id"] ?? null,
          metric,
          UNIT_BY_METRIC.get(metric) ?? null,
          r["grain"] ?? null,
          r["day"] ?? null,
          r["start_ms"] ?? null,
          r["end_ms"] ?? null,
          r["utc_offset"] ?? null,
          r["sum"] ?? null,
          r["avg"] ?? null,
          r["min"] ?? null,
          r["max"] ?? null,
          r["sample_count"] ?? null,
        );
      }
    }

    if (rawSummaryRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO device_summaries_raw (
           source_id, metric, unit, grain, day, start_ms, end_ms,
           utc_offset, sum, avg, min, max, sample_count
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of rawSummaryRows) {
        const metric = String(r["metric"]);
        stmt.run(
          r["source_id"] ?? null,
          metric,
          UNIT_BY_METRIC.get(metric) ?? null,
          r["grain"] ?? null,
          r["day"] ?? null,
          r["start_ms"] ?? null,
          r["end_ms"] ?? null,
          r["utc_offset"] ?? null,
          r["sum"] ?? null,
          r["avg"] ?? null,
          r["min"] ?? null,
          r["max"] ?? null,
          r["sample_count"] ?? null,
        );
      }
    }

    if (readingRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO device_readings (
           system, external_id, source_id, metric, unit, day, started_at, ended_at,
           start_ms, end_ms, utc_offset, time_zone, value, value2, label,
           producer_id, producer_name, device, details
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of readingRows) {
        const metric = String(r["metric"]);
        const startMs = Number(r["start_ms"]);
        const endMs = Number(r["end_ms"]);
        const startLocal = formatInZone(startMs, reportingZone);
        const endLocal = formatInZone(endMs, reportingZone);
        stmt.run(
          r["system"] ?? null,
          r["external_id"] ?? null,
          r["source_id"] ?? null,
          metric,
          UNIT_BY_METRIC.get(metric) ?? null,
          startLocal.date,
          startLocal.local,
          endLocal.local,
          startMs,
          endMs,
          r["utc_offset"] ?? null,
          r["time_zone"] ?? null,
          r["value"] ?? null,
          r["value2"] ?? null,
          r["label"] ?? null,
          r["producer_id"] ?? null,
          r["producer_name"] ?? null,
          r["device"] ?? null,
          r["details"] ?? null,
        );
      }
    }

    if (workoutRows.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO device_workouts (
           system, external_id, source_id, activity, day, started_at, ended_at,
           start_ms, end_ms, duration_s, utc_offset, time_zone, distance_m,
           active_energy_kcal, avg_hr, max_hr, indoor,
           producer_id, producer_name, device, details
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of workoutRows) {
        const startMs = Number(r["start_ms"]);
        const endMs = Number(r["end_ms"]);
        const startLocal = formatInZone(startMs, reportingZone);
        const endLocal = formatInZone(endMs, reportingZone);
        stmt.run(
          r["system"] ?? null,
          r["external_id"] ?? null,
          r["source_id"] ?? null,
          r["activity"] ?? null,
          startLocal.date,
          startLocal.local,
          endLocal.local,
          startMs,
          endMs,
          r["duration_s"] ?? null,
          r["utc_offset"] ?? null,
          r["time_zone"] ?? null,
          r["distance_m"] ?? null,
          r["active_energy_kcal"] ?? null,
          r["avg_hr"] ?? null,
          r["max_hr"] ?? null,
          r["indoor"] ?? null,
          r["producer_id"] ?? null,
          r["producer_name"] ?? null,
          r["device"] ?? null,
          r["details"] ?? null,
        );
      }
    }

    if (sleepEpisodes.length > 0) {
      const stmt = mem.prepare(
        `INSERT INTO sleep_episodes (
           wake_date, kind, sleep_start, sleep_end, sleep_start_ms, sleep_end_ms,
           utc_offset, in_bed_start, in_bed_end, in_bed_min, asleep_min,
           core_min, deep_min, rem_min, unspecified_min, awake_min, awakenings,
           unknown_min, producer_name
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const ep of sleepEpisodes) {
        stmt.run(
          ep.wake_date,
          ep.kind,
          ep.sleep_start,
          ep.sleep_end,
          ep.sleep_start_ms,
          ep.sleep_end_ms,
          ep.utc_offset,
          ep.in_bed_start ?? null,
          ep.in_bed_end ?? null,
          ep.in_bed_min ?? null,
          ep.asleep_min,
          ep.core_min,
          ep.deep_min,
          ep.rem_min,
          ep.unspecified_min,
          ep.awake_min,
          ep.awakenings,
          ep.unknown_min ?? null,
          ep.producer_name,
        );
      }
    }

    mem.exec(ANALYSIS_INDEXES);
    mem.exec("COMMIT");

    const countView = (name: string): number =>
      (mem.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number })
        .n;

    const labResultsViewCount =
      resultRows.length > 0 ? countView("lab_results_view") : 0;
    const resultsViewCount =
      resultRows.length > 0 ? countView("results_view") : 0;
    const sleepNightsCount =
      sleepEpisodes.length > 0 ? countView("sleep_nights") : 0;

    const allCounts: readonly [string, number][] = [
      ["profile", 1],
      ["tests", testRows.length],
      ["results", resultRows.length],
      ["medicines", medicineRows.length],
      ["doses", doseRows.length],
      ["visits", visitRows.length],
      ["conditions", conditionRows.length],
      ["allergies", allergyRows.length],
      ["symptoms", symptomRows.length],
      ["follow_ups", followUpRows.length],
      ["care_events", careEventRows.length],
      ["device_summaries", canonicalSummaryRows.length],
      ["device_summaries_raw", rawSummaryRows.length],
      ["device_readings", readingRows.length],
      ["device_workouts", workoutRows.length],
      ["sleep_episodes", sleepEpisodes.length],
      ["lab_results_view", labResultsViewCount],
      ["results_view", resultsViewCount],
      ["sleep_nights", sleepNightsCount],
    ];

    const row_counts: Record<string, number> = {};
    const tables: Record<string, string> = {};
    for (const [name, count] of allCounts) {
      if (count > 0) {
        row_counts[name] = count;
        const schema = TABLE_SCHEMAS[name];
        if (schema !== undefined) tables[name] = schema;
      }
    }

    lockReadOnlyAuthorizer(mem);

    return fn({
      db: mem,
      schema: {
        reporting_zone: reportingZone,
        include_removed: includeRemoved,
        row_counts,
        tables,
      },
    });
  } finally {
    mem.close();
  }
}

/** Returns the active person's non-empty table/view row counts and column schemas. */
export function inspectPersonAnalysis(
  sourceDb: DatabaseSync,
  personId: string,
  options: AnalysisOptions = {},
): AnalysisSchemaResult {
  return withPersonAnalysisDb(
    sourceDb,
    personId,
    options,
    ({ schema }) => schema,
  );
}

/**
 * Runs a single read-only SQL `SELECT` query against an ephemeral, authorizer-locked
 * `:memory:` SQLite database containing ONLY `personId`'s health data.
 */
export function queryPersonAnalysis(
  sourceDb: DatabaseSync,
  personId: string,
  sql: string,
  options: AnalysisQueryOptions = {},
): AnalysisQueryJsonResult | AnalysisQueryCsvResult {
  const trimmedSql = assertSingleSqlStatement(sql);
  const format = options.format ?? "json";
  const maxRows =
    options.maxRows ??
    (format === "csv" ? DEFAULT_CSV_MAX_ROWS : DEFAULT_JSON_MAX_ROWS);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  return withPersonAnalysisDb(sourceDb, personId, options, ({ db }) => {
    let stmt;
    try {
      stmt = db.prepare(trimmedSql, { returnArrays: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new AnalysisQueryError(message, { cause: error });
    }

    const columns = stmt.columns().map((c) => c.name);
    if (columns.length === 0) {
      throw new AnalysisQueryError(
        "Only read-only SELECT queries that return columns are allowed.",
      );
    }

    try {
      if (format === "csv") {
        const header = csvRow(columns);
        const emptyResult: AnalysisQueryCsvResult = {
          csv: header,
          row_count: 0,
          truncated: false,
        };
        if (encodedAnswerBytes(emptyResult) > maxBytes) {
          throw new AnalysisQueryError(
            "Query headers exceed the 48 KB response limit; select fewer or shorter column aliases.",
          );
        }
        const lines: string[] = [header];
        const baseOverhead =
          TOOL_ENVELOPE_OVERHEAD +
          Buffer.byteLength(
            JSON.stringify({ csv: "", row_count: maxRows, truncated: true }),
            "utf8",
          );
        let usedCsvJsonBytes =
          Buffer.byteLength(JSON.stringify(header), "utf8") - 2;
        let rowCount = 0;
        let truncated = false;

        for (const rawRow of stmt.iterate() as Iterable<SQLOutputValue[]>) {
          if (rowCount >= maxRows) {
            truncated = true;
            break;
          }
          const line = csvRow(rawRow.map(normalizeCell));
          // +2 accounts for `\n` escaped as `\\n` inside the JSON string.
          const lineJsonBytes =
            Buffer.byteLength(JSON.stringify(line), "utf8") - 2 + 2;
          if (baseOverhead + usedCsvJsonBytes + lineJsonBytes > maxBytes) {
            if (rowCount === 0) {
              throw new AnalysisQueryError(
                "Single result row exceeds the 48 KB response limit; select fewer or shorter columns.",
              );
            }
            truncated = true;
            break;
          }
          lines.push(line);
          usedCsvJsonBytes += lineJsonBytes;
          rowCount++;
        }

        const result: AnalysisQueryCsvResult = {
          csv: lines.join("\n"),
          row_count: rowCount,
          truncated,
        };
        if (encodedAnswerBytes(result) > maxBytes) {
          throw new AnalysisQueryError(
            "Query result exceeds the 48 KB response limit; select fewer or shorter columns.",
          );
        }
        return result;
      }

      const emptyJsonResult: AnalysisQueryJsonResult = {
        columns,
        rows: [],
        row_count: 0,
        truncated: false,
      };
      if (encodedAnswerBytes(emptyJsonResult) > maxBytes) {
        throw new AnalysisQueryError(
          "Query headers exceed the 48 KB response limit; select fewer or shorter column aliases.",
        );
      }
      const rows: SqlCell[][] = [];
      let usedBytes = encodedAnswerBytes({
        columns,
        rows: [],
        row_count: maxRows,
        truncated: true,
      });
      let truncated = false;

      for (const rawRow of stmt.iterate() as Iterable<SQLOutputValue[]>) {
        if (rows.length >= maxRows) {
          truncated = true;
          break;
        }
        const row = rawRow.map(normalizeCell);
        const rowBytes = Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
        if (usedBytes + rowBytes > maxBytes) {
          if (rows.length === 0) {
            throw new AnalysisQueryError(
              "Single result row exceeds the 48 KB response limit; select fewer or shorter columns.",
            );
          }
          truncated = true;
          break;
        }
        rows.push(row);
        usedBytes += rowBytes;
      }

      const result: AnalysisQueryJsonResult = {
        columns,
        rows,
        row_count: rows.length,
        truncated,
      };
      if (encodedAnswerBytes(result) > maxBytes) {
        throw new AnalysisQueryError(
          "Query result exceeds the 48 KB response limit; select fewer or shorter columns.",
        );
      }
      return result;
    } catch (error) {
      if (error instanceof AnalysisQueryError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new AnalysisQueryError(message, { cause: error });
    }
  });
}

/**
 * Executes person-scoped analysis (schema inspection or read-only SQL query)
 * inside a dedicated bounded Worker thread with an independent wall-clock
 * deadline, abort signal, and V8 heap limit. The server event loop stays
 * responsive and runaway SQL is terminated hard via `worker.terminate()`.
 */
export async function runPersonAnalysis(
  sourceDb: DatabaseSync,
  personId: string,
  options: AnalysisRunOptions = {},
): Promise<
  AnalysisSchemaResult | AnalysisQueryJsonResult | AnalysisQueryCsvResult
> {
  if (options.signal?.aborted) {
    throw new AnalysisQueryError("Query was cancelled before it started.");
  }
  if (options.sql !== undefined) {
    assertSingleSqlStatement(options.sql);
  }

  const location = sourceDb.location();
  const workerData: AnalysisWorkerRequest = {
    ...(location !== null && location.length > 0
      ? { dbPath: location }
      : { serializedDb: sourceDb.serialize() }),
    personId,
    includeRemoved: options.includeRemoved === true,
    ...(options.sql !== undefined && { sql: options.sql }),
    ...(options.format !== undefined && { format: options.format }),
    ...(options.maxRows !== undefined && { maxRows: options.maxRows }),
    ...(options.maxBytes !== undefined && { maxBytes: options.maxBytes }),
  };

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const workerUrl = new URL("./query-worker.ts", import.meta.url);

  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(workerUrl, {
      workerData,
      resourceLimits: {
        maxOldGenerationSizeMb: 128,
        maxYoungGenerationSizeMb: 32,
      },
    });

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate();
      reject(error);
    };

    const onAbort = () => {
      fail(new AnalysisQueryError("Query was cancelled."));
    };

    const timer = setTimeout(() => {
      fail(
        new AnalysisQueryError(
          `Query timed out after ${String(timeoutMs)} ms; simplify the query or filter by date/metric.`,
        ),
      );
    }, timeoutMs);
    timer.unref();

    options.signal?.addEventListener("abort", onAbort, { once: true });

    worker.once("message", (msg: AnalysisWorkerResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (msg.ok) {
        resolve(
          msg.result as
            | AnalysisSchemaResult
            | AnalysisQueryJsonResult
            | AnalysisQueryCsvResult,
        );
      } else if (msg.kind === "not_found") {
        reject(new AnalysisPersonNotFound());
      } else if (msg.kind === "query_error") {
        reject(new AnalysisQueryError(msg.message));
      } else {
        reject(new Error(msg.message));
      }
    });

    worker.once("error", (error) => {
      fail(
        new AnalysisQueryError(
          error instanceof Error ? error.message : String(error),
          { cause: error },
        ),
      );
    });

    worker.once("exit", (code) => {
      if (!settled) {
        fail(
          new AnalysisQueryError(
            code === 0
              ? "Query worker exited without returning a result."
              : `Query worker stopped unexpectedly (exit code ${String(code)}).`,
          ),
        );
      }
    });
  });
}
