import type {
  DeviceBucket,
  DeviceCoverage,
  DeviceDetail,
  DeviceMonthBucket,
  DeviceNight,
  DeviceOverview,
  DeviceReading,
  DeviceWorkout,
} from "@rufi/contracts/devices";
import { SUMMARY_METRICS } from "@rufi/contracts/devices";
import type { Store } from "../store/database.ts";
import { signHmac, verifyHmac } from "./cursors.ts";
import {
  addDays,
  dailySummaries,
  DAY_MS,
  deviceContext,
  EVENT_PAGE_SIZE,
  groupNights,
  latestNight,
  latestSummary,
  parseDayUtcMs,
  parseDetails,
  preferredBuckets,
  readingPage,
  readNights,
  sleepRows,
  workoutPage,
  type DeviceContext,
} from "./selectors.ts";
import { formatInZone, localToUtcMs, sleepHypnogram } from "./sleep.ts";
import { DEVICE_TYPES } from "./types.ts";

export class InvalidDeviceQuery extends Error {}

type Reading = Awaited<ReturnType<typeof readingPage>>[number];
type Workout = Awaited<ReturnType<typeof workoutPage>>[number];

function event(row: Reading | Workout, zone: string) {
  const start = formatInZone(row.start_ms, zone);
  return {
    id: row.external_id,
    startedAt: start.local,
    endedAt: formatInZone(row.end_ms, zone).local,
    tzOffsetMin: row.utc_offset ?? start.utcOffset,
    sourceId: row.source_id,
    producer: row.producer_name,
    producerId: row.producer_id,
    device: row.device,
    details: parseDetails(row.details) ?? null,
  };
}
function workout(row: Workout, zone: string): DeviceWorkout {
  return {
    ...event(row, zone),
    activity: row.activity,
    activeMin: row.duration_s / 60,
    distanceM: row.distance_m,
    energyKcal: row.active_energy_kcal,
    hrAvgBpm: row.avg_hr,
    hrMaxBpm: row.max_hr,
    indoor: row.indoor === null ? null : row.indoor === 1,
  };
}
function reading(row: Reading, zone: string): DeviceReading {
  return {
    ...event(row, zone),
    value: row.value,
    value2: row.value2,
    label: row.label,
  };
}

async function connections(
  store: Store,
  ctx: DeviceContext,
): Promise<DeviceOverview["sources"]> {
  const { personId } = ctx;
  const [summaryRows, readingRows, workoutRows] = await Promise.all([
    store.query
      .selectFrom("device_summaries")
      .select((eb) => [
        "source_id",
        "metric",
        "grain",
        eb.fn.max<number>("start_ms").as("last_start_ms"),
        eb.fn.max<number>("end_ms").as("last_end_ms"),
      ])
      .where("person_id", "=", personId)
      .groupBy(["source_id", "metric", "grain"])
      .execute(),
    store.query
      .selectFrom("device_readings")
      .select((eb) => [
        "source_id",
        "producer_id",
        eb.fn.max<string>("producer_name").as("producer_name"),
        "metric",
        eb.fn.max<number>("end_ms").as("last_ms"),
      ])
      .where("person_id", "=", personId)
      .groupBy(["source_id", "producer_id", "metric"])
      .execute(),
    store.query
      .selectFrom("device_workouts")
      .select((eb) => [
        "source_id",
        "producer_id",
        eb.fn.max<string>("producer_name").as("producer_name"),
        eb.fn.max<number>("end_ms").as("last_ms"),
      ])
      .where("person_id", "=", personId)
      .groupBy(["source_id", "producer_id"])
      .execute(),
  ]);

  return ctx.sources.flatMap((s) => {
    if (s.last_sync_at === null) return [];
    const metricSet = new Set<string>();
    const timestamps: number[] = [];
    for (const row of summaryRows) {
      if (row.source_id !== s.id) continue;
      metricSet.add(row.metric);
      // 15m buckets represent observed intervals; daily summaries end at
      // tomorrow's local midnight, so use start_ms so a daily boundary never
      // outranks observed readings or displays tomorrow.
      const ts = row.grain === "15m" ? row.last_end_ms : row.last_start_ms;
      if (typeof ts === "number") timestamps.push(ts);
    }

    const producerMap = new Map<
      string,
      { name: string; metrics: Set<string>; latestMs: number | null }
    >();
    const recordProducer = (
      producerId: string,
      producerName: string,
      metric: string,
      lastMs: number | null | undefined,
    ) => {
      metricSet.add(metric);
      if (typeof lastMs === "number") timestamps.push(lastMs);
      const entry = producerMap.get(producerId) ?? {
        name: producerName,
        metrics: new Set<string>(),
        latestMs: null,
      };
      entry.metrics.add(metric);
      if (
        typeof lastMs === "number" &&
        (entry.latestMs === null || lastMs > entry.latestMs)
      ) {
        entry.latestMs = lastMs;
      }
      producerMap.set(producerId, entry);
    };

    for (const row of readingRows) {
      if (row.source_id !== s.id) continue;
      recordProducer(
        row.producer_id,
        row.producer_name,
        row.metric,
        row.last_ms,
      );
    }
    for (const row of workoutRows) {
      if (row.source_id !== s.id) continue;
      recordProducer(
        row.producer_id,
        row.producer_name,
        "workout",
        row.last_ms,
      );
    }

    const latestMs = timestamps.length > 0 ? Math.max(...timestamps) : null;

    const producers = Array.from(producerMap.entries())
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([id, entry]) => ({
        id,
        name: entry.name,
        metrics: Array.from(entry.metrics).toSorted(),
        latestAt:
          entry.latestMs !== null
            ? new Date(entry.latestMs).toISOString()
            : null,
      }));

    return [
      {
        id: s.id,
        system: s.system,
        name: s.name,
        reportingZone: s.reporting_zone,
        lastSyncAt: s.last_sync_at,
        latestReadingAt:
          latestMs !== null ? new Date(latestMs).toISOString() : null,
        metrics: Array.from(metricSet).toSorted(),
        producers,
      },
    ];
  });
}

export async function deviceOverview(
  store: Store,
  personId: string,
  now: Date,
): Promise<DeviceOverview> {
  const ctx = await deviceContext(store, personId);
  const { reportingZone, lastSyncAt } = ctx;
  const today = formatInZone(now.getTime(), reportingZone).date;
  const from = addDays(today, -6);
  const slots = (get: (date: string) => number | null | undefined) =>
    Array.from({ length: 7 }, (_, i) => {
      const date = addDays(from, i);
      return { date, value: get(date) ?? null };
    });
  const [sources, daily, nights, recent] = await Promise.all([
    connections(store, ctx),
    dailySummaries(store, ctx, SUMMARY_METRICS, from, today),
    readNights(store, ctx, from, today),
    workoutPage(store, personId, { limit: 2 }),
  ]);
  const metrics: DeviceOverview["metrics"] = [];
  for (const spec of DEVICE_TYPES) {
    if (spec.storage === "workout") continue;
    const { key, unit } = spec;
    if (spec.storage === "summary") {
      const supports15m = spec.grains.includes("15m");
      const days = slots((date) => {
        const row = daily.get(key)?.get(date);
        return row?.sum ?? row?.avg;
      });
      metrics.push({
        key,
        unit,
        kind: "summary",
        supports15m,
        days,
        latest: await latestSummary(store, ctx, key, supports15m),
      });
    } else if (key === "sleep") {
      const night = await latestNight(store, ctx);
      const latest = night
        ? {
            date: night.main.wake_date,
            value: night.main.asleep_min,
            napMin: night.napMin,
            sourceId: night.main.source_id ?? null,
            producer: night.main.producer_name,
            producerId: night.main.producer_id,
          }
        : null;
      metrics.push({
        key,
        kind: "sleep",
        unit: "min",
        supports15m: false,
        days: slots((date) => nights.get(date)?.main.asleep_min),
        latest,
      });
    } else {
      const [r] = await readingPage(store, personId, { limit: 1 }, key);
      const start = r && formatInZone(r.start_ms, reportingZone);
      const latest =
        r && start
          ? {
              date: start.date,
              observedAt: start.local,
              value: r.value,
              value2: r.value2,
              label: r.label,
              sourceId: r.source_id,
              producer: r.producer_name,
              producerId: r.producer_id,
            }
          : null;
      metrics.push({ key, kind: "reading", unit, supports15m: false, latest });
    }
  }
  return {
    reportingZone,
    today,
    lastSyncAt,
    sources,
    metrics,
    recentWorkouts: recent.map((r) => workout(r, reportingZone)),
  };
}

async function coverageFor(
  store: Store,
  ctx: DeviceContext,
  metric: string,
  sourceId?: string,
  producer?: string,
): Promise<DeviceCoverage[]> {
  // Coverage belongs to the sender, even if this date range contains no events.
  let sources = ctx.sources.filter(
    (s) => sourceId === undefined || s.id === sourceId,
  );
  if (producer !== undefined) {
    const senders =
      metric === "workout"
        ? await store.query
            .selectFrom("device_workouts")
            .select("source_id")
            .distinct()
            .where("person_id", "=", ctx.personId)
            .where("producer_id", "=", producer)
            .execute()
        : await store.query
            .selectFrom("device_readings")
            .select("source_id")
            .distinct()
            .where("person_id", "=", ctx.personId)
            .where("producer_id", "=", producer)
            .where("metric", "=", metric)
            .execute();
    sources = sources.filter((s) => senders.some((r) => r.source_id === s.id));
  }
  const rows = await store.query
    .selectFrom("device_sync")
    .selectAll()
    .where("person_id", "=", ctx.personId)
    .where("metric", "=", metric)
    .execute();
  return sources.map((s) => {
    const row = rows.find((r) => r.source_id === s.id);
    return {
      sourceId: s.id,
      name: s.name,
      system: s.system,
      syncedAt: row?.synced_at ?? null,
      allowedFrom: row?.allowed_from ?? null,
      historyFrom: row?.history_from ?? null,
      backfillDone: row ? row.backfill_done === 1 : null,
      status:
        row?.last_status === "empty_guarded"
          ? "empty_guarded"
          : row
            ? "ok"
            : null,
    };
  });
}

function eventCursor(token: string, scope: string) {
  const cursor = verifyHmac(token);
  if (
    cursor?.scope !== scope ||
    typeof cursor.s !== "number" ||
    typeof cursor.y !== "string" ||
    typeof cursor.e !== "string"
  )
    throw new InvalidDeviceQuery();
  return { s: cursor.s, y: cursor.y, e: cursor.e };
}

function parseCalendarYear(raw: string): number | undefined {
  if (!/^\d{4}$/.test(raw)) return undefined;
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1970 && num <= 2100 ? num : undefined;
}

function emptyYearMonths(year: number): DeviceMonthBucket[] {
  return Array.from({ length: 12 }, (_, idx) => ({
    month: `${String(year)}-${String(idx + 1).padStart(2, "0")}`,
    count: 0,
    valueCount: 0,
    value2Count: 0,
    sum: null,
    mean: null,
    mean2: null,
    min: null,
    max: null,
  }));
}

function summarizeSummaryYear(
  year: number,
  items: readonly DeviceBucket[],
): DeviceMonthBucket[] {
  const buckets = emptyYearMonths(year);
  const byMonth = new Map<string, DeviceBucket[]>();
  for (const item of items) {
    const key = item.date.slice(0, 7);
    const list = byMonth.get(key) ?? [];
    list.push(item);
    byMonth.set(key, list);
  }
  return buckets.map((empty) => {
    const list = byMonth.get(empty.month);
    if (!list || list.length === 0) return empty;
    const vals: number[] = [];
    let sumTotal = 0;
    let hasSum = false;
    let lo: number | null = null;
    let hi: number | null = null;
    for (const item of list) {
      const val = item.sum ?? item.mean;
      if (val === null || !Number.isFinite(val)) continue;
      vals.push(val);
      if (item.sum !== null && Number.isFinite(item.sum)) {
        hasSum = true;
        sumTotal += item.sum;
      }
      const lowCandidate = item.min ?? val;
      const highCandidate = item.max ?? val;
      if (Number.isFinite(lowCandidate)) {
        lo = lo === null ? lowCandidate : Math.min(lo, lowCandidate);
      }
      if (Number.isFinite(highCandidate)) {
        hi = hi === null ? highCandidate : Math.max(hi, highCandidate);
      }
    }
    if (vals.length === 0) return empty;
    const total = vals.reduce((acc, v) => acc + v, 0);
    return {
      month: empty.month,
      count: vals.length,
      valueCount: vals.length,
      value2Count: 0,
      sum: hasSum ? sumTotal : null,
      mean: total / vals.length,
      mean2: null,
      min: lo,
      max: hi,
    };
  });
}

function summarizeSleepYear(
  year: number,
  items: readonly DeviceNight[],
): DeviceMonthBucket[] {
  const buckets = emptyYearMonths(year);
  const byMonth = new Map<string, number[]>();
  for (const night of items) {
    if (!Number.isFinite(night.mainMin)) continue;
    const key = night.date.slice(0, 7);
    const list = byMonth.get(key) ?? [];
    list.push(night.mainMin);
    byMonth.set(key, list);
  }
  return buckets.map((empty) => {
    const list = byMonth.get(empty.month);
    if (!list || list.length === 0) return empty;
    const total = list.reduce((acc, v) => acc + v, 0);
    return {
      month: empty.month,
      count: list.length,
      valueCount: list.length,
      value2Count: 0,
      sum: total,
      mean: total / list.length,
      mean2: null,
      min: Math.min(...list),
      max: Math.max(...list),
    };
  });
}

async function summarizeReadingYear(
  store: Store,
  personId: string,
  metric: string,
  year: number,
  reportingZone: string,
  filters: {
    sourceId?: string;
    producer?: string;
    fromMs: number;
    toMs: number;
  },
): Promise<DeviceMonthBucket[]> {
  let q = store.query
    .selectFrom("device_readings")
    .select(["start_ms", "value", "value2"])
    .where("person_id", "=", personId)
    .where("metric", "=", metric)
    .where("start_ms", ">=", filters.fromMs)
    .where("start_ms", "<", filters.toMs);
  if (filters.sourceId !== undefined)
    q = q.where("source_id", "=", filters.sourceId);
  if (filters.producer !== undefined)
    q = q.where("producer_id", "=", filters.producer);
  const rows = await q.execute();

  const buckets = emptyYearMonths(year);
  const byMonth = new Map<
    string,
    { count: number; v1: number[]; v2: number[] }
  >();
  for (const row of rows) {
    const month = formatInZone(row.start_ms, reportingZone).date.slice(0, 7);
    const entry = byMonth.get(month) ?? { count: 0, v1: [], v2: [] };
    entry.count += 1;
    if (row.value !== null && Number.isFinite(row.value)) {
      entry.v1.push(row.value);
    }
    if (row.value2 !== null && Number.isFinite(row.value2)) {
      entry.v2.push(row.value2);
    }
    byMonth.set(month, entry);
  }
  return buckets.map((empty) => {
    const entry = byMonth.get(empty.month);
    if (!entry || entry.count === 0) return empty;
    const mean =
      entry.v1.length > 0
        ? entry.v1.reduce((acc, v) => acc + v, 0) / entry.v1.length
        : null;
    const mean2 =
      entry.v2.length > 0
        ? entry.v2.reduce((acc, v) => acc + v, 0) / entry.v2.length
        : null;
    return {
      month: empty.month,
      count: entry.count,
      valueCount: entry.v1.length,
      value2Count: entry.v2.length,
      sum: null,
      mean,
      mean2,
      min: entry.v1.length > 0 ? Math.min(...entry.v1) : null,
      max: entry.v1.length > 0 ? Math.max(...entry.v1) : null,
    };
  });
}

async function summarizeWorkoutYear(
  store: Store,
  personId: string,
  year: number,
  reportingZone: string,
  filters: {
    sourceId?: string;
    producer?: string;
    fromMs: number;
    toMs: number;
  },
): Promise<DeviceMonthBucket[]> {
  let q = store.query
    .selectFrom("device_workouts")
    .select(["start_ms", "duration_s"])
    .where("person_id", "=", personId)
    .where("start_ms", ">=", filters.fromMs)
    .where("start_ms", "<", filters.toMs);
  if (filters.sourceId !== undefined)
    q = q.where("source_id", "=", filters.sourceId);
  if (filters.producer !== undefined)
    q = q.where("producer_id", "=", filters.producer);
  const rows = await q.execute();

  const buckets = emptyYearMonths(year);
  const byMonth = new Map<string, number[]>();
  for (const row of rows) {
    const mins = row.duration_s / 60;
    if (!Number.isFinite(mins)) continue;
    const month = formatInZone(row.start_ms, reportingZone).date.slice(0, 7);
    const list = byMonth.get(month) ?? [];
    list.push(mins);
    byMonth.set(month, list);
  }
  return buckets.map((empty) => {
    const list = byMonth.get(empty.month);
    if (!list || list.length === 0) return empty;
    const total = list.reduce((acc, v) => acc + v, 0);
    return {
      month: empty.month,
      count: list.length,
      valueCount: list.length,
      value2Count: 0,
      sum: total,
      mean: total / list.length,
      mean2: null,
      min: Math.min(...list),
      max: Math.max(...list),
    };
  });
}

export async function deviceDetail(
  store: Store,
  personId: string,
  key: string,
  query: Record<string, string>,
  now: Date,
): Promise<DeviceDetail | undefined> {
  const spec = DEVICE_TYPES.find((s) => s.key === key);
  if (!spec) return undefined;
  const ctx = await deviceContext(store, personId);
  const { reportingZone } = ctx;
  const series = spec.storage === "summary" || key === "sleep";
  const { producer, after } = query;
  if (
    query.sourceId !== undefined &&
    query.source !== undefined &&
    query.sourceId !== query.source
  ) {
    throw new InvalidDeviceQuery();
  }
  const sourceId = query.sourceId ?? query.source;
  const grain = query.grain ?? "day";
  let parsedYear: number | undefined;
  if (query.year !== undefined) {
    if (
      query.from !== undefined ||
      query.to !== undefined ||
      query.days !== undefined
    ) {
      throw new InvalidDeviceQuery();
    }
    parsedYear = parseCalendarYear(query.year);
    if (parsedYear === undefined) throw new InvalidDeviceQuery();
  }
  const to =
    parsedYear !== undefined
      ? `${String(parsedYear)}-12-31`
      : (query.to ??
        (series ? formatInZone(now.getTime(), reportingZone).date : null));
  if (to !== null && parseDayUtcMs(to) === undefined)
    throw new InvalidDeviceQuery();
  const from =
    parsedYear !== undefined
      ? `${String(parsedYear)}-01-01`
      : (query.from ?? (series && to ? addDays(to, -6) : null));
  if (
    (from !== null && parseDayUtcMs(from) === undefined) ||
    (from && to && from > to) ||
    (series &&
      from &&
      to &&
      Date.parse(to) - Date.parse(from) >= 400 * DAY_MS) ||
    (series && after !== undefined) ||
    (!series && query.grain !== undefined) ||
    (spec.storage === "summary" && producer !== undefined) ||
    (grain !== "day" &&
      !(
        grain === "15m" &&
        spec.storage === "summary" &&
        spec.grains.includes("15m") &&
        from === to
      ))
  )
    throw new InvalidDeviceQuery();
  const coverage = await coverageFor(store, ctx, key, sourceId, producer);
  const base = {
    from,
    to,
    reportingZone,
    coverage,
    unit: spec.unit,
    next: null,
  };
  const filters = {
    ...(sourceId !== undefined && { sourceId }),
    ...(producer !== undefined && { producer }),
    ...(from && { fromMs: localToUtcMs(from, reportingZone) }),
    ...(to && { toMs: localToUtcMs(addDays(to, 1), reportingZone) }),
  };
  if (spec.storage === "summary" || spec.key === "sleep") {
    const { fromMs, toMs } = filters;
    if (!from || !to || fromMs === undefined || toMs === undefined)
      throw new InvalidDeviceQuery();
    if (spec.storage === "summary") {
      const metric = spec.key;
      const values =
        grain === "day"
          ? (
              await dailySummaries(store, ctx, [metric], from, to, sourceId)
            ).get(metric)
          : preferredBuckets(
              await store.query
                .selectFrom("device_summaries")
                .selectAll()
                .where("person_id", "=", personId)
                .where("metric", "=", metric)
                .where("grain", "=", "15m")
                .where("start_ms", ">=", fromMs)
                .where("start_ms", "<", toMs)
                .$if(sourceId !== undefined, (q) =>
                  q.where("source_id", "=", sourceId ?? ""),
                )
                .orderBy("start_ms")
                .execute(),
              ctx.ranks,
              (r) => r.start_ms,
            ).get(metric);
      const items: DeviceBucket[] = Array.from(values?.values() ?? [], (r) => {
        const start = formatInZone(r.start_ms, reportingZone);
        return {
          date: r.local_date ?? start.date,
          sourceId: r.source_id,
          startedAt: start.local,
          endedAt: formatInZone(r.end_ms, reportingZone).local,
          tzOffsetMin: start.utcOffset,
          sum: r.sum,
          mean: r.avg,
          min: r.min,
          max: r.max,
          sampleCount: r.sample_count,
        };
      });
      return {
        ...base,
        kind: "summary",
        metric,
        grain,
        items,
        ...(parsedYear !== undefined && {
          monthly: summarizeSummaryYear(parsedYear, items),
        }),
      };
    }
    const rows = await sleepRows(store, personId, filters);
    const episodes = sleepHypnogram(rows, {
      reportingZone,
      fromMs: fromMs - DAY_MS,
      toMs: toMs + DAY_MS,
    }).filter((e) => e.wake_date >= from && e.wake_date <= to);
    const items: DeviceNight[] = Array.from(
      groupNights(episodes),
      ([date, { main, naps, napMin }]) => ({
        date,
        mainMin: main.asleep_min,
        napMin,
        totalMin: Math.round((main.asleep_min + napMin) * 10) / 10,
        episodes: [main, ...naps].map((e) => ({
          kind: e.kind,
          startedAt: e.sleep_start,
          endedAt: e.sleep_end,
          producer: e.producer_name,
          producerId: e.producer_id,
          sourceId: e.source_id ?? null,
          asleepMin: e.asleep_min,
          deepMin: e.deep_min,
          coreMin: e.core_min,
          remMin: e.rem_min,
          awakeMin: e.awake_min,
          unspecifiedMin: e.unspecified_min,
          stages: e.stages.map((s) => ({
            stage: s.stage,
            startMs: s.start_ms,
            endMs: s.end_ms,
          })),
        })),
      }),
    );
    const rawIntervals = rows.filter(
      (r) => r.end_ms >= fromMs && r.start_ms < toMs,
    ).length;
    return {
      ...base,
      metric: "sleep",
      unit: "min",
      kind: "sleep",
      items,
      rawIntervals,
      ...(parsedYear !== undefined && {
        monthly: summarizeSleepYear(parsedYear, items),
      }),
    };
  }
  const scope = JSON.stringify([
    personId,
    key,
    reportingZone,
    from,
    to,
    sourceId,
    producer,
  ]);
  const page = {
    ...filters,
    limit: EVENT_PAGE_SIZE + 1,
    ...(after !== undefined && { after: eventCursor(after, scope) }),
  };
  function next(rows: (Reading | Workout)[]) {
    const last = rows[EVENT_PAGE_SIZE - 1];
    return last && rows.length > EVENT_PAGE_SIZE
      ? signHmac({
          scope,
          s: last.start_ms,
          y: last.system,
          e: last.external_id,
        })
      : null;
  }
  if (spec.storage === "workout") {
    const rows = await workoutPage(store, personId, page);
    const monthly =
      parsedYear !== undefined &&
      filters.fromMs !== undefined &&
      filters.toMs !== undefined &&
      after === undefined
        ? await summarizeWorkoutYear(
            store,
            personId,
            parsedYear,
            reportingZone,
            {
              ...(sourceId !== undefined && { sourceId }),
              ...(producer !== undefined && { producer }),
              fromMs: filters.fromMs,
              toMs: filters.toMs,
            },
          )
        : undefined;
    return {
      ...base,
      metric: "workout",
      kind: "workout",
      next: next(rows),
      items: rows
        .slice(0, EVENT_PAGE_SIZE)
        .map((r) => workout(r, reportingZone)),
      ...(monthly !== undefined && { monthly }),
    };
  }
  const rows = await readingPage(store, personId, page, spec.key);
  const monthly =
    parsedYear !== undefined &&
    filters.fromMs !== undefined &&
    filters.toMs !== undefined &&
    after === undefined
      ? await summarizeReadingYear(
          store,
          personId,
          spec.key,
          parsedYear,
          reportingZone,
          {
            ...(sourceId !== undefined && { sourceId }),
            ...(producer !== undefined && { producer }),
            fromMs: filters.fromMs,
            toMs: filters.toMs,
          },
        )
      : undefined;
  return {
    ...base,
    metric: spec.key,
    kind: "reading",
    next: next(rows),
    items: rows.slice(0, EVENT_PAGE_SIZE).map((r) => reading(r, reportingZone)),
    ...(monthly !== undefined && { monthly }),
  };
}
