// query_health_data: runs read-only SQL SELECT queries against an ephemeral,
// authorizer-locked in-memory SQLite database containing ONLY the active
// person's health record and device data (ADR 0006, ADR 0039). Zero disk writes.
import { Schema } from "effect";
import {
  AnalysisPersonNotFound,
  AnalysisQueryError,
  inspectPersonAnalysis,
  queryPersonAnalysis,
} from "../analysis/query.ts";
import { defineTool, Refusal } from "./registry.ts";

export const queryHealthData = defineTool({
  name: "query_health_data",
  description:
    "Queries ONLY the active person's health record and device data in an ephemeral, read-only, in-memory SQLite database (nothing is written to disk). Tables: profile, tests, results, medicines, doses, visits, conditions, allergies, symptoms, follow_ups, care_events, device_summaries (canonical 1 row per metric/day or metric/15m, newest source wins), device_summaries_raw (per-source), device_readings, device_workouts, sleep_episodes; views: lab_results_view (labs joined with tests), results_view (all results joined with tests), sleep_nights (nightly wake-day aggregates). Omit `sql` to get `reporting_zone`, non-zero `row_counts`, and column schemas. Pass a single read-only `SELECT` query in `sql` for cross-domain joins, multi-month trends, or aggregations; use `format: 'csv'` for compact series to pass to Python. Capped at 500 rows (json) / 2000 rows (csv) and 48 KB.",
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
  run: (input, { store, personId }) => {
    if (!store) return { note: "Rufi has no records yet." };
    if (personId === undefined) {
      throw new Refusal(
        "No person is chosen in Rufi, so health data can't be queried. Ask the user which person they mean.",
      );
    }
    const includeRemoved = input.include_removed === true;
    try {
      if (input.sql === undefined) {
        return inspectPersonAnalysis(store.db, personId, { includeRemoved });
      }
      return queryPersonAnalysis(store.db, personId, input.sql, {
        includeRemoved,
        ...(input.format !== undefined && { format: input.format }),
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
