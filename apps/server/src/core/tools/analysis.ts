// query_health_data: runs read-only SQL SELECT queries against an ephemeral,
// authorizer-locked in-memory SQLite database containing ONLY the active
// person's health record and device data (ADR 0006, ADR 0039) inside a bounded
// worker thread. No shared snapshot file is written to the AI workspace.
import { Schema } from "effect";
import {
  AnalysisPersonNotFound,
  AnalysisQueryError,
  runPersonAnalysis,
} from "../analysis/query.ts";
import { defineTool, Refusal } from "./registry.ts";

export const queryHealthData = defineTool({
  name: "query_health_data",
  description:
    "Queries ONLY the active person's health record and device data in an ephemeral, read-only, in-memory SQLite database (no shared database file is exported to the workspace; as with other chat tools, the query and returned answer are kept in this person's chat tool history). Tables: profile, tests, results, medicines, doses, visits, conditions, allergies, symptoms, follow_ups, care_events, device_summaries (canonical 1 row per metric/day or metric/15m, newest source wins), device_summaries_raw (per-source), device_readings, device_workouts, sleep_episodes; views: lab_results_view (labs joined with tests), results_view (all results joined with tests), sleep_nights (nightly wake-day aggregates). Omit `sql` to get `reporting_zone`, non-zero `row_counts`, and column schemas. Pass a single read-only `SELECT` query in `sql` for cross-domain joins, multi-month trends, or aggregations; use `format: 'csv'` for compact series to pass to Python (in CSV, NULL and empty string both serialize as empty—quote-preserved as \"\" for single-column rows; use 'json' when distinguishing NULL from empty text). Capped at 500 rows (json) / 2000 rows (csv), 48 KB serialized answer, and a 5 s timeout.",
  input: Schema.Struct({
    sql: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Single read-only SQLite SELECT query. Omit to return `reporting_zone`, non-zero `row_counts`, and table/view column schemas.",
      }),
    ),
    format: Schema.optionalKey(
      Schema.Literals(["json", "csv"]).annotate({
        description:
          "Output format when `sql` is given: 'json' (default, compact `{ columns, rows, row_count, truncated }`) or 'csv' (`{ csv, row_count, truncated }`).",
      }),
    ),
    include_removed: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Include soft-removed/superseded records and cleared/superseded dose logs (default false).",
      }),
    ),
  }),
  callers: "model",
  readOnly: true,
  destructive: false,
  activitySummary: true,
  examples: [
    {},
    {
      sql: "SELECT wake_date, main_asleep_min, main_deep_min FROM sleep_nights ORDER BY wake_date DESC LIMIT 30",
    },
    {
      sql: "SELECT day, avg FROM device_summaries WHERE metric = 'resting_heart_rate' AND grain = 'day' ORDER BY day",
      format: "csv",
    },
  ],
  run: async (input, { store, personId, signal }) => {
    if (!store) return { note: "Rufi has no records yet." };
    if (personId === undefined) {
      throw new Refusal(
        "No person is chosen in Rufi, so health data can't be queried. Ask the user which person they mean.",
      );
    }
    const includeRemoved = input.include_removed === true;
    try {
      return await runPersonAnalysis(store.db, personId, {
        includeRemoved,
        ...(input.sql !== undefined && { sql: input.sql }),
        ...(input.format !== undefined && { format: input.format }),
        ...(signal !== undefined && { signal }),
      });
    } catch (error) {
      if (
        error instanceof AnalysisPersonNotFound ||
        error instanceof AnalysisQueryError
      ) {
        throw new Refusal(error.message);
      }
      throw error;
    }
  },
});
