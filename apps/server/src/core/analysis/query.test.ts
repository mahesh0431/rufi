// Empirical verification & regression proofs for query_health_data:
// 1. P0 Person isolation + zero-disk proof (2 people in 1 home, alternating
//    Asha -> Ravi -> Asha, include_removed toggle, zero files in home/ai,
//    reader role exclusion, generic no-person refusal without leaking names).
// 2. P1 Lifecycle / Clear proof (deleting device rows or adding records
//    reflects instantaneously with zero stale cache).
// 3. P1 Security authorizer + single-statement + streaming cap proof
//    (ATTACH, PRAGMA, DML, DDL, transactions, WITH RECURSIVE, load_extension,
//    zeroblob, multi-statement SQL all blocked; streaming row & byte caps).
// 4. P1 Overlapping device sources proof (two sources on the same day at
//    60 & 80 bpm -> canonical avg is 80, not 70; older source still fills
//    gap days; device_summaries_raw retains per-source rows).
// 5. P2 lab_results_view proof (excludes category='measurement', exact
//    row_counts.lab_results_view, while results & results_view include both).
// 6. 365-day cross-domain benchmark (Before: paginated MCP vs. After: 1 JSON
//    SQL call & 1 CSV SQL call with 6-decimal numeric parity).
// 7. Deferred Claude loading (_meta["anthropic/alwaysLoad"]: false) and flat
//    Codex schema (no $defs, no unknown).
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { localToUtcMs } from "../devices/sleep.ts";
import { databasePath, openReadOnly, openWritable } from "../store/database.ts";
import { specOf } from "../tools/registry.ts";
import { CHAT_TOOLS, forAgent, TOOLS } from "../tools/tools.ts";
import { agentDoor } from "../../server/door.ts";
import { mcpEndpoint, mcpKeys, serveMcp } from "../../server/mcp.ts";
import { listTools } from "../../../tests/mcp-client.ts";
import {
  type AnalysisQueryCsvResult,
  type AnalysisQueryJsonResult,
  type AnalysisSchemaResult,
  queryPersonAnalysis,
  runPersonAnalysis,
  withPersonAnalysisDb,
} from "./query.ts";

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
        ('tst-bp', 'asha', 'Blood pressure', 'Vitals', 'mmHg'),
        ('tst-ravi-ldl', 'ravi', 'RAVI_SENTINEL_TEST_LDL', 'Lipids', 'mg/dL');

      -- Asha Ferritin progression (crosses >50 on ferritinCrossDate, plus superseded, removed, and 1 measurement)
      INSERT INTO results (id, person_id, category, test_name, test_id, test_number, value_text, value_number, second_number, test_second_number, unit, reference_range, flag_text, measured_at, entered_at, replaces_id, removed) VALUES
        ('res-fer-1', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 18, '18', 18, NULL, NULL, 'ng/mL', '15-150', NULL, '${addDays(BASE_DAY, 10)}', '2025-10-12T08:00:00Z', NULL, 0),
        ('res-fer-2-old', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 32, '32', 32, NULL, NULL, 'ng/mL', '15-150', NULL, '${addDays(BASE_DAY, 90)}', '2025-12-30T08:00:00Z', NULL, 0),
        ('res-fer-2-new', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 34, '34', 34, NULL, NULL, 'ng/mL', '15-150', NULL, '${addDays(BASE_DAY, 90)}', '2025-12-31T08:00:00Z', 'res-fer-2-old', 0),
        ('res-fer-3', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 56, '56', 56, NULL, NULL, 'ng/mL', '15-150', NULL, '${ferritinCrossDate}', '2026-03-31T08:00:00Z', NULL, 0),
        ('res-fer-4', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 74, '74', 74, NULL, NULL, 'ng/mL', '15-150', NULL, '${addDays(BASE_DAY, 300)}', '2026-07-29T08:00:00Z', NULL, 0),
        ('res-fer-removed', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 999, '999', 999, NULL, NULL, 'ng/mL', '15-150', 'High', '${addDays(BASE_DAY, 50)}', '2025-11-21T08:00:00Z', NULL, 1),
        ('res-hba1c', 'asha', 'lab', 'HbA1c', 'tst-hba1c', 5.4, '5.4', 5.4, NULL, NULL, '%', '4.0-5.6', NULL, '${addDays(BASE_DAY, 200)}', '2026-04-20T08:00:00Z', NULL, 0),
        ('res-bp-home', 'asha', 'measurement', 'Blood pressure', 'tst-bp', 124, '124/80', 124, 80, 80, 'mmHg', NULL, NULL, '${addDays(BASE_DAY, 205)}', '2026-04-25T08:00:00Z', NULL, 0),
        ('res-ravi-ldl', 'ravi', 'lab', 'LDL', 'tst-ravi-ldl', 188, 'RAVI_SENTINEL_RESULT_188', 188, NULL, NULL, 'mg/dL', '<100', 'High', '2026-01-15', '2026-01-16T08:00:00Z', NULL, 0);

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

      // Run workouts ~3x per week (every 3rd day -> 122 run days)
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

    // Ravi device data (must NEVER appear in Asha's queries!)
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

describe("query_health_data & in-memory analytical SQL engine", () => {
  it("P0: enforces 2-person isolation across alternating calls, writes zero disk files, blocks reader role, and uses generic no-person refusal", async () => {
    const home = makeTempDir("rufi-query-iso-");
    const aiDir = join(home, "ai");
    const aiWorkDir = join(aiDir, "work");
    mkdirSync(aiWorkDir, { recursive: true });
    const dbPath = databasePath(home);
    const { splitSleepDay, unstagedSleepDay } = seedTwoPersonDatabase(dbPath);
    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected read-only store");

    try {
      const ashaCall = forAgent(
        () => ({ store: reader, personId: "asha" }),
        () => undefined,
      ).call;
      const raviCall = forAgent(
        () => ({ store: reader, personId: "ravi" }),
        () => undefined,
      ).call;

      // Rejects AI-supplied person spoofing via strict schema.
      const spoofed = await ashaCall("query_health_data", { person: "ravi" });
      expect(spoofed.ok).toBe(false);

      // Generic no-person refusal must NOT leak person display names.
      const noPerson = await forAgent(
        () => ({ store: reader, personId: undefined }),
        () => undefined,
      ).call("query_health_data", {});
      expect(noPerson.ok).toBe(false);
      expect(noPerson.text).not.toContain("Asha Fictional");
      expect(noPerson.text).not.toContain("Ravi Fictional");

      // Reader sub-agent role cannot call query_health_data.
      const readerRoleCall = forAgent(
        () => ({ store: reader, personId: "asha" }),
        () => undefined,
        ["get_documents", "save_reading", "send_agent", "start_agent"],
      ).call;
      const readerAttempt = await readerRoleCall("query_health_data", {
        sql: "SELECT * FROM profile",
      });
      expect(readerAttempt.ok).toBe(false);

      // 1. Asha inspect schema
      const ashaSchemaAns = await ashaCall("query_health_data", {});
      expect(ashaSchemaAns.ok).toBe(true);
      const ashaSchema = (
        JSON.parse(ashaSchemaAns.text) as {
          ok: true;
          result: AnalysisSchemaResult;
        }
      ).result;
      expect(ashaSchema.reporting_zone).toBe(IST);
      expect(ashaSchema.include_removed).toBe(false);
      expect(ashaSchema.row_counts["sleep_nights"]).toBe(365);
      expect(ashaSchema.row_counts["sleep_episodes"]).toBe(366);
      expect(ashaSchema.row_counts["results"]).toBe(6); // 5 labs + 1 measurement
      expect(ashaSchema.row_counts["lab_results_view"]).toBe(5); // labs only!
      expect(ashaSchema.row_counts["results_view"]).toBe(6); // labs + measurement
      expect(ashaSchema.row_counts["doses"]).toBe(2); // excludes cleared undo

      // 2. Alternate: Ravi queries, then Asha queries again (and with include_removed)
      const raviProfileAns = await raviCall("query_health_data", {
        sql: "SELECT name, blood_group FROM profile",
      });
      expect(raviProfileAns.ok).toBe(true);
      const raviProfile = (
        JSON.parse(raviProfileAns.text) as {
          ok: true;
          result: AnalysisQueryJsonResult;
        }
      ).result;
      expect(raviProfile.rows).toEqual([["Ravi Fictional", "B+"]]);
      expect(raviProfileAns.text).not.toContain("Asha Fictional");

      const ashaProfileAns = await ashaCall("query_health_data", {
        sql: "SELECT name, blood_group FROM profile",
      });
      expect(ashaProfileAns.ok).toBe(true);
      const ashaProfile = (
        JSON.parse(ashaProfileAns.text) as {
          ok: true;
          result: AnalysisQueryJsonResult;
        }
      ).result;
      expect(ashaProfile.rows).toEqual([["Asha Fictional", "O+"]]);
      expect(ashaProfileAns.text).not.toContain("Ravi Fictional");

      // 3. Verify forbidden tables NEVER exist and ZERO sentinels leak in Asha's DB
      //    for both include_removed = false and include_removed = true.
      for (const includeRemoved of [false, true]) {
        withPersonAnalysisDb(
          reader.db,
          "asha",
          { includeRemoved },
          ({ db, schema }) => {
            const objects = db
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

            const allTextParts: string[] = [JSON.stringify(schema)];
            for (const obj of objects) {
              const rows = db.prepare(`SELECT * FROM "${obj.name}"`).all();
              allTextParts.push(JSON.stringify(rows));
            }
            const combined = allTextParts.join("\n");
            for (const sentinel of [
              ...RAVI_SENTINELS,
              ...ASHA_EXCLUDED_SENTINELS,
            ]) {
              expect(
                combined,
                `includeRemoved=${String(includeRemoved)} must not contain ${sentinel}`,
              ).not.toContain(sentinel);
            }
          },
        );
      }

      // 4. Verify include_removed: true includes Asha's removed/superseded/cleared rows
      //    while a subsequent default call still sees only live rows.
      const withRemovedAns = await ashaCall("query_health_data", {
        include_removed: true,
      });
      expect(withRemovedAns.ok).toBe(true);
      const remSchema = (
        JSON.parse(withRemovedAns.text) as {
          ok: true;
          result: AnalysisSchemaResult;
        }
      ).result;
      expect(remSchema.include_removed).toBe(true);
      expect(remSchema.row_counts["results"]).toBe(8); // 6 live + 1 superseded + 1 removed
      expect(remSchema.row_counts["lab_results_view"]).toBe(7); // 7 labs total
      expect(remSchema.row_counts["medicines"]).toBe(2); // +1 removed
      expect(remSchema.row_counts["doses"]).toBe(4); // +taken +cleared

      const backToDefault = await ashaCall("query_health_data", {
        sql: "SELECT COUNT(*) AS n FROM results",
      });
      expect(
        (
          JSON.parse(backToDefault.text) as {
            ok: true;
            result: AnalysisQueryJsonResult;
          }
        ).result.rows,
      ).toEqual([[6]]);

      // 5. Verify split-shift sleep, unstaged sleep, and paired_app_id normalization.
      const sleepCheck = queryPersonAnalysis(
        reader.db,
        "asha",
        `SELECT wake_date, episodes, nap_count, nap_asleep_min,
                total_asleep_min - main_asleep_min AS nap_diff,
                deep_min - main_deep_min AS deep_diff,
                main_asleep_min, deep_min, main_deep_min, core_min, rem_min
           FROM sleep_nights
          WHERE wake_date IN ('${splitSleepDay}', '${unstagedSleepDay}')
          ORDER BY wake_date`,
      ) as AnalysisQueryJsonResult;
      expect(sleepCheck.rows).toHaveLength(2);
      const [splitRow, unstagedRow] = sleepCheck.rows;
      expect(splitRow?.[1]).toBe(2);
      expect(splitRow?.[2]).toBe(1);
      expect(splitRow?.[3]).toBe(105);
      expect(Number(splitRow?.[4])).toBeCloseTo(105, 5);
      expect(Number(splitRow?.[5])).toBeCloseTo(15, 5);
      expect(unstagedRow?.[6]).toBe(420);
      expect(unstagedRow?.[7]).toBeNull();
      expect(unstagedRow?.[8]).toBeNull();
      expect(unstagedRow?.[9]).toBeNull();
      expect(unstagedRow?.[10]).toBeNull();

      const doseCheck = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT logged_by, state FROM doses ORDER BY dose_at",
      ) as AnalysisQueryJsonResult;
      expect(doseCheck.rows).toEqual([
        ["iphone", "taken"],
        ["mac", "skipped"],
      ]);

      // 6. ZERO-DISK PROOF: zero files created anywhere under home/ai or home/ai/work!
      expect(readdirSync(aiDir)).toEqual(["work"]);
      expect(readdirSync(aiWorkDir)).toEqual([]);
      expect(existsSync(join(aiDir, "snapshot.sqlite"))).toBe(false);
    } finally {
      reader.close();
    }
  });

  it("P1: reflects Clear / device deletion and record writes instantaneously with zero stale copies", async () => {
    const home = makeTempDir("rufi-query-lifecycle-");
    const dbPath = databasePath(home);
    seedTwoPersonDatabase(dbPath);
    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected read-only store");

    try {
      const call = forAgent(
        () => ({ store: reader, personId: "asha" }),
        () => undefined,
      ).call;

      const beforeClear = await call("query_health_data", {
        sql: "SELECT (SELECT COUNT(*) FROM device_summaries) AS s, (SELECT COUNT(*) FROM device_readings) AS r, (SELECT COUNT(*) FROM device_workouts) AS w",
      });
      expect(beforeClear.ok).toBe(true);
      const beforeRow = (
        JSON.parse(beforeClear.text) as {
          ok: true;
          result: AnalysisQueryJsonResult;
        }
      ).result.rows[0];
      expect(beforeRow).toBeDefined();
      expect(Number(beforeRow?.[0])).toBeGreaterThan(0);
      expect(Number(beforeRow?.[1])).toBeGreaterThan(0);
      expect(Number(beforeRow?.[2])).toBeGreaterThan(0);

      // Simulate Settings -> Clear on Asha's device source + adding a new symptom.
      const writer = openWritable(dbPath);
      try {
        writer.db.exec(`
          DELETE FROM device_summaries WHERE person_id = 'asha';
          DELETE FROM device_readings WHERE person_id = 'asha';
          DELETE FROM device_workouts WHERE person_id = 'asha';
          INSERT INTO symptoms (id, person_id, name, status, onset, removed)
          VALUES ('sym-asha-2', 'asha', 'Mild headache', 'ongoing', '2026-09-25', 0);
        `);
      } finally {
        writer.close();
      }

      // Immediately query: 0 stale device rows, 2 symptoms instantaneously!
      const afterClear = await call("query_health_data", {
        sql: "SELECT (SELECT COUNT(*) FROM device_summaries) AS s, (SELECT COUNT(*) FROM device_readings) AS r, (SELECT COUNT(*) FROM device_workouts) AS w, (SELECT COUNT(*) FROM sleep_nights) AS sn, (SELECT COUNT(*) FROM symptoms) AS sym",
      });
      expect(afterClear.ok).toBe(true);
      expect(
        (
          JSON.parse(afterClear.text) as {
            ok: true;
            result: AnalysisQueryJsonResult;
          }
        ).result.rows,
      ).toEqual([[0, 0, 0, 0, 2]]);

      // Ravi's device data is untouched.
      const raviAfter = queryPersonAnalysis(
        reader.db,
        "ravi",
        "SELECT COUNT(*) AS n FROM device_summaries",
      ) as AnalysisQueryJsonResult;
      expect(raviAfter.rows).toEqual([[1]]);
    } finally {
      reader.close();
    }
  });

  it("P1: blocks ATTACH, PRAGMA, DML, DDL, transactions, WITH RECURSIVE, load_extension, zeroblob, and multi-statement SQL while streaming caps work", async () => {
    const home = makeTempDir("rufi-query-sec-");
    const dbPath = databasePath(home);
    seedTwoPersonDatabase(dbPath);
    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected read-only store");

    try {
      const call = forAgent(
        () => ({ store: reader, personId: "asha" }),
        () => undefined,
      ).call;

      const blockedSqls = [
        "ATTACH DATABASE ':memory:' AS other",
        "PRAGMA table_info(profile)",
        "PRAGMA query_only = OFF",
        "INSERT INTO profile (name) VALUES ('Hack')",
        "UPDATE profile SET name = 'Hack'",
        "DELETE FROM profile",
        "DROP TABLE profile",
        "CREATE TABLE hack (a INTEGER)",
        "ALTER TABLE profile ADD COLUMN hack TEXT",
        "BEGIN",
        "SAVEPOINT sp",
        "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt) SELECT * FROM cnt",
        "SELECT load_extension('evil')",
        "SELECT zeroblob(10000000)",
        "SELECT name FROM profile; DROP TABLE profile",
        "SELECT 1; SELECT 2",
        "SELECT 1;;",
        "   -- just a comment",
        "",
      ];

      for (const sql of blockedSqls) {
        const res = await call("query_health_data", { sql });
        expect(res.ok, `expected blocked SQL: ${sql}`).toBe(false);
      }

      // Valid trailing semicolon & semicolon inside string literal with comment ARE allowed.
      const allowedTrailing = await call("query_health_data", {
        sql: "SELECT name, ';' AS semi FROM profile; -- trailing comment",
      });
      expect(allowedTrailing.ok).toBe(true);
      expect(
        (
          JSON.parse(allowedTrailing.text) as {
            ok: true;
            result: AnalysisQueryJsonResult;
          }
        ).result.rows,
      ).toEqual([["Asha Fictional", ";"]]);

      // Streaming row cap: exact count -> truncated: false; exceeding -> truncated: true.
      const exact5 = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT day FROM device_summaries WHERE metric = 'resting_heart_rate' ORDER BY day LIMIT 5",
        { maxRows: 5 },
      ) as AnalysisQueryJsonResult;
      expect(exact5.row_count).toBe(5);
      expect(exact5.truncated).toBe(false);

      const capped5 = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT day FROM device_summaries WHERE metric = 'resting_heart_rate' ORDER BY day",
        { maxRows: 5 },
      ) as AnalysisQueryJsonResult;
      expect(capped5.row_count).toBe(5);
      expect(capped5.truncated).toBe(true);

      // Streaming byte budget cap: stops cleanly before exceeding maxBytes.
      const byteCapped = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT day, avg, min, max FROM device_summaries WHERE metric = 'resting_heart_rate' ORDER BY day",
        { maxBytes: 512 },
      ) as AnalysisQueryJsonResult;
      expect(byteCapped.truncated).toBe(true);
      expect(byteCapped.row_count).toBeGreaterThan(0);
      expect(byteCapped.row_count).toBeLessThan(365);
      expect(
        Buffer.byteLength(JSON.stringify(byteCapped), "utf8"),
      ).toBeLessThanOrEqual(512);
    } finally {
      reader.close();
    }
  });

  it("P1: deduplicates overlapping device sources in device_summaries (60 vs 80 bpm) while older sources fill gap days", () => {
    const home = makeTempDir("rufi-query-overlap-");
    const dbPath = databasePath(home);
    const writer = openWritable(dbPath);
    try {
      writer.db.exec("BEGIN");
      const day14 = localToUtcMs("2026-01-14T00:00", IST);
      const day15 = localToUtcMs("2026-01-15T00:00", IST);
      const slot15m = Math.floor(day15 / 900_000) * 900_000;
      writer.db.exec(`
        INSERT INTO people (id, display_name) VALUES
          ('asha', 'Asha Fictional'),
          ('ravi', 'Ravi Fictional');
        INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone) VALUES
          ('src-old', 'asha', 'apple_health', 'Old iPhone', '2025-01-01T00:00:00Z', '2026-01-16T08:00:00Z', '${IST}'),
          ('src-new', 'asha', 'apple_health', 'New iPhone', '2026-01-10T00:00:00Z', '2026-01-17T08:00:00Z', '${IST}'),
          ('src-ravi', 'ravi', 'apple_health', 'Ravi Watch', '2026-01-10T00:00:00Z', '2026-01-18T08:00:00Z', '${IST}');
        INSERT INTO device_summaries (
          person_id, source_id, metric, grain, start_ms, end_ms, local_date, utc_offset, sum, avg, min, max, sample_count
        ) VALUES
          -- Gap day 2026-01-14: ONLY old source has data (64 bpm)
          ('asha', 'src-old', 'resting_heart_rate', 'day', ${String(day14)}, ${String(day14 + DAY_MS)}, '2026-01-14', 330, NULL, 64, 63, 65, 1),
          -- Overlap day 2026-01-15: old source = 60 bpm, preferred newer source = 80 bpm
          ('asha', 'src-old', 'resting_heart_rate', 'day', ${String(day15)}, ${String(day15 + DAY_MS)}, '2026-01-15', 330, NULL, 60, 59, 61, 1),
          ('asha', 'src-new', 'resting_heart_rate', 'day', ${String(day15)}, ${String(day15 + DAY_MS)}, '2026-01-15', 330, NULL, 80, 79, 81, 1),
          -- Overlapping 15m bucket: old = 100 steps, preferred new = 250 steps
          ('asha', 'src-old', 'steps', '15m', ${String(slot15m)}, ${String(slot15m + 900_000)}, NULL, NULL, 100, NULL, NULL, NULL, 1),
          ('asha', 'src-new', 'steps', '15m', ${String(slot15m)}, ${String(slot15m + 900_000)}, NULL, NULL, 250, NULL, NULL, NULL, 1),
          -- Second person on same day at 99 bpm (must be excluded)
          ('ravi', 'src-ravi', 'resting_heart_rate', 'day', ${String(day15)}, ${String(day15 + DAY_MS)}, '2026-01-15', 330, NULL, 99, 98, 100, 1);
      `);
      writer.db.exec("COMMIT");
    } finally {
      writer.close();
    }

    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected read-only store");
    try {
      // Overlap day returns ONE row at 80 bpm (NOT avg 70)!
      const overlapDay = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT AVG(avg) AS mean_rhr, COUNT(*) AS n FROM device_summaries WHERE metric = 'resting_heart_rate' AND grain = 'day' AND day = '2026-01-15'",
      ) as AnalysisQueryJsonResult;
      expect(overlapDay.rows).toEqual([[80, 1]]);

      // Full daily series: older source still fills 2026-01-14 gap day, newer wins 2026-01-15!
      const allDays = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT day, avg, source_id FROM device_summaries WHERE metric = 'resting_heart_rate' AND grain = 'day' ORDER BY day",
      ) as AnalysisQueryJsonResult;
      expect(allDays.rows).toEqual([
        ["2026-01-14", 64, "src-old"],
        ["2026-01-15", 80, "src-new"],
      ]);

      // Overlapping 15m bucket also deduplicates to preferred source (250, not 100+250).
      const intraday = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT sum, source_id FROM device_summaries WHERE metric = 'steps' AND grain = '15m'",
      ) as AnalysisQueryJsonResult;
      expect(intraday.rows).toEqual([[250, "src-new"]]);

      // Raw per-source rows remain available in device_summaries_raw (still strictly Asha-only).
      const raw = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT day, avg, source_id FROM device_summaries_raw WHERE metric = 'resting_heart_rate' ORDER BY day, source_id",
      ) as AnalysisQueryJsonResult;
      expect(raw.rows).toEqual([
        ["2026-01-14", 64, "src-old"],
        ["2026-01-15", 80, "src-new"],
        ["2026-01-15", 60, "src-old"],
      ]);
    } finally {
      reader.close();
    }
  });

  it("P2: filters lab_results_view strictly to category='lab' and counts its real rows while results keeps measurements", async () => {
    const home = makeTempDir("rufi-query-labs-");
    const dbPath = databasePath(home);
    const writer = openWritable(dbPath);
    try {
      writer.db.exec("BEGIN");
      writer.db.exec(`
        INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional');
        INSERT INTO tests (id, person_id, name, section, unit) VALUES
          ('tst-ferritin', 'asha', 'Ferritin', 'Iron Studies', 'ng/mL'),
          ('tst-bp', 'asha', 'Blood pressure', 'Vitals', 'mmHg');
        INSERT INTO results (id, person_id, category, test_name, test_id, test_number, value_text, value_number, second_number, test_second_number, unit, measured_at, entered_at, removed) VALUES
          ('res-lab-1', 'asha', 'lab', 'Serum Ferritin', 'tst-ferritin', 42, '42', 42, NULL, NULL, 'ng/mL', '2026-02-01', '2026-02-02T08:00:00Z', 0),
          ('res-meas-1', 'asha', 'measurement', 'Blood pressure', 'tst-bp', 122, '122/78', 122, 78, 78, 'mmHg', '2026-02-05', '2026-02-05T08:00:00Z', 0);
      `);
      writer.db.exec("COMMIT");
    } finally {
      writer.close();
    }

    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected read-only store");
    try {
      const call = forAgent(
        () => ({ store: reader, personId: "asha" }),
        () => undefined,
      ).call;

      const schemaAns = await call("query_health_data", {});
      expect(schemaAns.ok).toBe(true);
      const schema = (
        JSON.parse(schemaAns.text) as {
          ok: true;
          result: AnalysisSchemaResult;
        }
      ).result;
      expect(schema.row_counts["results"]).toBe(2);
      expect(schema.row_counts["results_view"]).toBe(2);
      expect(schema.row_counts["lab_results_view"]).toBe(1);

      const labs = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT id, category, test_group, test_number FROM lab_results_view",
      ) as AnalysisQueryJsonResult;
      expect(labs.rows).toEqual([["res-lab-1", "lab", "Ferritin", 42]]);

      const allResults = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT id, category, test_group, test_number, test_second_number FROM results_view ORDER BY id",
      ) as AnalysisQueryJsonResult;
      expect(allResults.rows).toEqual([
        ["res-lab-1", "lab", "Ferritin", 42, null],
        ["res-meas-1", "measurement", "Blood pressure", 122, 78],
      ]);
    } finally {
      reader.close();
    }
  });

  it("outperforms paginated MCP reads on a 365-day cross-domain analysis with exact 6-decimal numeric parity (JSON & CSV)", async () => {
    const home = makeTempDir("rufi-query-bench-");
    const dbPath = databasePath(home);
    const { ferritinCrossDate } = seedTwoPersonDatabase(dbPath);
    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected store");

    const callTool = async (name: string, input: unknown) => {
      const answer = await forAgent(
        () => ({ store: reader, personId: "asha" }),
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

      // ── AFTER (Aggregated JSON): 1 query_health_data SQL call ──────────────
      const aggSql = `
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
  FROM cross c, sleep_stats s, rhr_stats r`;

      const afterAggStart = performance.now();
      const aggCall = await callTool("query_health_data", { sql: aggSql });
      const afterAggMs = performance.now() - afterAggStart;
      const aggRes = aggCall.result as unknown as AnalysisQueryJsonResult;
      expect(aggRes.truncated).toBe(false);
      expect(aggRes.row_count).toBe(1);
      const r = aggRes.rows[0];
      if (r === undefined) throw new Error("expected 1 aggregate row");
      const sqlParity = {
        cross_date: String(r[0]),
        pre_deep: Number(r[1]),
        post_deep: Number(r[2]),
        pre_sleep_n: Number(r[3]),
        post_sleep_n: Number(r[4]),
        pre_rhr: Number(r[5]),
        post_rhr: Number(r[6]),
        pre_rhr_n: Number(r[7]),
        post_rhr_n: Number(r[8]),
      };

      expect(sqlParity.cross_date).toBe(beforeCrossDate);
      expect(sqlParity.pre_sleep_n).toBe(beforePreDeep.length);
      expect(sqlParity.post_sleep_n).toBe(beforePostDeep.length);
      expect(sqlParity.pre_rhr_n).toBe(beforePreRhr.length);
      expect(sqlParity.post_rhr_n).toBe(beforePostRhr.length);
      expect(sqlParity.pre_deep).toBeCloseTo(avg(beforePreDeep), 6);
      expect(sqlParity.post_deep).toBeCloseTo(avg(beforePostDeep), 6);
      expect(sqlParity.pre_rhr).toBeCloseTo(avg(beforePreRhr), 6);
      expect(sqlParity.post_rhr).toBeCloseTo(avg(beforePostRhr), 6);

      // ── AFTER (365-day daily CSV series for Python): 1 query_health_data call
      const csvSql = `
WITH cross AS (
  SELECT MIN(measured_at) AS cross_date
    FROM lab_results_view
   WHERE test_group = 'Ferritin' AND test_number > 50
),
runs AS (
  SELECT DISTINCT day FROM device_workouts WHERE activity = 'running'
)
SELECT d.day,
       CASE WHEN d.day >= c.cross_date THEN 'post' ELSE 'pre' END AS phase,
       s.main_deep_min,
       d.avg AS rhr
  FROM device_summaries d
  CROSS JOIN cross c
  LEFT JOIN sleep_nights s ON s.wake_date = d.day
 WHERE d.metric = 'resting_heart_rate' AND d.grain = 'day'
   AND d.day NOT IN (SELECT day FROM runs)
 ORDER BY d.day`;

      const afterCsvStart = performance.now();
      const csvCall = await callTool("query_health_data", {
        sql: csvSql,
        format: "csv",
      });
      const afterCsvMs = performance.now() - afterCsvStart;
      const csvRes = csvCall.result as unknown as AnalysisQueryCsvResult;
      expect(csvRes.truncated).toBe(false);
      expect(csvRes.row_count).toBe(beforePreRhr.length + beforePostRhr.length);

      // Verify exact 6-decimal numeric parity from parsed CSV series too!
      const csvLines = csvRes.csv.split("\n");
      expect(csvLines[0]).toBe("day,phase,main_deep_min,rhr");
      const csvPreDeep: number[] = [];
      const csvPostDeep: number[] = [];
      const csvPreRhr: number[] = [];
      const csvPostRhr: number[] = [];
      for (let i = 1; i < csvLines.length; i++) {
        const line = csvLines[i];
        if (line === undefined) continue;
        const [, phase, deepStr, rhrStr] = line.split(",");
        const rhrVal = Number(rhrStr);
        if (phase === "pre") {
          csvPreRhr.push(rhrVal);
          if (deepStr !== "") csvPreDeep.push(Number(deepStr));
        } else {
          csvPostRhr.push(rhrVal);
          if (deepStr !== "") csvPostDeep.push(Number(deepStr));
        }
      }
      expect(avg(csvPreDeep)).toBeCloseTo(avg(beforePreDeep), 6);
      expect(avg(csvPostDeep)).toBeCloseTo(avg(beforePostDeep), 6);
      expect(avg(csvPreRhr)).toBeCloseTo(avg(beforePreRhr), 6);
      expect(avg(csvPostRhr)).toBeCloseTo(avg(beforePostRhr), 6);

      // Dramatic empirical reduction in MCP roundtrips & wire payload bytes!
      expect(beforeCalls).toBeGreaterThanOrEqual(4);
      expect(aggCall.bytes).toBeLessThan(1024);
      expect(csvCall.bytes).toBeLessThan(beforeBytes / 10);

      console.info(
        JSON.stringify({
          benchmark: "365d-ferritin-deep-sleep-rhr-non-run",
          before: {
            mcp_calls: beforeCalls,
            wire_bytes: beforeBytes,
            elapsed_ms: Number(beforeMs.toFixed(1)),
          },
          after_json_agg: {
            mcp_calls: 1,
            wire_bytes: aggCall.bytes,
            elapsed_ms: Number(afterAggMs.toFixed(1)),
            wire_bytes_saved_pct: Number(
              (((beforeBytes - aggCall.bytes) / beforeBytes) * 100).toFixed(2),
            ),
          },
          after_csv_daily_series: {
            mcp_calls: 1,
            rows: csvRes.row_count,
            wire_bytes: csvCall.bytes,
            elapsed_ms: Number(afterCsvMs.toFixed(1)),
            wire_bytes_saved_pct: Number(
              (((beforeBytes - csvCall.bytes) / beforeBytes) * 100).toFixed(2),
            ),
          },
          parity: sqlParity,
        }),
      );
    } finally {
      reader.close();
    }
  });

  it("defers query_health_data on Claude (_meta alwaysLoad: false) and stays flat for Codex", async () => {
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
      const claudeTool = claudeList.find((t) => t.name === "query_health_data");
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
      const codexTool = codexList.find((t) => t.name === "query_health_data");
      expect(codexTool?._meta).toBeUndefined();
      expect(codexTool?.inputSchema).not.toHaveProperty("$defs");
      expect(JSON.stringify(codexTool?.inputSchema)).not.toContain("unknown");
    } finally {
      await served.close();
    }
  });

  it("runs off the main event loop in a bounded worker, hard-kills slow queries on timeout or abort, and recovers cleanly", async () => {
    const home = makeTempDir("rufi-query-worker-");
    const dbPath = databasePath(home);
    const writer = openWritable(dbPath);
    try {
      writer.db.exec("BEGIN");
      writer.db.exec(`
        INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional');
        INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone) VALUES
          ('src-1', 'asha', 'apple_health', 'Asha iPhone', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z', '${IST}');
      `);
      const ins = writer.db.prepare(
        `INSERT INTO device_summaries (
          person_id, source_id, metric, grain, start_ms, end_ms, local_date, utc_offset, sum, avg, min, max, sample_count
        ) VALUES ('asha', 'src-1', 'steps', '15m', ?, ?, NULL, NULL, ?, NULL, NULL, NULL, 1)`,
      );
      const baseMs = Date.parse("2026-01-01T00:00:00Z");
      for (let i = 0; i < 600; i += 1) {
        const start = baseMs + i * 900_000;
        ins.run(start, start + 900_000, 100 + (i % 50));
      }
      writer.db.exec("COMMIT");
    } finally {
      writer.close();
    }

    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected read-only store");
    try {
      // 1. Slow 3-way Cartesian cross-join (600^3 = 216M pairs) is terminated hard by timeoutMs,
      // while a 10ms timer on the main event loop keeps ticking cleanly.
      let ticks = 0;
      const ticker = setInterval(() => {
        ticks += 1;
      }, 10);
      const started = performance.now();
      let timedOutMessage = "";
      try {
        await runPersonAnalysis(reader.db, "asha", {
          sql: "SELECT COUNT(*) AS n FROM device_summaries a, device_summaries b, device_summaries c",
          timeoutMs: 120,
        });
      } catch (error) {
        timedOutMessage =
          error instanceof Error ? error.message : String(error);
      } finally {
        clearInterval(ticker);
      }
      const elapsed = performance.now() - started;
      expect(timedOutMessage).toMatch(/timed out/i);
      expect(elapsed).toBeLessThan(2_000);
      expect(ticks).toBeGreaterThanOrEqual(2);

      // 2. AbortSignal cancels an in-flight worker immediately.
      const ac = new AbortController();
      setTimeout(() => {
        ac.abort();
      }, 50);
      await expect(
        runPersonAnalysis(reader.db, "asha", {
          sql: "SELECT COUNT(*) AS n FROM device_summaries a, device_summaries b, device_summaries c",
          timeoutMs: 5_000,
          signal: ac.signal,
        }),
      ).rejects.toThrow(/cancelled/i);

      // 3. Subsequent normal query succeeds cleanly immediately after termination.
      const ok = (await runPersonAnalysis(reader.db, "asha", {
        sql: "SELECT COUNT(*) AS n FROM device_summaries",
      })) as AnalysisQueryJsonResult;
      expect(ok.rows).toEqual([[600]]);
    } finally {
      reader.close();
    }
  });

  it("preserves single-column NULL CSV rows in Python csv.reader and enforces exact 48 KiB serialized answer budget", () => {
    const home = makeTempDir("rufi-query-csv-budget-");
    const dbPath = databasePath(home);
    const writer = openWritable(dbPath);
    try {
      writer.db.exec(`
        INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional');
      `);
    } finally {
      writer.close();
    }

    const reader = openReadOnly(dbPath);
    if (!reader) throw new Error("expected read-only store");
    try {
      // 1. Single-column NULL rows (trailing, sole, interior) survive Python csv.reader.
      const trailingNull = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT 1 AS value UNION ALL SELECT NULL UNION ALL SELECT 2 UNION ALL SELECT NULL",
        { format: "csv" },
      ) as AnalysisQueryCsvResult;
      expect(trailingNull.row_count).toBe(4);
      const parsedTrailing = JSON.parse(
        execFileSync(
          "python3",
          [
            "-c",
            "import csv, json, sys; print(json.dumps(list(csv.reader(sys.stdin))))",
          ],
          { input: trailingNull.csv, encoding: "utf8" },
        ),
      ) as string[][];
      expect(parsedTrailing).toEqual([["value"], ["1"], [""], ["2"], [""]]);

      const soleNull = queryPersonAnalysis(
        reader.db,
        "asha",
        "SELECT NULL AS value",
        { format: "csv" },
      ) as AnalysisQueryCsvResult;
      expect(soleNull.row_count).toBe(1);
      const parsedSole = JSON.parse(
        execFileSync(
          "python3",
          [
            "-c",
            "import csv, json, sys; print(json.dumps(list(csv.reader(sys.stdin))))",
          ],
          { input: soleNull.csv, encoding: "utf8" },
        ),
      ) as string[][];
      expect(parsedSole).toEqual([["value"], [""]]);

      // 2. Escape-heavy CSV (26,000 backslashes -> ~52 KB after JSON escaping) is refused cleanly.
      expect(() =>
        queryPersonAnalysis(
          reader.db,
          "asha",
          "SELECT replace(hex(zeroblob(13000)), '0', '\\') AS s",
          { format: "csv" },
        ),
      ).toThrow(/48 KB/i);

      // 3. Oversized 50,000-character column alias with 0 rows is refused in both CSV and JSON.
      const hugeAlias = "c".repeat(50_000);
      expect(() =>
        queryPersonAnalysis(
          reader.db,
          "asha",
          `SELECT 1 AS "${hugeAlias}" WHERE 0`,
          { format: "csv" },
        ),
      ).toThrow(/48 KB/i);
      expect(() =>
        queryPersonAnalysis(
          reader.db,
          "asha",
          `SELECT 1 AS "${hugeAlias}" WHERE 0`,
          { format: "json" },
        ),
      ).toThrow(/48 KB/i);
    } finally {
      reader.close();
    }
  });
});
