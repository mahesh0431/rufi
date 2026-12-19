import type { DevicePreview } from "@rufi/contracts/devices";
import { sql } from "kysely";
import type { Store } from "../store/database.ts";
import {
  localToUtcMs,
  formatInZone,
  SLEEP_QUERY_PAD_MS,
  summarizeSleepNights,
  type SleepEpisodeSummary,
} from "./sleep.ts";

export const DAY_MS = 86_400_000;

export function parseDayUtcMs(text: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const ms = Date.parse(text + "T00:00:00Z");
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text
    ? undefined
    : ms;
}

export function addDays(day: string, delta: number) {
  const ms = parseDayUtcMs(day);
  return ms === undefined
    ? day
    : new Date(ms + delta * DAY_MS).toISOString().slice(0, 10);
}

export async function deviceContext(store: Store, personId: string) {
  const sources = await store.query
    .selectFrom("device_sources")
    .select(["id", "system", "name", "reporting_zone", "last_sync_at"])
    .where("person_id", "=", personId)
    .orderBy("last_sync_at", "desc")
    .orderBy("created_at", "desc")
    .orderBy("id")
    .execute();
  return {
    sources,
    personId,
    ranks: new Map(sources.map((s, i) => [s.id, i])),
    reportingZone:
      sources.find((s) => s.reporting_zone !== null)?.reporting_zone ??
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    lastSyncAt: sources[0]?.last_sync_at ?? null,
  };
}
export type DeviceContext = Awaited<ReturnType<typeof deviceContext>>;

// Pick one sender independently for each metric and bucket. Older senders
// can fill gaps, but overlapping totals must never be added together.
export function preferredBuckets<
  T extends { metric: string; source_id: string },
  K extends string | number,
>(
  rows: readonly T[],
  ranks: ReadonlyMap<string, number>,
  key: (row: T) => K | null,
) {
  const result = new Map<string, Map<K, T>>();
  for (const row of rows) {
    const bucket = key(row);
    if (bucket === null) continue;
    const group = result.get(row.metric) ?? new Map<K, T>();
    const prev = group.get(bucket);
    if (
      !prev ||
      (ranks.get(row.source_id) ?? Infinity) <
        (ranks.get(prev.source_id) ?? Infinity)
    )
      group.set(bucket, row);
    result.set(row.metric, group);
  }
  return result;
}

export async function dailySummaries(
  store: Store,
  ctx: DeviceContext,
  metrics: readonly string[],
  from: string,
  to: string,
  sourceId?: string,
) {
  let q = store.query
    .selectFrom("device_summaries")
    .selectAll()
    .where("person_id", "=", ctx.personId)
    .where("metric", "in", metrics)
    .where("grain", "=", "day")
    .where("local_date", ">=", from)
    .where("local_date", "<=", to);
  if (sourceId !== undefined) q = q.where("source_id", "=", sourceId);
  return preferredBuckets(
    await q.orderBy("local_date").orderBy("start_ms").execute(),
    ctx.ranks,
    (r) => r.local_date,
  );
}

interface Filters {
  sourceId?: string;
  producer?: string;
  fromMs?: number;
  toMs?: number;
}
export async function sleepRows(
  store: Store,
  personId: string,
  filters: Filters,
) {
  let q = store.query
    .selectFrom("device_readings")
    .select([
      "source_id",
      "start_ms",
      "end_ms",
      "label",
      "producer_id",
      "producer_name",
    ])
    .where("person_id", "=", personId)
    .where("metric", "=", "sleep");
  if (filters.sourceId !== undefined)
    q = q.where("source_id", "=", filters.sourceId);
  if (filters.producer !== undefined)
    q = q.where("producer_id", "=", filters.producer);
  if (filters.fromMs !== undefined)
    q = q.where("end_ms", ">", filters.fromMs - SLEEP_QUERY_PAD_MS);
  if (filters.toMs !== undefined)
    q = q.where("start_ms", "<", filters.toMs + SLEEP_QUERY_PAD_MS);
  return (await q.orderBy("start_ms").orderBy("external_id").execute()).filter(
    (r): r is typeof r & { label: string } => r.label !== null,
  );
}

export function groupNights<T extends SleepEpisodeSummary>(episodes: T[]) {
  const nights = new Map<string, { main: T; naps: T[]; napMin: number }>();
  for (const [date, group] of Map.groupBy(episodes, (e) => e.wake_date)) {
    const main = group.find((e) => e.kind === "main");
    if (!main) continue;
    const naps = group.filter((e) => e.kind === "nap");
    nights.set(date, {
      main,
      naps,
      napMin:
        Math.round(naps.reduce((total, n) => total + n.asleep_min, 0) * 10) /
        10,
    });
  }
  return nights;
}

export async function readNights(
  store: Store,
  ctx: DeviceContext,
  from: string,
  to: string,
) {
  const { personId, reportingZone } = ctx;
  const rows = await sleepRows(store, personId, {
    fromMs: localToUtcMs(from, reportingZone),
    toMs: localToUtcMs(addDays(to, 1), reportingZone),
  });
  return groupNights(
    summarizeSleepNights(rows, { reportingZone, fromDate: from, toDate: to }),
  );
}

export const EVENT_PAGE_SIZE = 100;
interface EventQuery extends Filters {
  limit: number;
  after?: { s: number; y?: string; e?: string };
}

function eventWhere(
  personId: string,
  { fromMs, toMs, sourceId, producer, after }: EventQuery,
) {
  return sql<boolean>`person_id = ${personId}
    ${fromMs !== undefined ? sql`AND start_ms >= ${fromMs}` : sql``}
    ${toMs !== undefined ? sql`AND start_ms < ${toMs}` : sql``}
    ${sourceId !== undefined ? sql`AND source_id = ${sourceId}` : sql``}
    ${producer !== undefined ? sql`AND producer_id = ${producer}` : sql``}
    ${after?.y !== undefined && after.e !== undefined ? sql`AND (start_ms, system, external_id) < (${after.s},${after.y},${after.e})` : sql``}`;
}

export function readingPage(
  store: Store,
  personId: string,
  filters: EventQuery,
  metric?: string,
) {
  return store.query
    .selectFrom("device_readings")
    .selectAll()
    .where(eventWhere(personId, filters))
    .where("metric", metric === undefined ? "!=" : "=", metric ?? "sleep")
    .orderBy("start_ms", "desc")
    .orderBy("system", "desc")
    .orderBy("external_id", "desc")
    .limit(filters.limit)
    .execute();
}
export function workoutPage(
  store: Store,
  personId: string,
  filters: EventQuery,
  activity?: string,
) {
  let q = store.query
    .selectFrom("device_workouts")
    .selectAll()
    .where(eventWhere(personId, filters));
  if (activity !== undefined) q = q.where("activity", "=", activity);
  return q
    .orderBy("start_ms", "desc")
    .orderBy("system", "desc")
    .orderBy("external_id", "desc")
    .limit(filters.limit)
    .execute();
}

// An in-bed or awake marker by itself is not a new night.
export async function latestNight(store: Store, ctx: DeviceContext) {
  const last = await store.query
    .selectFrom("device_readings")
    .select("end_ms")
    .where("person_id", "=", ctx.personId)
    .where("metric", "=", "sleep")
    .where("label", "in", ["core", "deep", "rem", "asleep_unspecified"])
    .whereRef("end_ms", ">", "start_ms")
    .orderBy("start_ms", "desc")
    .orderBy("end_ms", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!last) return undefined;
  const rows = await sleepRows(store, ctx.personId, {
    fromMs: last.end_ms - DAY_MS,
    toMs: last.end_ms,
  });
  return [
    ...groupNights(
      summarizeSleepNights(rows, { reportingZone: ctx.reportingZone }),
    ).values(),
  ].at(-1);
}

export function parseDetails(
  text: string | null,
): Record<string, unknown> | undefined {
  if (text === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function latestSummary(
  store: Store,
  ctx: DeviceContext,
  metric: string,
  supports15m: boolean,
): Promise<DevicePreview | null> {
  const base = store.query
    .selectFrom("device_summaries")
    .select(["metric", "source_id", "start_ms", "local_date", "sum", "avg"])
    .where("person_id", "=", ctx.personId)
    .where("metric", "=", metric);
  // Keep ties so the same sender wins here and in the series.
  const daily = base.where("grain", "=", "day");
  let rows = await daily
    .where(
      "local_date",
      "=",
      daily
        .clearSelect()
        .select("local_date")
        .orderBy("local_date", "desc")
        .limit(1),
    )
    .orderBy("start_ms")
    .execute();
  if (!rows.length && supports15m) {
    const fine = base.where("grain", "=", "15m");
    rows = await fine
      .where(
        "start_ms",
        "=",
        fine
          .clearSelect()
          .select("start_ms")
          .orderBy("start_ms", "desc")
          .limit(1),
      )
      .execute();
  }
  const row = preferredBuckets(rows, ctx.ranks, (r) => r.metric)
    .get(metric)
    ?.get(metric);
  if (!row) return null;
  const start = formatInZone(row.start_ms, ctx.reportingZone);
  return {
    date: row.local_date ?? start.date,
    ...(row.local_date === null && { observedAt: start.local }),
    value: row.sum ?? row.avg,
    sourceId: row.source_id,
    producer: null,
  };
}
