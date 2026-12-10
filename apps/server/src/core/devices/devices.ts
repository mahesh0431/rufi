// Device data (docs/adr/0039): what a person's devices measured, kept outside
// the record in five vendor-neutral tables (device_sources, device_sync,
// device_summaries, device_readings, device_workouts). Syncs validate whole
// and apply synchronously in one SQLite transaction, deriving person and
// source strictly from the paired app or source ID. An ambiguous empty summary
// read never wipes existing Mac history.
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  DeviceSyncRequest,
  SLEEP_STAGES,
  type DeviceSource,
  type DeviceSyncAnswer,
  type KeepValues,
  type ReadingSlice,
  type SummarySlice,
  type WorkoutSlice,
} from "@rufi/contracts/devices";
import { Result, Schema } from "effect";
import { sql, type Transaction } from "kysely";
import { v7 as uuid } from "uuid";
import type { Store } from "../store/database.ts";
import type { Tables } from "../store/tables.ts";
import { errorCode } from "../../platform/logs.ts";
import { summarySpec } from "./types.ts";

type Trx = Transaction<Tables>;

/** Max decompressed JSON size after gunzip (8 MB, gzip bomb guard). */
export const MAX_SYNC_UNCOMPRESSED_BYTES = 8 * 1024 * 1024;
/** Max rows across all slices in a single sync request. */
export const MAX_SYNC_ENTRIES = 5_000;

const BUCKET_15M_MS = 15 * 60 * 1000;
const SLEEP_STAGE_SET = new Set<string>(SLEEP_STAGES);

export const SYSTEMS = ["apple_health"] as const;
export type System = (typeof SYSTEMS)[number];

/** How long device data is kept, for everyone in the data folder. */
const KEEPS: readonly KeepValues[] = ["30d", "12m", "forever"];
export type Keep = KeepValues;
const KEEP_SETTING = "device.keep_values";
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MS: Record<Keep, number | undefined> = {
  "30d": 30 * DAY_MS,
  "12m": 365 * DAY_MS,
  forever: undefined,
};
/** Rows deleted per retention clean-up transaction so reads stay responsive. */
const CHUNK = 5_000;

const STRICT = { onExcessProperty: "error", errors: "all" } as const;

export type AddSource =
  | {
      source: {
        id: string;
        name: string;
        system: System;
        person: { id: string; name: string };
      };
    }
  | { needsPerson: { id: string; name: string }[] };

export type SyncOutcome =
  | { status: "ok"; answer: DeviceSyncAnswer }
  | { status: "invalid"; reason: string }
  | { status: "unpaired" }
  | { status: "no_such_source" };

/** Why a DB write failed, as fixed words and a code: never health text. */
export function failureReason(error: unknown): string {
  const sqlite = (error as { errcode?: unknown } | null)?.errcode;
  const code = typeof sqlite === "number" ? sqlite & 0xff : undefined;
  if (code === 13 || errorCode(error) === "ENOSPC") return "disk_full";
  if (code === 10 || errorCode(error) === "EIO") return "io_error";
  return `error:${typeof sqlite === "number" ? String(sqlite) : errorCode(error)}`;
}

const isKeep = (value: unknown): value is Keep => KEEPS.includes(value as Keep);

function cutoffMsOf(keep: Keep, nowIso: string): number | undefined {
  const ms = KEEP_MS[keep];
  return ms === undefined ? undefined : Date.parse(nowIso) - ms;
}

function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function isRealLocalDate(date: string): boolean {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * UTC epoch ms for 00:00 local time on `date` (`YYYY-MM-DD`) in `timeZone`.
 * Two-pass offset lookup handles DST transitions cleanly.
 */
function localMidnightUtcMs(date: string, timeZone: string): number {
  const utcGuess = Date.parse(`${date}T00:00:00Z`);
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const offsetAt = (ms: number): number => {
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]),
    );
    const asUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    return asUtc - ms;
  };
  const first = utcGuess - offsetAt(utcGuess);
  return utcGuess - offsetAt(first);
}

/**
 * Parses a metric's `allowedFrom` boundary (`YYYY-MM-DD` or ISO 8601 UTC
 * timestamp) so summary replacement never deletes rows older than the phone's
 * current permission boundary.
 */
function parseAllowedBoundary(
  allowedFrom: string | null,
  timeZone: string,
): {
  localDate?: string;
  startMs?: number;
} {
  if (allowedFrom === null) return {};
  if (LOCAL_DATE_RE.test(allowedFrom) && isRealLocalDate(allowedFrom)) {
    return {
      localDate: allowedFrom,
      startMs: localMidnightUtcMs(allowedFrom, timeZone),
    };
  }
  const ms = Date.parse(allowedFrom);
  return Number.isNaN(ms) ? {} : { startMs: ms };
}

/**
 * Validates the entire sync request (schema + semantic invariants) before
 * touching SQLite. Any problem refuses the whole request with zero writes.
 */
function parseSyncRequest(
  raw: unknown,
): { ok: true; request: DeviceSyncRequest } | { ok: false; reason: string } {
  const decoded = Schema.decodeUnknownResult(DeviceSyncRequest, STRICT)(raw);
  if (Result.isFailure(decoded)) {
    return { ok: false, reason: "invalid_schema" };
  }
  const req = decoded.success;
  if (req.reportingZone !== undefined && !isValidTimeZone(req.reportingZone)) {
    return { ok: false, reason: "invalid_reporting_zone" };
  }

  let totalEntries = 0;

  for (const slice of req.summaries ?? []) {
    totalEntries += slice.rows.length;
    if (slice.rangeEndMs <= slice.rangeStartMs) {
      return { ok: false, reason: "invalid_summary_range" };
    }
    const spec = summarySpec(slice.metric);
    if (!spec.grains.includes(slice.grain)) {
      return { ok: false, reason: "grain_not_allowed" };
    }
    for (const row of slice.rows) {
      if (row.endMs <= row.startMs) {
        return { ok: false, reason: "invalid_summary_span" };
      }
      if (row.startMs < slice.rangeStartMs || row.startMs >= slice.rangeEndMs) {
        return { ok: false, reason: "summary_row_outside_range" };
      }
      if (slice.grain === "15m") {
        if (
          row.startMs % BUCKET_15M_MS !== 0 ||
          row.endMs - row.startMs !== BUCKET_15M_MS ||
          row.localDate !== undefined
        ) {
          return { ok: false, reason: "invalid_15m_bucket" };
        }
      } else if (
        row.localDate === undefined ||
        !isRealLocalDate(row.localDate)
      ) {
        return { ok: false, reason: "invalid_local_date" };
      }
      if (spec.aggregation === "sum") {
        if (
          row.sum === undefined ||
          row.avg !== undefined ||
          row.min !== undefined ||
          row.max !== undefined
        ) {
          return { ok: false, reason: "invalid_sum_fields" };
        }
      } else {
        if (row.avg === undefined || row.sum !== undefined) {
          return { ok: false, reason: "invalid_discrete_fields" };
        }
      }
    }
  }

  for (const slice of req.readings ?? []) {
    totalEntries += slice.upsert.length + slice.delete.length;
    for (const row of slice.upsert) {
      if (row.endMs < row.startMs) {
        return { ok: false, reason: "invalid_reading_span" };
      }
      if (row.value == null && row.label == null) {
        return { ok: false, reason: "empty_reading" };
      }
      if (row.value2 != null && row.value == null) {
        return { ok: false, reason: "value2_without_value" };
      }
      if (slice.metric === "sleep") {
        if (row.label == null || !SLEEP_STAGE_SET.has(row.label)) {
          return { ok: false, reason: "invalid_sleep_stage" };
        }
      }
      if (slice.metric === "blood_pressure") {
        if (row.value == null || row.value2 == null) {
          return { ok: false, reason: "incomplete_blood_pressure" };
        }
      }
      if (row.timeZone != null && !isValidTimeZone(row.timeZone)) {
        return { ok: false, reason: "invalid_time_zone" };
      }
    }
  }

  if (req.workouts !== undefined) {
    totalEntries += req.workouts.upsert.length + req.workouts.delete.length;
    for (const row of req.workouts.upsert) {
      if (row.endMs < row.startMs) {
        return { ok: false, reason: "invalid_workout_span" };
      }
      if (row.timeZone != null && !isValidTimeZone(row.timeZone)) {
        return { ok: false, reason: "invalid_time_zone" };
      }
    }
  }

  if (totalEntries > MAX_SYNC_ENTRIES) {
    return { ok: false, reason: "too_many_entries" };
  }

  return { ok: true, request: req };
}

interface SourceRow {
  id: string;
  person_id: string;
  system: string;
  reporting_zone: string | null;
}

interface SyncMetaUpdate {
  metric: string;
  allowedFrom?: string | null | undefined;
  historyFrom?: string | null | undefined;
  backfillDone?: boolean | undefined;
  reset?: boolean | undefined;
  status: "ok" | "empty_guarded";
  counts: { upserted: number; replaced: number; deleted: number };
}

function minDate(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a <= b ? a : b;
}

export function devices(store: Store, now: () => string) {
  const db = store.query;

  const keepOf = async (q: Trx | typeof db): Promise<Keep> => {
    const row = await q
      .selectFrom("settings")
      .select("value")
      .where("key", "=", KEEP_SETTING)
      .executeTakeFirst();
    return isKeep(row?.value) ? row.value : "forever";
  };

  async function readSyncMeta(trx: Trx, source: SourceRow, metric: string) {
    return trx
      .selectFrom("device_sync")
      .selectAll()
      .where("person_id", "=", source.person_id)
      .where("source_id", "=", source.id)
      .where("metric", "=", metric)
      .executeTakeFirst();
  }

  async function upsertSyncMeta(
    trx: Trx,
    source: SourceRow,
    at: string,
    req: DeviceSyncRequest,
    meta: SyncMetaUpdate,
    existing: Awaited<ReturnType<typeof readSyncMeta>>,
  ): Promise<boolean> {
    const allowedFrom =
      meta.allowedFrom !== undefined
        ? meta.allowedFrom
        : (existing?.allowed_from ?? null);
    // Once a metric enters `empty_guarded`, subsequent empty reads over other
    // ranges keep the warning until real data is observed again.
    const nextStatus: "ok" | "empty_guarded" =
      meta.status === "empty_guarded"
        ? "empty_guarded"
        : existing?.last_status === "empty_guarded" &&
            meta.counts.upserted === 0
          ? "empty_guarded"
          : "ok";

    // A reset only takes effect when generation advances and at least one
    // surviving row was written (never on an empty-guarded or no-op slice).
    const didReset =
      meta.reset === true &&
      nextStatus !== "empty_guarded" &&
      meta.counts.upserted > 0 &&
      req.generation !== undefined &&
      (existing === undefined || req.generation > existing.generation);

    // Empty-guarded or no-op reset slices never mutate coverage or generation.
    const ignoreCoverage =
      meta.status === "empty_guarded" ||
      (meta.reset === true && !didReset && meta.counts.upserted === 0);

    const historyFrom = ignoreCoverage
      ? (existing?.history_from ?? null)
      : meta.historyFrom !== undefined
        ? didReset || existing === undefined
          ? meta.historyFrom
          : minDate(existing.history_from, meta.historyFrom)
        : (existing?.history_from ?? null);

    // Backfill progress is monotonic (1 -> 0 only on a confirmed reset).
    const backfillDone = ignoreCoverage
      ? (existing?.backfill_done ?? 0)
      : didReset
        ? meta.backfillDone === true
          ? 1
          : 0
        : existing?.backfill_done === 1 || meta.backfillDone === true
          ? 1
          : 0;

    const generation = ignoreCoverage
      ? (existing?.generation ?? 1)
      : Math.max(existing?.generation ?? 1, req.generation ?? 1);

    const policyVersion = req.policyVersion;
    const lastCounts = JSON.stringify(meta.counts);

    await trx
      .insertInto("device_sync")
      .values({
        person_id: source.person_id,
        source_id: source.id,
        metric: meta.metric,
        synced_at: at,
        allowed_from: allowedFrom,
        history_from: historyFrom,
        backfill_done: backfillDone,
        generation,
        policy_version: policyVersion,
        last_status: nextStatus,
        last_counts: lastCounts,
      })
      .onConflict((oc) =>
        oc.columns(["person_id", "source_id", "metric"]).doUpdateSet({
          synced_at: at,
          allowed_from: allowedFrom,
          history_from: historyFrom,
          backfill_done: backfillDone,
          generation,
          policy_version: policyVersion,
          last_status: nextStatus,
          last_counts: lastCounts,
        }),
      )
      .execute();

    return didReset;
  }

  async function applySummarySlice(
    trx: Trx,
    source: SourceRow,
    slice: SummarySlice,
    cutoffMs: number | undefined,
    effectiveAllowedFrom: string | null,
    boundaryZone: string,
  ): Promise<{
    upserted: number;
    replaced: number;
    guarded: boolean;
  }> {
    if (slice.rows.length === 0) {
      // Empty-read safety guard: an ambiguous empty query (indistinguishable
      // from a switched-off HealthKit permission) NEVER wipes existing history.
      const existing = await trx
        .selectFrom("device_summaries")
        .select("start_ms")
        .where("person_id", "=", source.person_id)
        .where("source_id", "=", source.id)
        .where("metric", "=", slice.metric)
        .where("grain", "=", slice.grain)
        .where("start_ms", ">=", slice.rangeStartMs)
        .where("start_ms", "<", slice.rangeEndMs)
        .limit(1)
        .executeTakeFirst();
      return { upserted: 0, replaced: 0, guarded: existing !== undefined };
    }

    const surviving =
      cutoffMs === undefined
        ? slice.rows
        : slice.rows.filter((row) => row.startMs >= cutoffMs);
    if (surviving.length === 0) {
      // Every incoming row was older than `Keep values`; never delete newer rows.
      return { upserted: 0, replaced: 0, guarded: false };
    }

    // Replacement is ALWAYS scoped to this slice's readable window (never an
    // unbounded wipe, even on `reset: true`), and never deletes stored rows
    // older than the effective `allowedFrom` permission boundary or `cutoffMs`.
    const boundary = parseAllowedBoundary(effectiveAllowedFrom, boundaryZone);
    let deleteStartMs = slice.rangeStartMs;
    if (cutoffMs !== undefined) {
      deleteStartMs = Math.max(deleteStartMs, cutoffMs);
    }
    if (
      boundary.startMs !== undefined &&
      !(slice.grain === "day" && boundary.localDate !== undefined)
    ) {
      deleteStartMs = Math.max(deleteStartMs, boundary.startMs);
    }

    let replaced = 0;
    if (deleteStartMs < slice.rangeEndMs) {
      let delQuery = trx
        .deleteFrom("device_summaries")
        .where("person_id", "=", source.person_id)
        .where("source_id", "=", source.id)
        .where("metric", "=", slice.metric)
        .where("grain", "=", slice.grain)
        .where("start_ms", ">=", deleteStartMs)
        .where("start_ms", "<", slice.rangeEndMs);
      if (slice.grain === "day" && boundary.localDate !== undefined) {
        delQuery = delQuery.where("local_date", ">=", boundary.localDate);
      }
      const del = await delQuery.executeTakeFirst();
      replaced = Number(del.numDeletedRows);
    }

    let upserted = 0;
    for (const row of surviving) {
      await trx
        .insertInto("device_summaries")
        .values({
          person_id: source.person_id,
          source_id: source.id,
          metric: slice.metric,
          grain: slice.grain,
          start_ms: row.startMs,
          end_ms: row.endMs,
          local_date: row.localDate ?? null,
          utc_offset: row.utcOffset ?? null,
          sum: row.sum ?? null,
          avg: row.avg ?? null,
          min: row.min ?? null,
          max: row.max ?? null,
          sample_count: row.sampleCount ?? null,
        })
        .onConflict((oc) =>
          oc
            .columns(["person_id", "source_id", "metric", "grain", "start_ms"])
            .doUpdateSet({
              end_ms: row.endMs,
              local_date: row.localDate ?? null,
              utc_offset: row.utcOffset ?? null,
              sum: row.sum ?? null,
              avg: row.avg ?? null,
              min: row.min ?? null,
              max: row.max ?? null,
              sample_count: row.sampleCount ?? null,
            }),
        )
        .execute();
      upserted++;
    }
    return { upserted, replaced, guarded: false };
  }

  async function applyReadingSlice(
    trx: Trx,
    source: SourceRow,
    slice: ReadingSlice,
    cutoffMs: number | undefined,
  ): Promise<{ upserted: number; deleted: number }> {
    // Backfill/reset pages upsert readable rows and apply explicit tombstones
    // without wiping older history; full wipe is explicit Mac Clear only.
    let deleted = 0;
    let upserted = 0;
    for (const row of slice.upsert) {
      if (cutoffMs !== undefined && row.startMs < cutoffMs) continue;
      const details =
        row.details === undefined || row.details === null
          ? null
          : JSON.stringify(row.details);
      await trx
        .insertInto("device_readings")
        .values({
          person_id: source.person_id,
          system: source.system,
          external_id: row.externalId,
          source_id: source.id,
          metric: slice.metric,
          start_ms: row.startMs,
          end_ms: row.endMs,
          utc_offset: row.utcOffset ?? null,
          time_zone: row.timeZone ?? null,
          value: row.value ?? null,
          value2: row.value2 ?? null,
          label: row.label ?? null,
          producer_id: row.producerId,
          producer_name: row.producerName,
          device: row.device ?? null,
          details,
        })
        .onConflict((oc) =>
          oc.columns(["person_id", "system", "external_id"]).doUpdateSet({
            source_id: source.id,
            metric: slice.metric,
            start_ms: row.startMs,
            end_ms: row.endMs,
            utc_offset: row.utcOffset ?? null,
            time_zone: row.timeZone ?? null,
            value: row.value ?? null,
            value2: row.value2 ?? null,
            label: row.label ?? null,
            producer_id: row.producerId,
            producer_name: row.producerName,
            device: row.device ?? null,
            details,
          }),
        )
        .execute();
      upserted++;
    }

    for (const externalId of slice.delete) {
      const res = await trx
        .deleteFrom("device_readings")
        .where("person_id", "=", source.person_id)
        .where("system", "=", source.system)
        .where("external_id", "=", externalId)
        .executeTakeFirst();
      deleted += Number(res.numDeletedRows);
    }

    return { upserted, deleted };
  }

  async function applyWorkoutSlice(
    trx: Trx,
    source: SourceRow,
    slice: WorkoutSlice,
    cutoffMs: number | undefined,
  ): Promise<{ upserted: number; deleted: number }> {
    // Backfill/reset pages upsert readable workouts and apply explicit
    // tombstones without wiping older history; full wipe is Mac Clear only.
    let deleted = 0;
    let upserted = 0;
    for (const row of slice.upsert) {
      if (cutoffMs !== undefined && row.startMs < cutoffMs) continue;
      const details =
        row.details === undefined || row.details === null
          ? null
          : JSON.stringify(row.details);
      const indoor =
        row.indoor === undefined || row.indoor === null
          ? null
          : row.indoor
            ? 1
            : 0;
      await trx
        .insertInto("device_workouts")
        .values({
          person_id: source.person_id,
          system: source.system,
          external_id: row.externalId,
          source_id: source.id,
          activity: row.activity,
          start_ms: row.startMs,
          end_ms: row.endMs,
          duration_s: row.durationS,
          utc_offset: row.utcOffset ?? null,
          time_zone: row.timeZone ?? null,
          distance_m: row.distanceM ?? null,
          active_energy_kcal: row.activeEnergyKcal ?? null,
          avg_hr: row.avgHr ?? null,
          max_hr: row.maxHr ?? null,
          indoor,
          producer_id: row.producerId,
          producer_name: row.producerName,
          device: row.device ?? null,
          details,
        })
        .onConflict((oc) =>
          oc.columns(["person_id", "system", "external_id"]).doUpdateSet({
            source_id: source.id,
            activity: row.activity,
            start_ms: row.startMs,
            end_ms: row.endMs,
            duration_s: row.durationS,
            utc_offset: row.utcOffset ?? null,
            time_zone: row.timeZone ?? null,
            distance_m: row.distanceM ?? null,
            active_energy_kcal: row.activeEnergyKcal ?? null,
            avg_hr: row.avgHr ?? null,
            max_hr: row.maxHr ?? null,
            indoor,
            producer_id: row.producerId,
            producer_name: row.producerName,
            device: row.device ?? null,
            details,
          }),
        )
        .execute();
      upserted++;
    }

    for (const externalId of slice.delete) {
      const res = await trx
        .deleteFrom("device_workouts")
        .where("person_id", "=", source.person_id)
        .where("system", "=", source.system)
        .where("external_id", "=", externalId)
        .executeTakeFirst();
      deleted += Number(res.numDeletedRows);
    }

    return { upserted, deleted };
  }

  async function applySync(
    trx: Trx,
    source: SourceRow,
    req: DeviceSyncRequest,
  ): Promise<DeviceSyncAnswer> {
    const at = now();
    const cutoffMs = cutoffMsOf(await keepOf(trx), at);
    const counts = { summaries: 0, readings: 0, workouts: 0, deleted: 0 };
    const guarded = new Set<string>();
    let anyResetSucceeded = false;

    // Snapshot existing per-metric sync rows before mutating so multiple
    // slices for the same metric (e.g. `day` + `15m`) see consistent state.
    const existingByMetric = new Map<
      string,
      Awaited<ReturnType<typeof readSyncMeta>>
    >();
    const loadExisting = async (metric: string) => {
      if (!existingByMetric.has(metric)) {
        existingByMetric.set(metric, await readSyncMeta(trx, source, metric));
      }
      return existingByMetric.get(metric);
    };

    // Resolve per-metric `allowedFrom` across sibling slices in this request
    // first so a `15m` slice sees a boundary carried on its sibling `day` slice.
    const requestAllowedFrom = new Map<string, string | null>();
    for (const slice of req.summaries ?? []) {
      if (slice.allowedFrom !== undefined) {
        requestAllowedFrom.set(slice.metric, slice.allowedFrom);
      }
    }
    const boundaryZone = source.reporting_zone ?? req.reportingZone ?? "UTC";

    // Accumulate per-metric sync metadata across slices in this request (e.g.
    // a request sending both `day` and `15m` for `heart_rate`).
    const summaryMeta = new Map<string, SyncMetaUpdate>();
    for (const slice of req.summaries ?? []) {
      const existing = await loadExisting(slice.metric);
      const effectiveAllowedFrom = requestAllowedFrom.has(slice.metric)
        ? (requestAllowedFrom.get(slice.metric) ?? null)
        : (existing?.allowed_from ?? null);
      const result = await applySummarySlice(
        trx,
        source,
        slice,
        cutoffMs,
        effectiveAllowedFrom,
        boundaryZone,
      );
      counts.summaries += result.upserted;
      if (result.guarded) guarded.add(slice.metric);

      const prev = summaryMeta.get(slice.metric);
      // A no-op reset (empty-guarded or fully retention-pruned) must not
      // borrow a sibling slice's writes to trigger reset metadata changes.
      const sliceResetEffective =
        slice.reset === true && result.upserted > 0 && !result.guarded;
      const sliceCoverageActive =
        !result.guarded && !(slice.reset === true && !sliceResetEffective);
      const mergedBackfillDone = !sliceCoverageActive
        ? prev?.backfillDone
        : sliceResetEffective
          ? slice.backfillDone
          : prev?.backfillDone === true || slice.backfillDone === true
            ? true
            : (slice.backfillDone ?? prev?.backfillDone);
      summaryMeta.set(slice.metric, {
        metric: slice.metric,
        allowedFrom:
          slice.allowedFrom !== undefined
            ? slice.allowedFrom
            : prev?.allowedFrom,
        historyFrom: !sliceCoverageActive
          ? prev?.historyFrom
          : slice.historyFrom !== undefined
            ? sliceResetEffective
              ? slice.historyFrom
              : minDate(prev?.historyFrom ?? null, slice.historyFrom)
            : prev?.historyFrom,
        backfillDone: mergedBackfillDone,
        reset: sliceResetEffective || prev?.reset === true,
        status:
          result.guarded || prev?.status === "empty_guarded"
            ? "empty_guarded"
            : "ok",
        counts: {
          upserted: (prev?.counts.upserted ?? 0) + result.upserted,
          replaced: (prev?.counts.replaced ?? 0) + result.replaced,
          deleted: 0,
        },
      });
    }
    for (const meta of summaryMeta.values()) {
      const existing = await loadExisting(meta.metric);
      if (await upsertSyncMeta(trx, source, at, req, meta, existing)) {
        anyResetSucceeded = true;
      }
    }

    for (const slice of req.readings ?? []) {
      const existing = await loadExisting(slice.metric);
      const result = await applyReadingSlice(trx, source, slice, cutoffMs);
      counts.readings += result.upserted;
      counts.deleted += result.deleted;
      if (
        await upsertSyncMeta(
          trx,
          source,
          at,
          req,
          {
            metric: slice.metric,
            allowedFrom: slice.allowedFrom,
            historyFrom: slice.historyFrom,
            backfillDone: slice.backfillDone,
            reset: slice.reset,
            status: "ok",
            counts: {
              upserted: result.upserted,
              replaced: 0,
              deleted: result.deleted,
            },
          },
          existing,
        )
      ) {
        anyResetSucceeded = true;
      }
    }

    if (req.workouts !== undefined) {
      const existing = await loadExisting("workout");
      const result = await applyWorkoutSlice(
        trx,
        source,
        req.workouts,
        cutoffMs,
      );
      counts.workouts += result.upserted;
      counts.deleted += result.deleted;
      if (
        await upsertSyncMeta(
          trx,
          source,
          at,
          req,
          {
            metric: "workout",
            allowedFrom: req.workouts.allowedFrom,
            historyFrom: req.workouts.historyFrom,
            backfillDone: req.workouts.backfillDone,
            reset: req.workouts.reset,
            status: "ok",
            counts: {
              upserted: result.upserted,
              replaced: 0,
              deleted: result.deleted,
            },
          },
          existing,
        )
      ) {
        anyResetSucceeded = true;
      }
    }

    // Persist reporting_zone on first sync (and only change it later when a
    // generation-bumped reset actually wrote data), so short travel or an
    // empty-guarded reset never shifts daily history.
    const nextZone =
      req.reportingZone !== undefined &&
      (source.reporting_zone === null || anyResetSucceeded)
        ? req.reportingZone
        : source.reporting_zone;

    await trx
      .updateTable("device_sources")
      .set({ last_sync_at: at, reporting_zone: nextZone })
      .where("person_id", "=", source.person_id)
      .where("id", "=", source.id)
      .execute();

    return {
      ok: true,
      syncedAt: at,
      counts,
      guarded: [...guarded].toSorted(),
    };
  }

  return {
    /** A source bound to its person for good; the person may be left out only when there is one. */
    addSource: async (input: {
      name: string;
      system: System;
      personId?: string;
    }): Promise<AddSource> => {
      const people = await db
        .selectFrom("people")
        .select(["id", "display_name as name"])
        .orderBy("display_name")
        .execute();
      const person =
        input.personId === undefined
          ? people.length === 1
            ? people[0]
            : undefined
          : people.find((one) => one.id === input.personId);
      if (person === undefined) return { needsPerson: people };
      const id = uuid();
      await db
        .insertInto("device_sources")
        .values({
          id,
          person_id: person.id,
          system: input.system,
          name: input.name,
          created_at: now(),
        })
        .execute();
      return {
        source: { id, name: input.name, system: input.system, person },
      };
    },

    /**
     * Synchronous atomic sync from a paired app: validates the request whole,
     * re-checks that the pairing is still active inside the transaction,
     * binds the source strictly to the app's person, and commits all slices.
     */
    syncApp: async (
      app: { id: string; personId: string },
      raw: unknown,
    ): Promise<SyncOutcome> => {
      const parsed = parseSyncRequest(raw);
      if (!parsed.ok) return { status: "invalid", reason: parsed.reason };
      return db.transaction().execute(async (trx): Promise<SyncOutcome> => {
        const paired = await trx
          .selectFrom("paired_apps")
          .select(["id", "name", "revoked_at"])
          .where("person_id", "=", app.personId)
          .where("id", "=", app.id)
          .executeTakeFirst();
        if (paired === undefined || paired.revoked_at !== null) {
          return { status: "unpaired" };
        }
        let source = await trx
          .selectFrom("device_sources")
          .select(["id", "person_id", "system", "reporting_zone"])
          .where("person_id", "=", app.personId)
          .where("paired_app_id", "=", app.id)
          .executeTakeFirst();
        if (source === undefined) {
          const id = uuid();
          await trx
            .insertInto("device_sources")
            .values({
              id,
              person_id: app.personId,
              system: "apple_health",
              name: paired.name,
              created_at: now(),
              paired_app_id: app.id,
            })
            .execute();
          source = {
            id,
            person_id: app.personId,
            system: "apple_health",
            reporting_zone: null,
          };
        }
        const answer = await applySync(trx, source, parsed.request);
        return { status: "ok", answer };
      });
    },

    /** Synchronous atomic sync into an existing source ID (CLI import & tests). */
    syncSource: async (
      sourceId: string,
      raw: unknown,
    ): Promise<SyncOutcome> => {
      const parsed = parseSyncRequest(raw);
      if (!parsed.ok) return { status: "invalid", reason: parsed.reason };
      return db.transaction().execute(async (trx): Promise<SyncOutcome> => {
        const source = await trx
          .selectFrom("device_sources")
          .select(["id", "person_id", "system", "reporting_zone"])
          .where("id", "=", sourceId)
          .executeTakeFirst();
        if (source === undefined) return { status: "no_such_source" };
        const answer = await applySync(trx, source, parsed.request);
        return { status: "ok", answer };
      });
    },

    /**
     * Explicit manual clear for one source: removes all its summaries,
     * readings, workouts, and sync coverage in one transaction, keeping the
     * source binding itself. Returns false if the source does not exist.
     */
    clearSource: (sourceId: string): Promise<boolean> =>
      db.transaction().execute(async (trx) => {
        const source = await trx
          .selectFrom("device_sources")
          .select(["id", "person_id"])
          .where("id", "=", sourceId)
          .executeTakeFirst();
        if (source === undefined) return false;
        await trx
          .deleteFrom("device_summaries")
          .where("person_id", "=", source.person_id)
          .where("source_id", "=", source.id)
          .execute();
        await trx
          .deleteFrom("device_readings")
          .where("person_id", "=", source.person_id)
          .where("source_id", "=", source.id)
          .execute();
        await trx
          .deleteFrom("device_workouts")
          .where("person_id", "=", source.person_id)
          .where("source_id", "=", source.id)
          .execute();
        await trx
          .deleteFrom("device_sync")
          .where("person_id", "=", source.person_id)
          .where("source_id", "=", source.id)
          .execute();
        await trx
          .updateTable("device_sources")
          .set({ last_sync_at: null, reporting_zone: null })
          .where("person_id", "=", source.person_id)
          .where("id", "=", source.id)
          .execute();
        return true;
      }),

    keep: () => keepOf(db),

    /**
     * What keeping device data for `keep` would delete now: every summary,
     * reading, and workout measured before the cutoff.
     */
    preview: async (
      keep: Keep,
    ): Promise<{ values: number; before: string | null }> => {
      const cutoffMs = cutoffMsOf(keep, now());
      if (cutoffMs === undefined) return { values: 0, before: null };
      const [summaries, readings, workouts] = await Promise.all([
        db
          .selectFrom("device_summaries")
          .select((eb) => eb.fn.countAll<number>().as("count"))
          .where("start_ms", "<", cutoffMs)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("device_readings")
          .select((eb) => eb.fn.countAll<number>().as("count"))
          .where("start_ms", "<", cutoffMs)
          .executeTakeFirstOrThrow(),
        db
          .selectFrom("device_workouts")
          .select((eb) => eb.fn.countAll<number>().as("count"))
          .where("start_ms", "<", cutoffMs)
          .executeTakeFirstOrThrow(),
      ]);
      return {
        values: summaries.count + readings.count + workouts.count,
        before: new Date(cutoffMs).toISOString(),
      };
    },

    /** Saves how long device data is kept; a shorter time is cleaned at once by the caller. */
    setKeep: async (keep: Keep) => {
      await db
        .insertInto("settings")
        .values({ key: KEEP_SETTING, value: keep })
        .onConflict((oc) => oc.column("key").doUpdateSet({ value: keep }))
        .execute();
    },

    /**
     * Deletes summaries, readings, and workouts older than the kept time, in
     * bounded chunks so other reads and writes stay responsive.
     */
    cleanUp: async (): Promise<{ values: number }> => {
      let values = 0;
      const people = await db.selectFrom("people").select("id").execute();
      for (const { id: personId } of people) {
        for (const grain of ["15m", "day"] as const) {
          for (;;) {
            const gone = await db.transaction().execute(async (trx) => {
              const cutoffMs = cutoffMsOf(await keepOf(trx), now());
              if (cutoffMs === undefined) return 0;
              const res = await sql`
                DELETE FROM device_summaries WHERE (person_id, source_id, metric, grain, start_ms) IN (
                  SELECT person_id, source_id, metric, grain, start_ms FROM device_summaries
                  WHERE person_id = ${personId} AND grain = ${grain} AND start_ms < ${cutoffMs}
                  LIMIT ${CHUNK}
                )`.execute(trx);
              return Number(res.numAffectedRows ?? 0);
            });
            values += gone;
            await nextTurn();
            if (gone < CHUNK) break;
          }
        }
        for (;;) {
          const gone = await db.transaction().execute(async (trx) => {
            const cutoffMs = cutoffMsOf(await keepOf(trx), now());
            if (cutoffMs === undefined) return 0;
            const res = await sql`
              DELETE FROM device_readings WHERE (person_id, system, external_id) IN (
                SELECT person_id, system, external_id FROM device_readings
                WHERE person_id = ${personId} AND start_ms < ${cutoffMs}
                LIMIT ${CHUNK}
              )`.execute(trx);
            return Number(res.numAffectedRows ?? 0);
          });
          values += gone;
          await nextTurn();
          if (gone < CHUNK) break;
        }
        for (;;) {
          const gone = await db.transaction().execute(async (trx) => {
            const cutoffMs = cutoffMsOf(await keepOf(trx), now());
            if (cutoffMs === undefined) return 0;
            const res = await sql`
              DELETE FROM device_workouts WHERE (person_id, system, external_id) IN (
                SELECT person_id, system, external_id FROM device_workouts
                WHERE person_id = ${personId} AND start_ms < ${cutoffMs}
                LIMIT ${CHUNK}
              )`.execute(trx);
            return Number(res.numAffectedRows ?? 0);
          });
          values += gone;
          await nextTurn();
          if (gone < CHUNK) break;
        }
      }
      return { values };
    },

    /** Each source with what Settings › Data › Device data shows of it. */
    sources: async (): Promise<DeviceSource[]> => {
      const [sources, summaries, readings, workouts, syncRows] =
        await Promise.all([
          db
            .selectFrom("device_sources as s")
            .innerJoin("people as p", "p.id", "s.person_id")
            .select([
              "s.id",
              "s.name",
              "s.system",
              "s.person_id",
              "p.display_name",
              "s.last_sync_at",
              "s.reporting_zone",
            ])
            .orderBy("p.display_name")
            .orderBy("s.created_at")
            .execute(),
          db
            .selectFrom("device_summaries")
            .select(["source_id", (eb) => eb.fn.countAll<number>().as("count")])
            .groupBy("source_id")
            .execute(),
          db
            .selectFrom("device_readings")
            .select(["source_id", (eb) => eb.fn.countAll<number>().as("count")])
            .groupBy("source_id")
            .execute(),
          db
            .selectFrom("device_workouts")
            .select(["source_id", (eb) => eb.fn.countAll<number>().as("count")])
            .groupBy("source_id")
            .execute(),
          db
            .selectFrom("device_sync")
            .select(["source_id", "metric", "last_status", "allowed_from"])
            .orderBy("metric")
            .execute(),
        ]);

      const sumMap = new Map(summaries.map((r) => [r.source_id, r.count]));
      const readMap = new Map(readings.map((r) => [r.source_id, r.count]));
      const workMap = new Map(workouts.map((r) => [r.source_id, r.count]));
      const guardMap = new Map<string, string[]>();
      const allowedMap = new Map<string, { value: string; ms: number }>();
      for (const row of syncRows) {
        if (row.last_status === "empty_guarded") {
          const list = guardMap.get(row.source_id) ?? [];
          list.push(row.metric);
          guardMap.set(row.source_id, list);
        }
        if (row.allowed_from !== null) {
          const ms = Date.parse(row.allowed_from);
          const prev = allowedMap.get(row.source_id);
          if (
            prev === undefined ||
            (!Number.isNaN(ms) && !Number.isNaN(prev.ms)
              ? ms > prev.ms
              : row.allowed_from > prev.value)
          ) {
            allowedMap.set(row.source_id, { value: row.allowed_from, ms });
          }
        }
      }

      return sources.map((source) => ({
        id: source.id,
        name: source.name,
        system: source.system as System,
        person: { id: source.person_id, name: source.display_name },
        summaries: sumMap.get(source.id) ?? 0,
        readings: readMap.get(source.id) ?? 0,
        workouts: workMap.get(source.id) ?? 0,
        lastSyncAt: source.last_sync_at,
        reportingZone: source.reporting_zone,
        guardedMetrics: guardMap.get(source.id) ?? [],
        allowedFrom: allowedMap.get(source.id)?.value ?? null,
      }));
    },
  };
}

export type Devices = ReturnType<typeof devices>;
