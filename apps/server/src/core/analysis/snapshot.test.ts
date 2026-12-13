// Empirical verification for prepare_analysis_data & exportPersonSnapshot:
// 1. Airtight 2-person isolation across every table, view, and raw SQLite bytes.
// 2. Read-only (0o444) enforcement, zero sidecars, symlink safety, and clean
//    atomic re-export after record updates.
// 3. Real 365-day cross-domain benchmark comparing paginated MCP tools (Before)
//    vs. 1 prepare_analysis_data call + 1 Python sqlite3 query (After) with
//    exact numerical parity.
// 4. Deferred Claude loading (_meta["anthropic/alwaysLoad"]: false) and clean
//    Codex schema (no $defs, no unknown).
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { localToUtcMs } from "../devices/sleep.ts";
import { databasePath, openReadOnly, openWritable } from "../store/database.ts";
import { specOf } from "../tools/registry.ts";
import { CHAT_TOOLS, forAgent, TOOLS } from "../tools/tools.ts";
import { agentDoor } from "../../server/door.ts";
import { mcpEndpoint, mcpKeys, serveMcp } from "../../server/mcp.ts";
import { listTools } from "../../../tests/mcp-client.ts";
import { exportPersonSnapshot, type SnapshotResult } from "./snapshot.ts";

const IST = "Asia/Kolkata";
const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_DAY = "2025-10-01";

function addDays(day: string, delta: number): string {
  const ms = Date.parse(`${day}T00:00:00Z`) + delta * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

const RAVI_SENTINELS = [
  "ravi",
  "Ravi Fictional",
  "RAVI_SENTINEL_PROFILE_1981",
  "RAVI_SENTINEL_TEST_LDL",
  "RAVI_SENTINEL_RESULT_188",
  "RAVI_SENTINEL_MED_STATIN",
  "RAVI_SENTINEL_DOSE_LOG",
  "RAVI_SENTINEL_VISIT_CARDIO",
  "RAVI_SENTINEL_CONDITION_HTN",
  "RAVI_SENTINEL_ALLERGY_PENICILLIN",
  "RAVI_SENTINEL_SYMPTOM_DIZZY",
  "RAVI_SENTINEL_FOLLOWUP_ECHO",
  "RAVI_SENTINEL_CARE_FLU",
  "RAVI_SENTINEL_CHAT_SECRET",
  "RAVI_SENTINEL_TRANSCRIPT_MSG",
  "RAVI_SENTINEL_TOOL_CALL_BODY",
  "RAVI_SENTINEL_DRAFT_TEXT",
  "RAVI_SENTINEL_QUEUE_TEXT",
  "RAVI_SENTINEL_OP_REQ",
  "RAVI_SENTINEL_CHANGE_AFTER",
  "RAVI_SENTINEL_BRIEF_MD",
  "RAVI_SENTINEL_PAIRED_KEY_HASH",
  "RAVI_SENTINEL_DEVICE_SRC",
  "RAVI_SENTINEL_READING_EXT",
  "RAVI_SENTINEL_WORKOUT_EXT",
  "RAVI_SENTINEL_AGENT_ID",
  "RAVI_SENTINEL_DOC_ISSUER",
  "RAVI_SENTINEL_REPORT_NUM",
] as const;

const ASHA_EXCLUDED_SENTINELS = [
  "ASHA_PRIVATE_CHAT_ONLY_991",
  "ASHA_PAIRED_KEY_HASH_992",
  "app-asha-secret-id",
  "ASHA_TOOL_CALL_INTERNAL_993",
  "ASHA_AGENT_ID_994",
  "ASHA_BRIEF_INTERNAL_995",
] as const;

/** Seeds a realistic 2-person 365-day fictional SQLite record. */
function seedTwoPersonDatabase(dbPath: string): {
  ferritinCrossDate: string;
  splitSleepDay: string;
  unstagedSleepDay: string;
  runDays: Set<string>;
} {
  const writer = openWritable(dbPath);
  const runDays = new Set<string>();
  const ferritinCrossDayIndex = 180;
  const ferritinCrossDate = addDays(BASE_DAY, ferritinCrossDayIndex);
  const splitSleepDay = addDays(BASE_DAY, 10);
  const unstagedSleepDay = addDays(BASE_DAY, 15);

  try {
    writer.db.exec("BEGIN");

    // People & profiles
    writer.db.exec(`
      INSERT INTO people (id, display_name) VALUES
        ('asha', 'Asha Fictional'),
        ('ravi', 'Ravi Fictional');
      INSERT INTO profiles (id, person_id, birth_date, sex_for_ranges, blood_group, height, height_unit) VALUES
        ('asha', 'asha', '1988-04-12', 'female', 'O+', 165, 'cm'),
        ('ravi', 'ravi', '1981-09-22', 'male', 'B+', 178, 'cm');
      UPDATE profiles SET birth_date_words = 'RAVI_SENTINEL_PROFILE_1981' WHERE id = 'ravi';

      INSERT INTO settings (key, value) VALUES ('emergency_region', 'IN');

      INSERT INTO chats (id, person_id, created_at) VALUES
        ('chat-asha', 'asha', '2025-10-01T00:00:00.000Z'),
        ('chat-ravi', 'ravi', '2025-10-01T00:00:00.000Z');
      INSERT INTO turns (id, person_id, chat_id, model, status, started_at) VALUES
        ('turn-asha', 'asha', 'chat-asha', 'gpt-6-astra', 'completed', '2025-10-01T00:00:00.000Z'),
        ('turn-ravi', 'ravi', 'chat-ravi', 'gpt-6-astra', 'completed', '2025-10-01T00:00:00.000Z');
      INSERT INTO transcript_entries (id, person_id, chat_id, seq, turn_id, kind, text, revision, created_at, updated_at) VALUES
        ('te-asha', 'asha', 'chat-asha', 1, 'turn-asha', 'message', 'ASHA_PRIVATE_CHAT_ONLY_991', 1, '2025-10-01T00:00:00.000Z', '2025-10-01T00:00:00.000Z'),
        ('te-ravi', 'ravi', 'chat-ravi', 1, 'turn-ravi', 'message', 'RAVI_SENTINEL_TRANSCRIPT_MSG', 1, '2025-10-01T00:00:00.000Z', '2025-10-01T00:00:00.000Z'),
        ('te-brief-asha', 'asha', 'chat-asha', 2, 'turn-asha', 'brief', 'Asha brief line', 2, '2025-10-01T00:01:00.000Z', '2025-10-01T00:01:00.000Z'),
        ('te-brief-ravi', 'ravi', 'chat-ravi', 2, 'turn-ravi', 'brief', 'RAVI_SENTINEL_CHAT_SECRET', 2, '2025-10-01T00:01:00.000Z', '2025-10-01T00:01:00.000Z');
      INSERT INTO tool_calls (id, person_id, chat_id, turn_id, call_id, tool, input, answer, ok, started_at, ended_at) VALUES
        ('tc-asha', 'asha', 'chat-asha', 'turn-asha', 'c-a', 'get_overview', '{}', '{"secret":"ASHA_TOOL_CALL_INTERNAL_993"}', 1, '2025-10-01T00:00:00.000Z', '2025-10-01T00:00:01.000Z'),
        ('tc-ravi', 'ravi', 'chat-ravi', 'turn-ravi', 'c-r', 'get_overview', '{}', '{"secret":"RAVI_SENTINEL_TOOL_CALL_BODY"}', 1, '2025-10-01T00:00:00.000Z', '2025-10-01T00:00:01.000Z');
      INSERT INTO drafts (person_id, chat_id, text, updated_at) VALUES
        ('ravi', 'chat-ravi', 'RAVI_SENTINEL_DRAFT_TEXT', '2025-10-01T00:00:00.000Z');
      INSERT INTO chat_queue (id, person_id, chat_id, origin, text, position, created_at, updated_at) VALUES
        ('q-ravi', 'ravi', 'chat-ravi', 'person', 'RAVI_SENTINEL_QUEUE_TEXT', 1, '2025-10-01T00:00:00.000Z', '2025-10-01T00:00:00.000Z');
      INSERT INTO operations (id, seq, person_id, origin, chat_id, call_id, request, created_at) VALUES
        ('op-ravi', 1, 'ravi', 'chat', 'chat-ravi', 'call-r1', '{"note":"RAVI_SENTINEL_OP_REQ"}', '2025-10-01T00:00:00.000Z');
      INSERT INTO record_changes (operation_id, seq, person_id, kind, record_id, action, after) VALUES
        ('op-ravi', 1, 'ravi', 'symptom', 'sym-ravi', 'add', '{"name":"RAVI_SENTINEL_CHANGE_AFTER"}');
      INSERT INTO briefs (id, person_id, chat_id, turn_id, call_id, markdown, record_version, cited, created_at) VALUES
        ('te-brief-asha', 'asha', 'chat-asha', 'turn-asha', 'cb-a', 'ASHA_BRIEF_INTERNAL_995', 1, '[]', '2025-10-01T00:01:00.000Z'),
        ('te-brief-ravi', 'ravi', 'chat-ravi', 'turn-ravi', 'cb-r', 'RAVI_SENTINEL_BRIEF_MD', 1, '[]', '2025-10-01T00:01:00.000Z');
      INSERT INTO agent_owners (agent_id, person_id, chat_id, root, created_at) VALUES
        ('ASHA_AGENT_ID_994', 'asha', 'chat-asha', 1, '2025-10-01T00:00:00.000Z'),
        ('RAVI_SENTINEL_AGENT_ID', 'ravi', 'chat-ravi', 1, '2025-10-01T00:00:00.000Z');
      INSERT INTO agent_conversations (person_id, chat_id, agent_id, conversation, provider, ref, created_at) VALUES
        ('ravi', 'chat-ravi', 'RAVI_SENTINEL_AGENT_ID', 1, 'codex', 'thr-ravi', '2025-10-01T00:00:00.000Z');
      INSERT INTO reminder_settings (person_id, show, ring) VALUES
        ('ravi', 'names', 'iphone');
      INSERT INTO files (id, size, media_type, created_at) VALUES
        ('file-ravi', 123, 'application/pdf', '2025-10-01T00:00:00.000Z');
      INSERT INTO documents (id, person_id, added_at, added_from, issuer, sent_at) VALUES
        ('doc-ravi', 'ravi', '2025-10-01T00:00:00.000Z', 'chat', 'RAVI_SENTINEL_DOC_ISSUER', '2025-10-01T00:00:00.000Z');
      INSERT INTO reports (id, person_id, document_id, issuer, report_number, collected) VALUES
        ('rep-ravi', 'ravi', 'doc-ravi', 'RAVI_SENTINEL_DOC_ISSUER', 'RAVI_SENTINEL_REPORT_NUM', '2025-10-01');

      -- Paired apps & device sources
      INSERT INTO paired_apps (id, person_id, kind, name, key_sha256, paired_at) VALUES
        ('app-asha-secret-id', 'asha', 'iphone', 'Asha iPhone', 'ASHA_PAIRED_KEY_HASH_992', '2025-10-01T00:00:00.000Z'),
        ('app-ravi-secret-id', 'ravi', 'iphone', 'Ravi iPhone', 'RAVI_SENTINEL_PAIRED_KEY_HASH', '2025-10-01T00:00:00.000Z');
      INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone, paired_app_id) VALUES
        ('src-asha', 'asha', 'apple_health', 'Asha Watch', '2025-10-01T00:00:00.000Z', '2026-09-30T10:00:00.000Z', '${IST}', 'app-asha-secret-id'),
        ('RAVI_SENTINEL_DEVICE_SRC', 'ravi', 'apple_health', 'Ravi Watch', '2025-10-01T00:00:00.000Z', '2026-09-30T10:00:00.000Z', '${IST}', 'app-ravi-secret-id');

      -- Tests & Results
      INSERT INTO tests (id, person_id, name, section, unit) VALUES
        ('tst-ferritin', 'asha', 'Ferritin', 'Iron Studies', 'ng/mL'),
        ('tst-hba1c', 'asha', 'HbA1c', 'Diabetes', '%'),
        ('tst-ravi-ldl', 'ravi', 'RAVI_SENTINEL_TEST_LDL', 'Lipids', 'mg/dL');

      -- Asha Ferritin progression (crosses >50 on ferritinCrossDate, plus superseded & removed rows)
      INSERT INTO results (id, person_id, category, test_name, test_id, test_number, value_text, value_number, unit, reference_range, flag_text, measured_at, entered_at, replaces_id, removed) VALUES
        ('res-fer-1', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 18, '18', 18, 'ng/mL', '15-150', NULL, '${addDays(BASE_DAY, 10)}', '2025-10-12T08:00:00Z', NULL, 0),
        ('res-fer-2-old', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 32, '32', 32, 'ng/mL', '15-150', NULL, '${addDays(BASE_DAY, 90)}', '2025-12-30T08:00:00Z', NULL, 0),
        ('res-fer-2-new', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 34, '34', 34, 'ng/mL', '15-150', NULL, '${addDays(BASE_DAY, 90)}', '2025-12-31T08:00:00Z', 'res-fer-2-old', 0),
        ('res-fer-3', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 56, '56', 56, 'ng/mL', '15-150', NULL, '${ferritinCrossDate}', '2026-03-31T08:00:00Z', NULL, 0),
        ('res-fer-4', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 74, '74', 74, 'ng/mL', '15-150', NULL, '${addDays(BASE_DAY, 300)}', '2026-07-29T08:00:00Z', NULL, 0),
        ('res-fer-removed', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 999, '999', 999, 'ng/mL', '15-150', 'High', '${addDays(BASE_DAY, 50)}', '2025-11-21T08:00:00Z', NULL, 1),
        ('res-hba1c', 'asha', 'lab', 'HbA1c', 'tst-hba1c', 5.4, '5.4', 5.4, '%', '4.0-5.6', NULL, '${addDays(BASE_DAY, 200)}', '2026-04-20T08:00:00Z', NULL, 0),
        ('res-ravi-ldl', 'ravi', 'lab', 'LDL', 'tst-ravi-ldl', 188, 'RAVI_SENTINEL_RESULT_188', 188, 'mg/dL', '<100', 'High', '2026-01-15', '2026-01-16T08:00:00Z', NULL, 0);

      -- Medicines & Doses
      INSERT INTO medicine_uses (id, person_id, name, strength, directions, status, started, times, remind, removed) VALUES
        ('med-iron', 'asha', 'Ferrous Bisglycinate', '25 mg', '1 capsule every morning', 'current', '${BASE_DAY}', '["08:00"]', 1, 0),
        ('med-asha-removed', 'asha', 'Old Removed Med', '10 mg', 'once daily', 'stopped', '${BASE_DAY}', '["20:00"]', 0, 1),
        ('med-ravi', 'ravi', 'RAVI_SENTINEL_MED_STATIN', '20 mg', 'at night', 'current', '${BASE_DAY}', '["21:00"]', 1, 0);

      INSERT INTO dose_log (id, person_id, medicine_use_id, dose_at, state, taken_at, logged_at, received_at, logged_by) VALUES
        ('dl-a-1', 'asha', 'med-iron', '2025-10-02T08:00', 'taken', '2025-10-02T02:35:00Z', '2025-10-02T02:36:00Z', '2025-10-02T02:36:01Z', 'app:app-asha-secret-id'),
        ('dl-a-2', 'asha', 'med-iron', '2025-10-03T08:00', 'skipped', NULL, '2025-10-03T04:00:00Z', '2025-10-03T04:00:01Z', 'mac'),
        ('dl-a-3-taken', 'asha', 'med-iron', '2025-10-04T08:00', 'taken', '2025-10-04T02:30:00Z', '2025-10-04T02:31:00Z', '2025-10-04T02:31:01Z', 'mac'),
        ('dl-a-3-cleared', 'asha', 'med-iron', '2025-10-04T08:00', 'cleared', NULL, '2025-10-04T02:40:00Z', '2025-10-04T02:40:01Z', 'mac'),
        ('RAVI_SENTINEL_DOSE_LOG', 'ravi', 'med-ravi', '2025-10-02T21:00', 'taken', '2025-10-02T15:35:00Z', '2025-10-02T15:36:00Z', '2025-10-02T15:36:01Z', 'app:app-ravi-secret-id');

      -- Visits, Conditions, Allergies, Symptoms, Follow-ups, Care events, None known
      INSERT INTO visits (id, person_id, setting, date, doctor, place, reason, as_written, removed) VALUES
        ('vis-asha', 'asha', 'outpatient', '2025-10-15', 'Dr. Meera Fictional', 'Lakeview Clinic', 'Iron check', 'Start gentle iron.', 0),
        ('vis-ravi', 'ravi', 'outpatient', '2025-10-15', 'Dr. X', 'Clinic', 'RAVI_SENTINEL_VISIT_CARDIO', 'RAVI_SENTINEL_VISIT_CARDIO', 0);
      INSERT INTO conditions (id, person_id, name, certainty, status, recognised, removed) VALUES
        ('cond-asha', 'asha', 'Iron deficiency', 'diagnosed', 'ongoing', '2025-10-15', 0),
        ('cond-ravi', 'ravi', 'RAVI_SENTINEL_CONDITION_HTN', 'diagnosed', 'ongoing', '2024-01-01', 0);
      INSERT INTO allergies (id, person_id, substance, reaction, status, certainty, removed) VALUES
        ('all-asha', 'asha', 'Dust mites', 'Sneezing', 'active', 'confirmed', 0),
        ('all-ravi', 'ravi', 'RAVI_SENTINEL_ALLERGY_PENICILLIN', 'Rash', 'active', 'confirmed', 0);
      INSERT INTO symptoms (id, person_id, name, status, onset, severity, removed) VALUES
        ('sym-asha', 'asha', 'Fatigue', 'resolved', '2025-09-20', 'mild', 0),
        ('sym-ravi', 'ravi', 'RAVI_SENTINEL_SYMPTOM_DIZZY', 'ongoing', '2025-09-20', 'moderate', 0);
      INSERT INTO follow_ups (id, person_id, title, due, status, removed) VALUES
        ('fu-asha', 'asha', 'Recheck ferritin', '2026-10-15', 'open', 0),
        ('fu-ravi', 'ravi', 'RAVI_SENTINEL_FOLLOWUP_ECHO', '2026-10-15', 'open', 0);
      INSERT INTO care_events (id, person_id, type, name, status, date, removed) VALUES
        ('ce-asha', 'asha', 'immunisation', 'Influenza vaccine', 'done', '2025-11-01', 0),
        ('ce-ravi', 'ravi', 'immunisation', 'RAVI_SENTINEL_CARE_FLU', 'done', '2025-11-01', 0);
      INSERT INTO none_known (id, person_id, category, asserted, removed) VALUES
        ('nk-ravi', 'ravi', 'allergies', '2025-10-01', 0);
    `);

    // 365 days of Asha device data + Ravi device data
    const insSummary = writer.db.prepare(`
      INSERT INTO device_summaries (
        person_id, source_id, metric, grain, start_ms, end_ms, local_date,
        utc_offset, sum, avg, min, max, sample_count
      ) VALUES (?, ?, ?, 'day', ?, ?, ?, 330, ?, ?, ?, ?, ?)
    `);
    const insReading = writer.db.prepare(`
      INSERT INTO device_readings (
        person_id, system, external_id, source_id, metric, start_ms, end_ms,
        utc_offset, value, label, producer_id, producer_name
      ) VALUES (?, 'apple_health', ?, ?, ?, ?, ?, 330, ?, ?, ?, ?)
    `);
    const insWorkout = writer.db.prepare(`
      INSERT INTO device_workouts (
        person_id, system, external_id, source_id, activity, start_ms, end_ms,
        duration_s, utc_offset, distance_m, active_energy_kcal, avg_hr, max_hr,
        indoor, producer_id, producer_name
      ) VALUES (?, 'apple_health', ?, ?, ?, ?, ?, ?, 330, ?, ?, ?, ?, 0, 'com.apple.watch', 'Apple Watch')
    `);

    for (let i = 0; i < 365; i++) {
      const day = addDays(BASE_DAY, i);
      const dayStartMs = localToUtcMs(`${day}T00:00`, IST);
      const dayEndMs = dayStartMs + DAY_MS;
      const isPost = day >= ferritinCrossDate;

      // Deterministic, realistic shift after Ferritin crossed 50:
      // Pre: RHR ~64 bpm, HRV ~44 ms, deep sleep ~62 min
      // Post: RHR ~58 bpm, HRV ~54 ms, deep sleep ~84 min
      const jitter = (i % 7) - 3; // -3..+3
      const rhr = (isPost ? 58 : 64) + jitter * 0.5;
      const hrv = (isPost ? 54 : 44) + jitter;

      insSummary.run(
        "asha",
        "src-asha",
        "resting_heart_rate",
        dayStartMs,
        dayEndMs,
        day,
        null,
        rhr,
        rhr - 1,
        rhr + 1,
        1,
      );
      insSummary.run(
        "asha",
        "src-asha",
        "hrv_sdnn",
        dayStartMs,
        dayEndMs,
        day,
        null,
        hrv,
        hrv - 4,
        hrv + 4,
        5,
      );

      // Sleep ending on wake_date = day (started previous night at 23:00 IST)
      const prevDay = addDays(day, -1);
      const bedStartMs = localToUtcMs(`${prevDay}T23:00`, IST);
      if (day === unstagedSleepDay) {
        // Unstaged night: deep_min must be NULL, not 0!
        insReading.run(
          "asha",
          `slp-unspec-${String(i)}`,
          "src-asha",
          "sleep",
          bedStartMs,
          bedStartMs + 420 * 60_000,
          null,
          "asleep_unspecified",
          "com.thirdparty",
          "Third Party",
        );
      } else {
        const deepMin = (isPost ? 84 : 62) + (i % 5) * 2;
        const remMin = 95;
        const coreMin = 240;
        const deepEnd = bedStartMs + deepMin * 60_000;
        const coreEnd = deepEnd + coreMin * 60_000;
        const remEnd = coreEnd + remMin * 60_000;
        insReading.run(
          "asha",
          `slp-deep-${String(i)}`,
          "src-asha",
          "sleep",
          bedStartMs,
          deepEnd,
          null,
          "deep",
          "com.apple.watch",
          "Apple Watch",
        );
        insReading.run(
          "asha",
          `slp-core-${String(i)}`,
          "src-asha",
          "sleep",
          deepEnd,
          coreEnd,
          null,
          "core",
          "com.apple.watch",
          "Apple Watch",
        );
        insReading.run(
          "asha",
          `slp-rem-${String(i)}`,
          "src-asha",
          "sleep",
          coreEnd,
          remEnd,
          null,
          "rem",
          "com.apple.watch",
          "Apple Watch",
        );
        if (day === splitSleepDay) {
          // Afternoon nap (90 min core + 15 min deep) on the same wake_date
          const napStart = localToUtcMs(`${day}T14:00`, IST);
          insReading.run(
            "asha",
            `slp-nap-deep-${String(i)}`,
            "src-asha",
            "sleep",
            napStart,
            napStart + 15 * 60_000,
            null,
            "deep",
            "com.apple.watch",
            "Apple Watch",
          );
          insReading.run(
            "asha",
            `slp-nap-core-${String(i)}`,
            "src-asha",
            "sleep",
            napStart + 15 * 60_000,
            napStart + 105 * 60_000,
            null,
            "core",
            "com.apple.watch",
            "Apple Watch",
          );
        }
      }

      // Run workouts ~3x per week (every 3rd day -> ~122 run days)
      if (i % 3 === 0) {
        runDays.add(day);
        const runStart = localToUtcMs(`${day}T06:30`, IST);
        insWorkout.run(
          "asha",
          `wk-run-${String(i)}`,
          "src-asha",
          "running",
          runStart,
          runStart + 35 * 60_000,
          2100,
          5500,
          360,
          152,
          171,
        );
      } else if (i % 5 === 0) {
        // Non-run workout (yoga) — must NOT be excluded when filtering run days!
        const yogaStart = localToUtcMs(`${day}T18:00`, IST);
        insWorkout.run(
          "asha",
          `wk-yoga-${String(i)}`,
          "src-asha",
          "yoga",
          yogaStart,
          yogaStart + 45 * 60_000,
          2700,
          null,
          120,
          98,
          115,
        );
      }
    }

    // Ravi device data (must NEVER appear in Asha's snapshot!)
    const raviDayStart = localToUtcMs("2026-01-15T00:00", IST);
    insSummary.run(
      "ravi",
      "RAVI_SENTINEL_DEVICE_SRC",
      "resting_heart_rate",
      raviDayStart,
      raviDayStart + DAY_MS,
      "2026-01-15",
      null,
      79,
      75,
      83,
      1,
    );
    insReading.run(
      "ravi",
      "RAVI_SENTINEL_READING_EXT",
      "RAVI_SENTINEL_DEVICE_SRC",
      "weight",
      raviDayStart + 3600_000,
      raviDayStart + 3600_000,
      82.5,
      null,
      "com.ravi.scale",
      "Ravi Scale",
    );
    insWorkout.run(
      "ravi",
      "RAVI_SENTINEL_WORKOUT_EXT",
      "RAVI_SENTINEL_DEVICE_SRC",
      "running",
      raviDayStart + 7200_000,
      raviDayStart + 9000_000,
      1800,
      4000,
      280,
      160,
      178,
    );

    writer.db.exec(`
      INSERT INTO device_sync (person_id, source_id, metric, synced_at, history_from, backfill_done) VALUES
        ('asha', 'src-asha', 'resting_heart_rate', '2026-09-30T10:00:00.000Z', '${BASE_DAY}', 1),
        ('asha', 'src-asha', 'hrv_sdnn', '2026-09-30T10:00:00.000Z', '${BASE_DAY}', 1),
        ('asha', 'src-asha', 'sleep', '2026-09-30T10:00:00.000Z', '${BASE_DAY}', 1),
        ('asha', 'src-asha', 'workout', '2026-09-30T10:00:00.000Z', '${BASE_DAY}', 1),
        ('ravi', 'RAVI_SENTINEL_DEVICE_SRC', 'resting_heart_rate', '2026-09-30T10:00:00.000Z', '2026-01-15', 1);
    `);

    writer.db.exec("COMMIT");
  } finally {
    writer.close();
  }

  return { ferritinCrossDate, splitSleepDay, unstagedSleepDay, runDays };
}

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("prepare_analysis_data & exportPersonSnapshot", () => {
  it("enforces airtight 2-person isolation across every table, view, and raw SQLite bytes", async () => {
    const home = makeTempDir("rufi-snap-iso-");
    const workDir = join(home, "ai");
    const dbPath = databasePath(home);
    const { splitSleepDay, unstagedSleepDay } = seedTwoPersonDatabase(dbPath);
    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected read-only store");

    try {
      const call = forAgent(
        () => ({ store: reader, personId: "asha", workDir }),
        () => undefined,
      ).call;

      // Rejects AI-supplied person spoofing via strict schema.
      const spoofed = await call("prepare_analysis_data", { person: "ravi" });
      expect(spoofed.ok).toBe(false);

      // Refuses when no person is chosen in a multi-person DB.
      const noPerson = await forAgent(
        () => ({ store: reader, personId: undefined, workDir }),
        () => undefined,
      ).call("prepare_analysis_data", {});
      expect(noPerson.ok).toBe(false);

      const answer = await call("prepare_analysis_data", {});
      expect(answer.ok).toBe(true);
      const parsed = JSON.parse(answer.text) as {
        ok: true;
        result: SnapshotResult;
      };
      const snap = parsed.result;
      expect(snap.path).toBe(join(workDir, "snapshot.sqlite"));
      expect(snap.reporting_zone).toBe(IST);
      expect(snap.include_removed).toBe(false);
      expect(snap.row_counts["sleep_nights"]).toBe(365);
      expect(snap.row_counts["sleep_episodes"]).toBe(366); // 365 main + 1 nap
      expect(snap.row_counts["results"]).toBe(5); // excludes superseded & removed
      expect(snap.row_counts["doses"]).toBe(2); // taken + skipped; excludes taken->cleared undo!
      expect(Object.keys(snap.tables)).toEqual(
        expect.arrayContaining([
          "profile",
          "tests",
          "results",
          "medicines",
          "doses",
          "device_summaries",
          "device_readings",
          "device_workouts",
          "sleep_episodes",
          "lab_results_view",
          "sleep_nights",
        ]),
      );

      // 1. Verify forbidden tables NEVER exist in snapshot.sqlite.
      const out = new DatabaseSync(snap.path, { readOnly: true });
      try {
        const objects = out
          .prepare(
            "SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name",
          )
          .all() as { type: string; name: string }[];
        const names = new Set(objects.map((o) => o.name));
        for (const forbidden of [
          "people",
          "paired_apps",
          "chats",
          "turns",
          "transcript_entries",
          "tool_calls",
          "drafts",
          "chat_queue",
          "operations",
          "record_changes",
          "record_sources",
          "briefs",
          "agent_owners",
          "agent_conversations",
          "agent_cursor",
          "settings",
          "files",
          "documents",
          "document_pages",
          "device_sources",
          "device_sync",
        ]) {
          expect(names.has(forbidden), `forbidden table ${forbidden}`).toBe(
            false,
          );
        }

        // 2. Scan EVERY row of EVERY table & view for any Ravi or excluded sentinel.
        const allTextParts: string[] = [];
        for (const obj of objects) {
          const rows = out.prepare(`SELECT * FROM "${obj.name}"`).all();
          allTextParts.push(JSON.stringify(rows));
        }
        const combinedSqlDump = allTextParts.join("\n");
        for (const sentinel of [
          ...RAVI_SENTINELS,
          ...ASHA_EXCLUDED_SENTINELS,
        ]) {
          expect(
            combinedSqlDump,
            `SQL dump must not contain ${sentinel}`,
          ).not.toContain(sentinel);
        }

        // 3. Verify split-shift sleep & unstaged sleep semantics in sleep_nights.
        const splitRow = out
          .prepare("SELECT * FROM sleep_nights WHERE wake_date = ?")
          .get(splitSleepDay) as Record<string, number | string | null>;
        expect(splitRow["episodes"]).toBe(2);
        expect(splitRow["nap_count"]).toBe(1);
        expect(splitRow["nap_asleep_min"]).toBe(105);
        expect(
          Number(splitRow["total_asleep_min"]) -
            Number(splitRow["main_asleep_min"]),
        ).toBeCloseTo(105, 5);
        expect(
          Number(splitRow["deep_min"]) - Number(splitRow["main_deep_min"]),
        ).toBeCloseTo(15, 5);

        const unstagedRow = out
          .prepare("SELECT * FROM sleep_nights WHERE wake_date = ?")
          .get(unstagedSleepDay) as Record<string, number | string | null>;
        expect(unstagedRow["main_asleep_min"]).toBe(420);
        expect(unstagedRow["deep_min"]).toBeNull();
        expect(unstagedRow["main_deep_min"]).toBeNull();
        expect(unstagedRow["core_min"]).toBeNull();
        expect(unstagedRow["rem_min"]).toBeNull();

        // 4. Verify paired_app_id was normalized to 'iphone' in doses.
        const doseRows = out
          .prepare("SELECT logged_by, state FROM doses ORDER BY dose_at")
          .all() as { logged_by: string; state: string }[];
        expect(doseRows).toEqual([
          { logged_by: "iphone", state: "taken" },
          { logged_by: "mac", state: "skipped" },
        ]);
      } finally {
        out.close();
      }

      // 5. Scan RAW SQLite file bytes for ZERO leakage of any Ravi or excluded string!
      const rawBytes = readFileSync(snap.path);
      for (const sentinel of [...RAVI_SENTINELS, ...ASHA_EXCLUDED_SENTINELS]) {
        expect(
          rawBytes.includes(Buffer.from(sentinel, "utf8")),
          `raw SQLite bytes must not contain ${sentinel}`,
        ).toBe(false);
      }

      // 6. Verify include_removed: true includes removed/superseded/cleared rows
      //    while STILL leaking zero Ravi bytes.
      const withRemoved = await call("prepare_analysis_data", {
        include_removed: true,
      });
      expect(withRemoved.ok).toBe(true);
      const remSnap = (
        JSON.parse(withRemoved.text) as { ok: true; result: SnapshotResult }
      ).result;
      expect(remSnap.include_removed).toBe(true);
      expect(remSnap.row_counts["results"]).toBe(7); // +1 superseded +1 removed
      expect(remSnap.row_counts["medicines"]).toBe(2); // +1 removed
      expect(remSnap.row_counts["doses"]).toBe(4); // +taken +cleared
      const rawBytesRemoved = readFileSync(remSnap.path);
      for (const sentinel of [...RAVI_SENTINELS, ...ASHA_EXCLUDED_SENTINELS]) {
        expect(
          rawBytesRemoved.includes(Buffer.from(sentinel, "utf8")),
          `include_removed raw bytes must not contain ${sentinel}`,
        ).toBe(false);
      }
    } finally {
      reader.close();
    }
  });

  it("writes a 0444 read-only file with no sidecars, rejects SQL writes, resists symlinks, and re-exports atomically", () => {
    const home = makeTempDir("rufi-snap-ro-");
    const workDir = join(home, "ai");
    const dbPath = databasePath(home);
    seedTwoPersonDatabase(dbPath);
    const snapPath = join(workDir, "snapshot.sqlite");

    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected store");
    try {
      // Symlink safety: plant a symlink at snapshot.sqlite pointing to a canary file outside workDir.
      const canaryPath = join(home, "canary.txt");
      writeFileSync(canaryPath, "CANARY_UNTOUCHED", "utf8");
      const first = exportPersonSnapshot(reader.db, "asha", snapPath);
      expect(first.row_counts["symptoms"]).toBe(1);

      // Verify file mode is strictly 0444 and no sidecars exist.
      expect(statSync(snapPath).mode & 0o777).toBe(0o444);
      expect(lstatSync(snapPath).isSymbolicLink()).toBe(false);
      expect(existsSync(`${snapPath}-wal`)).toBe(false);
      expect(existsSync(`${snapPath}-shm`)).toBe(false);
      expect(existsSync(`${snapPath}-journal`)).toBe(false);

      // Verify SQLite writes fail cleanly (Node sqlite + Python sqlite3).
      const direct = new DatabaseSync(snapPath);
      try {
        expect(() => {
          direct.exec(
            "INSERT INTO symptoms (id, name, status, removed) VALUES ('bad', 'Hack', 'ongoing', 0)",
          );
        }).toThrow(/readonly/i);
        expect(() => {
          direct.exec("DELETE FROM profile");
        }).toThrow(/readonly/i);
      } finally {
        direct.close();
      }

      const pyWriteCheck = execFileSync(
        "python3",
        [
          "-c",
          `import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
try:
    conn.execute("DELETE FROM profile")
    conn.commit()
    print("UNEXPECTED_WRITE")
except sqlite3.OperationalError as e:
    print("BLOCKED:" + str(e))
finally:
    conn.close()`,
          snapPath,
        ],
        { encoding: "utf8" },
      ).trim();
      expect(pyWriteCheck).toMatch(/^BLOCKED:.*readonly/i);

      // Replace snapshot.sqlite with a symlink to canaryPath; re-export must unlink
      // the symlink itself, leave canaryPath intact, and write a new 0444 file.
      rmSync(snapPath);
      symlinkSync(canaryPath, snapPath);
      expect(lstatSync(snapPath).isSymbolicLink()).toBe(true);

      // Also add a new symptom in the source DB to prove re-export picks up fresh rows.
      const writer = openWritable(dbPath);
      try {
        writer.db.exec(`
          INSERT INTO symptoms (id, person_id, name, status, onset, removed)
          VALUES ('sym-asha-2', 'asha', 'Mild headache', 'ongoing', '2026-09-25', 0);
        `);
      } finally {
        writer.close();
      }

      const second = exportPersonSnapshot(reader.db, "asha", snapPath);
      expect(readFileSync(canaryPath, "utf8")).toBe("CANARY_UNTOUCHED");
      expect(lstatSync(snapPath).isSymbolicLink()).toBe(false);
      expect(statSync(snapPath).mode & 0o777).toBe(0o444);
      expect(second.row_counts["symptoms"]).toBe(2);

      // Re-exporting directly over an existing 0444 snapshot succeeds with no EACCES.
      const third = exportPersonSnapshot(reader.db, "asha", snapPath);
      expect(statSync(snapPath).mode & 0o777).toBe(0o444);
      expect(third.row_counts["symptoms"]).toBe(2);
    } finally {
      reader.close();
    }
  });

  it("outperforms paginated MCP reads on a 365-day cross-domain analysis with exact numeric parity", async () => {
    const home = makeTempDir("rufi-snap-bench-");
    const workDir = join(home, "ai");
    const dbPath = databasePath(home);
    const { ferritinCrossDate } = seedTwoPersonDatabase(dbPath);
    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected store");

    const callTool = async (name: string, input: unknown) => {
      const answer = await forAgent(
        () => ({ store: reader, personId: "asha", workDir }),
        () => undefined,
      ).call(name, input);
      expect(answer.ok, `${name} failed: ${answer.text}`).toBe(true);
      return {
        bytes: Buffer.byteLength(answer.text, "utf8"),
        result: (
          JSON.parse(answer.text) as {
            ok: true;
            result: Record<string, unknown>;
          }
        ).result,
      };
    };

    try {
      const fromDay = BASE_DAY;
      const toDay = addDays(BASE_DAY, 364);

      // ── BEFORE: Paginated MCP tools ────────────────────────────────────────
      const beforeStart = performance.now();
      let beforeCalls = 0;
      let beforeBytes = 0;

      // 1. Look up Ferritin's test id via get_records(kind: "test"), then fetch its results.
      const testsRes = await callTool("get_records", { kind: "test" });
      beforeCalls++;
      beforeBytes += testsRes.bytes;
      const testRows = (testsRes.result["records"] ?? []) as {
        id: string;
        name: string;
      }[];
      const ferritinTestId = testRows.find((t) => t.name === "Ferritin")?.id;
      expect(ferritinTestId).toBe("tst-ferritin");

      const labRecords: { value_number: number; measured: string }[] = [];
      let recAfter: string | undefined;
      for (;;) {
        const res = await callTool("get_records", {
          kind: "result",
          test: ferritinTestId,
          ...(recAfter !== undefined && { after: recAfter }),
        });
        beforeCalls++;
        beforeBytes += res.bytes;
        const rows = (res.result["records"] ?? []) as {
          test_number?: number;
          value?: string;
          measured?: string | { date?: string };
          removed?: boolean;
          replaced_by?: string;
        }[];
        for (const r of rows) {
          if (r.removed === true || r.replaced_by !== undefined) continue;
          const measuredDate =
            typeof r.measured === "string" ? r.measured : r.measured?.date;
          if (measuredDate !== undefined) {
            labRecords.push({
              value_number: r.test_number ?? Number(r.value),
              measured: measuredDate,
            });
          }
        }
        const next = res.result["next"] as string | undefined;
        if (!next) break;
        recAfter = next;
      }
      const beforeCrossDate = labRecords
        .filter((r) => r.value_number > 50)
        .map((r) => r.measured)
        .sort()[0];
      expect(beforeCrossDate).toBe(ferritinCrossDate);

      // 2. Fetch 365 days of sleep + resting_heart_rate via get_device_trends (paginated)
      const sleepByDay = new Map<string, number>();
      const rhrByDay = new Map<string, number>();
      let trendAfter: string | undefined;
      for (;;) {
        const res = await callTool("get_device_trends", {
          metrics: ["sleep", "resting_heart_rate"],
          from: fromDay,
          to: toDay,
          by: "day",
          ...(trendAfter !== undefined && { after: trendAfter }),
        });
        beforeCalls++;
        beforeBytes += res.bytes;
        const series = res.result["series"] as Record<
          string,
          Record<string, unknown>[]
        >;
        for (const pt of series["sleep"] ?? []) {
          if (typeof pt["deep_min"] === "number") {
            sleepByDay.set(String(pt["date"]), pt["deep_min"]);
          }
        }
        for (const pt of series["resting_heart_rate"] ?? []) {
          if (typeof pt["avg"] === "number") {
            rhrByDay.set(String(pt["date"]), pt["avg"]);
          }
        }
        if (res.result["complete"] === true) break;
        trendAfter = String(res.result["next"]);
      }

      // 3. Fetch running workouts via get_device_readings (paginated)
      const beforeRunDays = new Set<string>();
      let wkAfter: string | undefined;
      for (;;) {
        const res = await callTool("get_device_readings", {
          kind: "workouts",
          activity: "running",
          from: fromDay,
          to: toDay,
          limit: 300,
          ...(wkAfter !== undefined && { after: wkAfter }),
        });
        beforeCalls++;
        beforeBytes += res.bytes;
        const items = (res.result["items"] ?? []) as { start: string }[];
        for (const item of items) {
          beforeRunDays.add(item.start.slice(0, 10));
        }
        if (res.result["complete"] === true) break;
        wkAfter = String(res.result["next"]);
      }

      const avg = (nums: number[]) =>
        nums.reduce((sum, x) => sum + x, 0) / nums.length;
      const beforePreDeep: number[] = [];
      const beforePostDeep: number[] = [];
      const beforePreRhr: number[] = [];
      const beforePostRhr: number[] = [];

      for (const [day, deep] of sleepByDay) {
        if (beforeRunDays.has(day)) continue;
        if (day < ferritinCrossDate) beforePreDeep.push(deep);
        else beforePostDeep.push(deep);
      }
      for (const [day, rhr] of rhrByDay) {
        if (beforeRunDays.has(day)) continue;
        if (day < ferritinCrossDate) beforePreRhr.push(rhr);
        else beforePostRhr.push(rhr);
      }
      const beforeMs = performance.now() - beforeStart;

      // ── AFTER: 1 prepare_analysis_data call + 1 real Python sqlite3 query ──
      const afterStart = performance.now();
      const snapCall = await callTool("prepare_analysis_data", {});
      const exportMs = performance.now() - afterStart;
      const afterCalls = 1;
      const afterBytes = snapCall.bytes;
      const snapPath = String(snapCall.result["path"]);

      const pyStart = performance.now();
      const pyJson = execFileSync(
        "python3",
        [
          "-c",
          `import json, sqlite3, sys
conn = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
row = conn.execute("""
WITH cross AS (
  SELECT MIN(measured_at) AS cross_date
    FROM lab_results_view
   WHERE test_group = 'Ferritin' AND test_number > 50
),
runs AS (
  SELECT DISTINCT day FROM device_workouts WHERE activity = 'running'
),
sleep_stats AS (
  SELECT
    AVG(CASE WHEN s.wake_date < c.cross_date THEN s.main_deep_min END) AS pre_deep,
    AVG(CASE WHEN s.wake_date >= c.cross_date THEN s.main_deep_min END) AS post_deep,
    COUNT(CASE WHEN s.wake_date < c.cross_date AND s.main_deep_min IS NOT NULL THEN 1 END) AS pre_sleep_n,
    COUNT(CASE WHEN s.wake_date >= c.cross_date AND s.main_deep_min IS NOT NULL THEN 1 END) AS post_sleep_n
  FROM sleep_nights s, cross c
  WHERE s.wake_date NOT IN (SELECT day FROM runs)
),
rhr_stats AS (
  SELECT
    AVG(CASE WHEN d.day < c.cross_date THEN d.avg END) AS pre_rhr,
    AVG(CASE WHEN d.day >= c.cross_date THEN d.avg END) AS post_rhr,
    COUNT(CASE WHEN d.day < c.cross_date THEN 1 END) AS pre_rhr_n,
    COUNT(CASE WHEN d.day >= c.cross_date THEN 1 END) AS post_rhr_n
  FROM device_summaries d, cross c
  WHERE d.metric = 'resting_heart_rate' AND d.grain = 'day'
    AND d.day NOT IN (SELECT day FROM runs)
)
SELECT c.cross_date, s.pre_deep, s.post_deep, s.pre_sleep_n, s.post_sleep_n,
       r.pre_rhr, r.post_rhr, r.pre_rhr_n, r.post_rhr_n
  FROM cross c, sleep_stats s, rhr_stats r
""").fetchone()
conn.close()
print(json.dumps({
  "cross_date": row[0],
  "pre_deep": row[1],
  "post_deep": row[2],
  "pre_sleep_n": row[3],
  "post_sleep_n": row[4],
  "pre_rhr": row[5],
  "post_rhr": row[6],
  "pre_rhr_n": row[7],
  "post_rhr_n": row[8],
}))`,
          snapPath,
        ],
        { encoding: "utf8" },
      );
      const pyMs = performance.now() - pyStart;
      const afterMs = performance.now() - afterStart;

      const pyResult = JSON.parse(pyJson) as {
        cross_date: string;
        pre_deep: number;
        post_deep: number;
        pre_sleep_n: number;
        post_sleep_n: number;
        pre_rhr: number;
        post_rhr: number;
        pre_rhr_n: number;
        post_rhr_n: number;
      };

      // Exact numeric parity between paginated MCP tools and snapshot SQLite!
      expect(pyResult.cross_date).toBe(beforeCrossDate);
      expect(pyResult.pre_sleep_n).toBe(beforePreDeep.length);
      expect(pyResult.post_sleep_n).toBe(beforePostDeep.length);
      expect(pyResult.pre_rhr_n).toBe(beforePreRhr.length);
      expect(pyResult.post_rhr_n).toBe(beforePostRhr.length);
      expect(pyResult.pre_deep).toBeCloseTo(avg(beforePreDeep), 6);
      expect(pyResult.post_deep).toBeCloseTo(avg(beforePostDeep), 6);
      expect(pyResult.pre_rhr).toBeCloseTo(avg(beforePreRhr), 6);
      expect(pyResult.post_rhr).toBeCloseTo(avg(beforePostRhr), 6);

      // Dramatic empirical reduction in MCP roundtrips & wire payload bytes!
      expect(beforeCalls).toBeGreaterThanOrEqual(4);
      expect(afterCalls).toBe(1);
      expect(afterBytes).toBeLessThan(beforeBytes / 10);

      // Emit structured benchmark summary in test stdout for empirical audit.
      console.info(
        JSON.stringify({
          benchmark: "365d-ferritin-deep-sleep-rhr-non-run",
          before: {
            mcp_calls: beforeCalls,
            wire_bytes: beforeBytes,
            elapsed_ms: Number(beforeMs.toFixed(1)),
          },
          after: {
            mcp_calls: afterCalls,
            wire_bytes: afterBytes,
            export_ms: Number(exportMs.toFixed(1)),
            python_query_ms: Number(pyMs.toFixed(1)),
            total_ms: Number(afterMs.toFixed(1)),
          },
          reduction: {
            calls_ratio: `${String(beforeCalls)} -> ${String(afterCalls)}`,
            wire_bytes_saved_pct: Number(
              (((beforeBytes - afterBytes) / beforeBytes) * 100).toFixed(1),
            ),
          },
          parity: pyResult,
        }),
      );
    } finally {
      reader.close();
    }
  });

  it("defers prepare_analysis_data on Claude (_meta alwaysLoad: false) and stays flat for Codex", async () => {
    const keys = mcpKeys();
    let port = 0;
    const served = await serveMcp(
      mcpEndpoint({ keys, port: () => port, log: () => undefined }),
    );
    port = served.port;
    try {
      const specs = TOOLS.filter((t) => t.callers !== "ui").map(specOf);
      const door = agentDoor({
        mcp: { url: () => `http://127.0.0.1:${String(port)}/mcp`, keys },
        specs,
        place: () => Promise.resolve(undefined),
        run: () => Promise.resolve({ ok: true, text: "{}" }),
        log: () => undefined,
      });

      const claudeReg = door.registration("rufi-ai", CHAT_TOOLS, "claude");
      const claudeList = (
        await listTools({
          url: claudeReg.url,
          http_headers: { Authorization: `Bearer ${claudeReg.key}` },
        })
      ).result?.["tools"] as {
        name: string;
        inputSchema: Record<string, unknown>;
        _meta?: Record<string, unknown>;
      }[];
      const claudeTool = claudeList.find(
        (t) => t.name === "prepare_analysis_data",
      );
      expect(claudeTool?._meta).toEqual({ "anthropic/alwaysLoad": false });

      const codexReg = door.registration("rufi-ai-codex", CHAT_TOOLS, "codex");
      const codexList = (
        await listTools({
          url: codexReg.url,
          http_headers: { Authorization: `Bearer ${codexReg.key}` },
        })
      ).result?.["tools"] as {
        name: string;
        inputSchema: Record<string, unknown>;
        _meta?: Record<string, unknown>;
      }[];
      const codexTool = codexList.find(
        (t) => t.name === "prepare_analysis_data",
      );
      expect(codexTool?._meta).toBeUndefined();
      expect(codexTool?.inputSchema).not.toHaveProperty("$defs");
      expect(JSON.stringify(codexTool?.inputSchema)).not.toContain("unknown");
    } finally {
      await served.close();
    }
  });
});
