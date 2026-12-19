// Shared Sleep module (docs/adr/0039): computes nightly summaries and
// single-night hypnograms on read from `device_readings` (`metric = 'sleep'`).
// Rules:
// 1. Cluster asleep intervals across all producers using a 90-minute gap.
// 2. Pick one winning producer per episode (no Watch + third-party double
//    counting): a staged producer wins if its asleep time is at least 50% of
//    the max producer's asleep time; else largest asleep time; deterministic
//    producer_id tie-break.
// 3. Sweep-line merge within the winning producer: specific stages override
//    asleep_unspecified; conflicting specific stages become 'unknown' while
//    remaining counted in asleep_min; raw input 'unknown' stays outside
//    asleep_min; awake intervals inside [firstAsleep, lastAsleep] give
//    awake_min and awakenings.
// 4. Unstaged nights (no core/deep/rem evidence) emit null for core/deep/rem
//    instead of 0 so weekly/monthly stage averages aren't diluted.
// 5. Match in_bed separately within ±90 minutes (prefer winning producer, fall
//    back to another producer such as iPhone Sleep Schedule).
// 6. Group episodes by wake-date (last asleep end in reporting_zone): longest
//    episode per wake-date is 'main', the rest are 'nap'.
// 7. Average bedtimes and wake times circularly from 18:00 local time.

type SleepStage =
  | "in_bed"
  | "awake"
  | "asleep_unspecified"
  | "core"
  | "deep"
  | "rem"
  | "unknown";

export interface SleepReadingRow {
  start_ms: number;
  end_ms: number;
  label: string;
  source_id?: string;
  producer_id: string;
  producer_name: string;
}

interface SleepStageSegment {
  start: string;
  end: string;
  start_ms: number;
  end_ms: number;
  utc_offset: number;
  stage: Exclude<SleepStage, "in_bed">;
  duration_min: number;
}

export interface SleepEpisodeSummary {
  wake_date: string;
  kind: "main" | "nap";
  sleep_start: string;
  sleep_end: string;
  sleep_start_ms: number;
  sleep_end_ms: number;
  utc_offset: number;
  in_bed_start?: string;
  in_bed_end?: string;
  in_bed_min?: number;
  asleep_min: number;
  core_min: number | null;
  deep_min: number | null;
  rem_min: number | null;
  unspecified_min: number;
  awake_min: number;
  awakenings: number;
  unknown_min?: number;
  producer_name: string;
  producer_id: string;
  source_id?: string;
}

export interface SleepHypnogramEpisode extends SleepEpisodeSummary {
  stages: SleepStageSegment[];
}

/** Query padding on both sides so midnight-crossing episodes stay whole. */
export const SLEEP_QUERY_PAD_MS = 24 * 60 * 60 * 1000;

const EPISODE_GAP_MS = 90 * 60 * 1000;
const IN_BED_PAD_MS = 90 * 60 * 1000;
const ASLEEP_STAGES = new Set<string>([
  "asleep_unspecified",
  "core",
  "deep",
  "rem",
]);
const SPECIFIC_STAGES = new Set<string>(["core", "deep", "rem"]);

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(zone);
  if (fmt === undefined) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(zone, fmt);
  }
  return fmt;
}

const two = (n: number) => String(n).padStart(2, "0");

/** Formats a UTC offset in minutes as '±HH:MM' (e.g. +05:30, -04:00, +00:00). */
function formatUtcOffset(minutes: number): string {
  const sign = minutes >= 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  return `${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

export interface LocalParts {
  date: string;
  time: string;
  /** Offset-bearing ISO 8601 local timestamp, e.g. '2026-10-08T14:15:00+05:30'. */
  local: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  utcOffset: number;
}

/** Formats a UTC epoch ms timestamp in an IANA time zone with its actual offset. */
export function formatInZone(ms: number, zone: string): LocalParts {
  const parts = formatterFor(zone).formatToParts(new Date(ms));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  const date = `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;
  const time = `${two(hour)}:${two(minute)}`;
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const utcSecondsMs = Math.floor(ms / 1000) * 1000;
  const utcOffset = Math.round((localAsUtc - utcSecondsMs) / 60_000);
  return {
    date,
    time,
    local: `${date}T${time}:${two(second)}${formatUtcOffset(utcOffset)}`,
    year,
    month,
    day,
    hour,
    minute,
    second,
    utcOffset,
  };
}

/**
 * Resolves a wall-clock local time ('YYYY-MM-DDTHH:MM' or 'YYYY-MM-DDTHH:MM:SS')
 * in `zone`, detecting nonexistent spring-forward times and repeated fall-back
 * times so callers can refuse ambiguous offset-free timestamps cleanly.
 */
export function resolveStrictLocalToUtcMs(
  local: string,
  zone: string,
): { ok: true; ms: number } | { ok: false; kind: "nonexistent" | "ambiguous" } {
  const [datePart = "", timePart = "00:00:00"] = local.split("T");
  const [y = 0, m = 1, d = 1] = datePart.split("-").map(Number);
  const [h = 0, min = 0, sec = 0] = timePart.split(":").map(Number);
  const wallUtc = Date.UTC(y, m - 1, d, h, min, sec, 0);

  // Probe offsets around the approximate UTC instant (±3 hours covers all DST jumps).
  const approxOff = formatInZone(wallUtc, zone).utcOffset;
  const approxMs = wallUtc - approxOff * 60_000;
  const offsets = new Set<number>([
    approxOff,
    formatInZone(approxMs - 3 * 3_600_000, zone).utcOffset,
    formatInZone(approxMs, zone).utcOffset,
    formatInZone(approxMs + 3 * 3_600_000, zone).utcOffset,
  ]);

  const valid: number[] = [];
  for (const off of offsets) {
    const candMs = wallUtc - off * 60_000;
    const round = formatInZone(candMs, zone);
    if (
      round.year === y &&
      round.month === m &&
      round.day === d &&
      round.hour === h &&
      round.minute === min &&
      round.second === sec
    ) {
      valid.push(candMs);
    }
  }
  valid.sort((a, b) => a - b);
  if (valid.length === 0) return { ok: false, kind: "nonexistent" };
  if (valid.length > 1) return { ok: false, kind: "ambiguous" };
  return { ok: true, ms: valid[0] ?? approxMs };
}

/** Converts a local 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' in `zone` to UTC epoch ms. */
export function localToUtcMs(local: string, zone: string): number {
  const [datePart = "", timePart = "00:00"] = local.split("T");
  const [y = 0, m = 1, d = 1] = datePart.split("-").map(Number);
  const [h = 0, min = 0] = timePart.split(":").map(Number);
  const wallUtc = Date.UTC(y, m - 1, d, h, min, 0, 0);
  const off1 = formatInZone(wallUtc, zone).utcOffset;
  const t1 = wallUtc - off1 * 60_000;
  const off2 = formatInZone(t1, zone).utcOffset;
  const candidate = wallUtc - off2 * 60_000;
  if (local.includes("T")) return candidate;
  // Some zones skip or repeat midnight. A day starts at its first instant,
  // including when the first clock reading is 01:00.
  if (
    formatInZone(candidate, zone).date === datePart &&
    formatInZone(candidate - 1, zone).date < datePart
  )
    return candidate;
  let lo = candidate - 86_400_000;
  let hi = candidate + 86_400_000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (formatInZone(mid, zone).date < datePart) lo = mid;
    else hi = mid;
  }
  return hi;
}

const roundMin = (ms: number) => Math.round((ms / 60_000) * 10) / 10;

interface Span {
  start: number;
  end: number;
}

function unionMs(spans: readonly Span[]): {
  totalMs: number;
  minStart: number;
  maxEnd: number;
} {
  if (spans.length === 0) return { totalMs: 0, minStart: 0, maxEnd: 0 };
  const sorted = spans
    .map((s) => ({ start: s.start, end: s.end }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const first = sorted[0];
  if (first === undefined) return { totalMs: 0, minStart: 0, maxEnd: 0 };
  let totalMs = 0;
  let curStart = first.start;
  let curEnd = first.end;
  const minStart = curStart;
  for (const next of sorted.slice(1)) {
    if (next.start <= curEnd) {
      if (next.end > curEnd) curEnd = next.end;
    } else {
      totalMs += curEnd - curStart;
      curStart = next.start;
      curEnd = next.end;
    }
  }
  totalMs += curEnd - curStart;
  return { totalMs, minStart, maxEnd: curEnd };
}

interface RawSegment {
  startMs: number;
  endMs: number;
  stage: Exclude<SleepStage, "in_bed">;
  /** True when two specific asleep stages overlapped: counts in asleep_min. */
  asleepConflict: boolean;
}

function resolveStageAt(
  active: ReadonlySet<string>,
): { stage: RawSegment["stage"]; asleepConflict: boolean } | null {
  const specific: ("core" | "deep" | "rem")[] = [];
  if (active.has("core")) specific.push("core");
  if (active.has("deep")) specific.push("deep");
  if (active.has("rem")) specific.push("rem");
  if (specific.length > 1) return { stage: "unknown", asleepConflict: true };
  if (specific[0] !== undefined) {
    return { stage: specific[0], asleepConflict: false };
  }
  if (active.has("asleep_unspecified")) {
    return { stage: "asleep_unspecified", asleepConflict: false };
  }
  if (active.has("awake")) return { stage: "awake", asleepConflict: false };
  if (active.has("unknown")) return { stage: "unknown", asleepConflict: false };
  return null;
}

/** Sweep-line merges intervals of one producer into disjoint ordered segments. */
function mergeProducerStages(
  intervals: readonly { start: number; end: number; label: string }[],
): RawSegment[] {
  const pointsSet = new Set<number>();
  for (const iv of intervals) {
    if (iv.end > iv.start) {
      pointsSet.add(iv.start);
      pointsSet.add(iv.end);
    }
  }
  const points = [...pointsSet].sort((a, b) => a - b);
  const out: RawSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const t0 = points[i];
    const t1 = points[i + 1];
    if (t0 === undefined || t1 === undefined) continue;
    const active = new Set<string>();
    for (const iv of intervals) {
      if (iv.start <= t0 && iv.end >= t1) active.add(iv.label);
    }
    const resolved = resolveStageAt(active);
    if (resolved === null) continue;
    const prev = out.at(-1);
    if (
      prev &&
      prev.stage === resolved.stage &&
      prev.asleepConflict === resolved.asleepConflict &&
      prev.endMs === t0
    ) {
      prev.endMs = t1;
    } else {
      out.push({
        startMs: t0,
        endMs: t1,
        stage: resolved.stage,
        asleepConflict: resolved.asleepConflict,
      });
    }
  }
  return out;
}

interface ComputedEpisode {
  summary: SleepEpisodeSummary;
  asleepMs: number;
  segments: RawSegment[];
}

function computeEpisodes(
  rows: readonly SleepReadingRow[],
  reportingZone: string,
): ComputedEpisode[] {
  const asleepRows: SleepReadingRow[] = [];
  const awakeRows: SleepReadingRow[] = [];
  const inBedRows: SleepReadingRow[] = [];
  const unknownRows: SleepReadingRow[] = [];

  for (const row of rows) {
    if (row.end_ms <= row.start_ms) continue;
    if (ASLEEP_STAGES.has(row.label)) asleepRows.push(row);
    else if (row.label === "awake") awakeRows.push(row);
    else if (row.label === "in_bed") inBedRows.push(row);
    else if (row.label === "unknown") unknownRows.push(row);
  }
  if (asleepRows.length === 0) return [];

  // 1. Cluster asleep intervals across all producers with a 90-minute gap.
  asleepRows.sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
  const clusters: { maxEndMs: number; rows: SleepReadingRow[] }[] = [];
  for (const row of asleepRows) {
    const last = clusters.at(-1);
    if (last === undefined || row.start_ms - last.maxEndMs > EPISODE_GAP_MS) {
      clusters.push({ maxEndMs: row.end_ms, rows: [row] });
    } else {
      last.rows.push(row);
      if (row.end_ms > last.maxEndMs) last.maxEndMs = row.end_ms;
    }
  }

  // 2–4. Resolve each cluster to a single winning producer + stage timeline.
  const episodes: ComputedEpisode[] = [];
  for (const cluster of clusters) {
    const byProducer = new Map<
      string,
      { producerId: string; producerName: string; rows: SleepReadingRow[] }
    >();
    for (const row of cluster.rows) {
      const entry = byProducer.get(row.producer_id);
      if (entry === undefined) {
        byProducer.set(row.producer_id, {
          producerId: row.producer_id,
          producerName: row.producer_name,
          rows: [row],
        });
      } else {
        entry.rows.push(row);
      }
    }

    const candidates = [...byProducer.values()].map((group) => {
      const union = unionMs(
        group.rows.map((r) => ({ start: r.start_ms, end: r.end_ms })),
      );
      const hasStages = group.rows.some((r) => SPECIFIC_STAGES.has(r.label));
      return {
        ...group,
        asleepMs: union.totalMs,
        startMs: union.minStart,
        endMs: union.maxEnd,
        hasStages,
      };
    });

    const maxAsleepMs = Math.max(...candidates.map((c) => c.asleepMs));
    candidates.sort((a, b) => {
      const aQualified = a.hasStages && a.asleepMs >= 0.5 * maxAsleepMs ? 1 : 0;
      const bQualified = b.hasStages && b.asleepMs >= 0.5 * maxAsleepMs ? 1 : 0;
      if (aQualified !== bQualified) return bQualified - aQualified;
      if (a.asleepMs !== b.asleepMs) return b.asleepMs - a.asleepMs;
      return a.producerId < b.producerId
        ? -1
        : a.producerId > b.producerId
          ? 1
          : 0;
    });
    const winner = candidates[0];
    if (winner === undefined) continue;
    const epStart = winner.startMs;
    const epEnd = winner.endMs;

    // Collect winner's asleep + inside-episode awake/unknown intervals.
    const intervals: { start: number; end: number; label: string }[] =
      winner.rows.map((r) => ({
        start: r.start_ms,
        end: r.end_ms,
        label: r.label,
      }));
    for (const row of awakeRows) {
      if (row.producer_id !== winner.producerId) continue;
      const start = Math.max(row.start_ms, epStart);
      const end = Math.min(row.end_ms, epEnd);
      if (end > start) intervals.push({ start, end, label: "awake" });
    }
    for (const row of unknownRows) {
      if (row.producer_id !== winner.producerId) continue;
      const start = Math.max(row.start_ms, epStart);
      const end = Math.min(row.end_ms, epEnd);
      if (end > start) intervals.push({ start, end, label: "unknown" });
    }

    const segments = mergeProducerStages(intervals);
    let coreMs = 0;
    let deepMs = 0;
    let remMs = 0;
    let unspecMs = 0;
    let conflictAsleepMs = 0;
    let awakeMs = 0;
    let awakenings = 0;
    let unknownMs = 0;
    for (const seg of segments) {
      const dur = seg.endMs - seg.startMs;
      switch (seg.stage) {
        case "core":
          coreMs += dur;
          break;
        case "deep":
          deepMs += dur;
          break;
        case "rem":
          remMs += dur;
          break;
        case "asleep_unspecified":
          unspecMs += dur;
          break;
        case "awake":
          awakeMs += dur;
          awakenings++;
          break;
        case "unknown":
          unknownMs += dur;
          if (seg.asleepConflict) conflictAsleepMs += dur;
          break;
      }
    }
    // Overlapping specific asleep stages still represent observed sleep time;
    // raw input 'unknown' intervals without asleep evidence do not.
    const asleepMs = coreMs + deepMs + remMs + unspecMs + conflictAsleepMs;

    // Separate in_bed layer: prefer winning producer, else fallback producer.
    const overlappingInBed = inBedRows.filter(
      (r) =>
        r.start_ms < epEnd + IN_BED_PAD_MS &&
        r.end_ms > epStart - IN_BED_PAD_MS,
    );
    let chosenInBed = overlappingInBed.filter(
      (r) => r.producer_id === winner.producerId,
    );
    if (chosenInBed.length === 0 && overlappingInBed.length > 0) {
      const byInBedProd = new Map<string, SleepReadingRow[]>();
      for (const r of overlappingInBed) {
        const list = byInBedProd.get(r.producer_id) ?? [];
        list.push(r);
        byInBedProd.set(r.producer_id, list);
      }
      const best = [...byInBedProd.entries()]
        .map(([pid, list]) => ({
          pid,
          list,
          total: unionMs(
            list.map((r) => ({ start: r.start_ms, end: r.end_ms })),
          ).totalMs,
        }))
        .sort((a, b) =>
          a.total !== b.total
            ? b.total - a.total
            : a.pid < b.pid
              ? -1
              : a.pid > b.pid
                ? 1
                : 0,
        )[0];
      if (best !== undefined) chosenInBed = best.list;
    }

    const startLocal = formatInZone(epStart, reportingZone);
    const endLocal = formatInZone(epEnd, reportingZone);
    const inBedUnion =
      chosenInBed.length > 0
        ? unionMs(
            chosenInBed.map((r) => ({ start: r.start_ms, end: r.end_ms })),
          )
        : undefined;

    episodes.push({
      asleepMs,
      segments,
      summary: {
        wake_date: endLocal.date,
        kind: "nap", // assigned in step 5 below
        sleep_start: startLocal.local,
        sleep_end: endLocal.local,
        sleep_start_ms: epStart,
        sleep_end_ms: epEnd,
        utc_offset: endLocal.utcOffset,
        ...(inBedUnion !== undefined && {
          in_bed_start: formatInZone(inBedUnion.minStart, reportingZone).local,
          in_bed_end: formatInZone(inBedUnion.maxEnd, reportingZone).local,
          in_bed_min: roundMin(inBedUnion.totalMs),
        }),
        asleep_min: roundMin(asleepMs),
        core_min: winner.hasStages ? roundMin(coreMs) : null,
        deep_min: winner.hasStages ? roundMin(deepMs) : null,
        rem_min: winner.hasStages ? roundMin(remMs) : null,
        unspecified_min: roundMin(unspecMs),
        awake_min: roundMin(awakeMs),
        awakenings,
        ...(unknownMs > 0 && { unknown_min: roundMin(unknownMs) }),
        producer_name: winner.producerName,
        producer_id: winner.producerId,
        ...(winner.rows[0]?.source_id !== undefined && {
          source_id: winner.rows[0].source_id,
        }),
      },
    });
  }

  // 5. Wake-day grouping: longest episode on each wake_date is 'main'.
  const byWakeDate = new Map<string, ComputedEpisode[]>();
  for (const ep of episodes) {
    const list = byWakeDate.get(ep.summary.wake_date) ?? [];
    list.push(ep);
    byWakeDate.set(ep.summary.wake_date, list);
  }
  for (const list of byWakeDate.values()) {
    let main = list[0];
    if (main === undefined) continue;
    for (const candidate of list.slice(1)) {
      if (candidate.asleepMs > main.asleepMs) main = candidate;
    }
    main.summary.kind = "main";
  }

  episodes.sort(
    (a, b) =>
      a.summary.wake_date.localeCompare(b.summary.wake_date) ||
      a.summary.sleep_start_ms - b.summary.sleep_start_ms,
  );
  return episodes;
}

/** Nightly sleep summaries (main sleep + naps), filtered by wake_date range. */
export function summarizeSleepNights(
  rows: readonly SleepReadingRow[],
  options: {
    reportingZone: string;
    fromDate?: string;
    toDate?: string;
  },
): SleepEpisodeSummary[] {
  const episodes = computeEpisodes(rows, options.reportingZone);
  return episodes
    .map((e) => e.summary)
    .filter(
      (s) =>
        (options.fromDate === undefined || s.wake_date >= options.fromDate) &&
        (options.toDate === undefined || s.wake_date <= options.toDate),
    );
}

/** Sleep episodes overlapping [fromMs, toMs), including ordered stage hypnograms. */
export function sleepHypnogram(
  rows: readonly SleepReadingRow[],
  options: {
    reportingZone: string;
    fromMs: number;
    toMs: number;
  },
): SleepHypnogramEpisode[] {
  const episodes = computeEpisodes(rows, options.reportingZone);
  return episodes
    .filter(
      (e) =>
        e.summary.sleep_start_ms < options.toMs &&
        e.summary.sleep_end_ms > options.fromMs,
    )
    .map((e) => {
      // Coalesce adjacent 'unknown' segments for cleaner hypnogram output.
      const merged: {
        startMs: number;
        endMs: number;
        stage: RawSegment["stage"];
      }[] = [];
      for (const seg of e.segments) {
        const prev = merged.at(-1);
        if (prev && prev.stage === seg.stage && prev.endMs === seg.startMs) {
          prev.endMs = seg.endMs;
        } else {
          merged.push({
            startMs: seg.startMs,
            endMs: seg.endMs,
            stage: seg.stage,
          });
        }
      }
      return {
        ...e.summary,
        stages: merged.map((seg) => {
          const startLocal = formatInZone(seg.startMs, options.reportingZone);
          const endLocal = formatInZone(seg.endMs, options.reportingZone);
          return {
            start: startLocal.local,
            end: endLocal.local,
            start_ms: seg.startMs,
            end_ms: seg.endMs,
            utc_offset: startLocal.utcOffset,
            stage: seg.stage,
            duration_min: roundMin(seg.endMs - seg.startMs),
          };
        }),
      };
    });
}

/**
 * Circular clock-time average anchored at 18:00 local time (so 23:30 and 00:30
 * average to 00:00 rather than 12:00). Returns 'HH:MM', or null when empty.
 */
export function averageClockTimeFrom1800(
  timestampsMs: readonly number[],
  reportingZone: string,
): string | null {
  if (timestampsMs.length === 0) return null;
  let sumOffset = 0;
  for (const ms of timestampsMs) {
    const { hour, minute } = formatInZone(ms, reportingZone);
    const minsOfDay = hour * 60 + minute;
    sumOffset += (minsOfDay - 1080 + 1440) % 1440;
  }
  const avgOffset = Math.round(sumOffset / timestampsMs.length);
  const clockMin = (1080 + avgOffset) % 1440;
  const h = Math.floor(clockMin / 60);
  const m = clockMin % 60;
  return `${two(h)}:${two(m)}`;
}
