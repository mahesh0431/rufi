# 0039 · Device data syncs typed summaries, readings and workouts directly

**Date:** 9 Dec 2026 · **Status:** accepted · **Supersedes:** the raw batch inbox and converter parts of [ADR 0023](0023-device-data-comes-in-without-a-chat-and-stays-outside-the-record.md)

Device data still stays outside the health record in `rufi.sqlite`, with no chat confirmation, no record receipts, and strict person binding from its source. What changes is _what_ the Mac stores and _how_ it arrives.

**Why ADR 0023's raw inbox broke down.** Storing every 5-second heart rate sample and condensed workout series in a raw batch queue (`device_batches`, `device_values`, `server/converter.ts`) meant the Mac could not reproduce Apple Health's user-configured source-priority merge (Watch vs iPhone double-counting), bloated backups and exports, and risked deadlocking an anchor on a single oversized condensed sample.

**Five vendor-neutral tables in `rufi.sqlite`.** Zero vendor-specific names live in Mac tables or columns:

1. `device_sources` — binds each device/app to one person for good (`system`, e.g. `'apple_health'`, `last_sync_at`, and `reporting_zone` persisted on first sync so short trips do not shift daily boundaries).
2. `device_sync` — per `(person_id, source_id, metric)` coverage and audit trace (`synced_at`, `allowed_from`, `history_from`, `backfill_done`, `generation`, `policy_version`, `last_status`, `last_counts`).
3. `device_summaries` — source-merged numeric rollups: daily rows in `reporting_zone` for all summary metrics, plus 15-minute UTC-aligned rows for `heart_rate`, `steps`, and `active_energy` (15 minutes is the largest grain that aligns cleanly with half-hour/quarter-hour time zones such as India `+5:30` and never moves during travel). PK: `(person_id, source_id, metric, grain, start_ms)`.
4. `device_readings` — individual events and intervals keyed by `(person_id, system, external_id)`: sleep stages (`in_bed`, `awake`, `asleep_unspecified`, `core`, `deep`, `rem`, `unknown`), paired blood pressure (`value` systolic + `value2` diastolic), weight, body fat, blood glucose (+ meal label), AFib burden, HR/rhythm/hypertension alerts, and ECG classification.
5. `device_workouts` — multi-metric exercise sessions keyed by `(person_id, system, external_id)` with duration, distance, active energy, and average/max HR, and no raw HR series.

**Synchronous atomic sync, no converter queue.** Paired apps send gzipped JSON to `POST /api/device/sync` over Bearer auth (1 MB wire cap, 8 MB decompressed gzip-bomb cap, 5,000 entries max). The Mac derives `person_id` and `source_id` strictly from the paired app, validates the whole request before opening a transaction, re-checks `paired_apps.revoked_at IS NULL` inside the transaction, and commits atomically (or rejects the whole request with `422`). The phone advances its anchors and cursors only after `200 OK`. `POST /api/batches` is retired.

**Empty-read safety guard.** On iOS, a revoked read permission returns an empty query that cannot be distinguished from genuine absence of data. Therefore an empty summary slice over an existing range on the Mac never deletes existing rows: it preserves them and records `device_sync.last_status = 'empty_guarded'`. Explicit tombstones (`delete: [externalId]`) for readings/workouts, retention (`Keep values`), and explicit manual **Clear** in Settings › Data › Device data still delete rows cleanly.

**Metric registry stays permanent.** `core/devices/types.ts` defines every metric's fixed key, storage shape, UCUM unit, and LOINC code. A shipped key is never removed or renamed, and its meaning and canonical unit never change.
