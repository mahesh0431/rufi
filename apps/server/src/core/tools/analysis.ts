// prepare_analysis_data: exports a fresh, person-scoped, read-only SQLite
// snapshot (snapshot.sqlite) in the agent's working directory for arbitrary
// cross-domain SQL/Python analysis without MCP pagination loops (ADR 0006).
import { join } from "node:path";
import { Schema } from "effect";
import {
  exportPersonSnapshot,
  SnapshotPersonNotFound,
} from "../analysis/snapshot.ts";
import { defineTool, Refusal } from "./registry.ts";

const SNAPSHOT_FILE = "snapshot.sqlite";

export const prepareAnalysisData = defineTool({
  name: "prepare_analysis_data",
  description:
    "Exports a fresh, read-only (`0444`) SQLite snapshot (`snapshot.sqlite`) in your working directory containing ONLY the active person's health record and device data (profile, tests, results, medicines, doses, visits, conditions, allergies, symptoms, follow_ups, care_events, device_summaries, device_readings, device_workouts, sleep_episodes, plus `lab_results_view` and `sleep_nights` views). Use this once before cross-domain, multi-month, or statistical Python/SQL analysis instead of paginating MCP reads. Returns the file path, `generated_at`, `reporting_zone`, non-zero `row_counts`, and one-line column schemas for non-empty tables/views. Read-only snapshot; re-call after new saves.",
  input: Schema.Struct({
    include_removed: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Include removed/superseded records and cleared/superseded dose logs (default false).",
      }),
    ),
  }),
  callers: "model",
  readOnly: true,
  destructive: false,
  examples: [{}, { include_removed: true }],
  run: async (input, { store, personId, workDir }) => {
    if (!store) return { note: "Rufi has no records yet." };
    if (personId === undefined) {
      const people = await store.query
        .selectFrom("people")
        .select("display_name")
        .orderBy("display_name")
        .execute();
      if (people.length === 0) return { note: "Rufi has no people yet." };
      throw new Refusal(
        `No person is chosen in Rufi, so the analysis snapshot can't be prepared. Ask the user which person they mean: ${people.map((p) => p.display_name).join(", ")}.`,
      );
    }
    if (workDir === undefined) {
      throw new Refusal(
        "No working folder is available to write snapshot.sqlite.",
      );
    }
    try {
      return exportPersonSnapshot(
        store.db,
        personId,
        join(workDir, SNAPSHOT_FILE),
        { includeRemoved: input.include_removed === true },
      );
    } catch (error) {
      if (error instanceof SnapshotPersonNotFound) {
        throw new Refusal(error.message);
      }
      throw error;
    }
  },
});
