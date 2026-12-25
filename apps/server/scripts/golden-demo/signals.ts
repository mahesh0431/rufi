// Asha’s Apple Health history. Keep the daily totals and the detailed
// intervals in sync, including the days her phone alone counted steps.
import assert from "node:assert/strict";
import { devices, MAX_SYNC_ENTRIES } from "../../src/core/devices/devices.ts";
import type {
  WorkoutRow,
  ReadingRow,
  SummaryRow,
  SummarySlice,
  ReadingSlice,
} from "@rufi/contracts/devices";
import type { Store } from "../../src/core/store/database.ts";
import { hillWalk, local } from "./dates.ts";
import { addDays, DAY_MS } from "../../src/core/devices/selectors.ts";

const minute = 60_000;

// Allocate whole units by cumulative share, carrying rounding across intervals.
function divide(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  let running = 0,
    prior = 0;
  return weights.map((w) => {
    running += w;
    const n = Math.round((total * running) / sum),
      delta = n - prior;
    prior = n;
    return delta;
  });
}

// September 2026, by day: steps, resting heart rate, HRV and sleep minutes.
const illness = [
  [4180, 74, 32, 369],
  [2040, 80, 25, 324],
  [1260, 85, 19, 288],
  [1680, 82, 21, 307],
  [2410, 78, 26, 345],
  [3310, 74, 32, 383],
  [4650, 71, 35, 404],
] as const;
const watch = { producerId: "demo.watch", producerName: "Apple Watch" };
const cuff: Record<string, [number, number]> = {
  "2025-01-15": [136, 85],
  "2025-09-17": [133, 82],
  "2026-04-08": [129, 80],
  "2026-07-08": [126, 79],
  "2026-12-09": [124, 78],
};

export async function signals(store: Store, now: Date) {
  const api = devices(store, () => now.toISOString());
  const added = await api.addSource({
    personId: "asha",
    system: "apple_health",
    name: "Asha’s Apple Health",
  });
  if (!("source" in added)) throw Error("Missing Asha");
  const { source } = added;
  const reportingZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const twoYearsAgo = local(now, -729);
  const first = twoYearsAgo < "2025-01-01" ? twoYearsAgo : "2025-01-01";
  const slices = new Map<
    string,
    Pick<SummarySlice, "metric" | "grain"> & { rows: SummaryRow[] }
  >();
  const readings = new Map<ReadingSlice["metric"], ReadingRow[]>();
  const { sunday } = hillWalk(now);
  const todayDate = local(now);
  const recentFrom = local(now, -14);
  const shortNights = new Map([
    [local(now, -3), 305],
    [local(now, -2), 289],
    [local(now, -1), 316],
  ]);
  let walks: WorkoutRow[] = [],
    count = 0,
    batch = 0;
  async function flush() {
    if (!count) return;
    const meta = { historyFrom: first, backfillDone: true };
    const result = await api.syncSource(source.id, {
      syncId: "history-" + String(++batch),
      reportingZone,
      policyVersion: 1,
      summaries: [...slices.values()].map(({ metric, grain, rows }) => {
        const last = rows.at(-1);
        assert(rows[0] && last);
        return {
          metric,
          grain,
          rows,
          rangeStartMs: rows[0].startMs,
          rangeEndMs: last.endMs,
          ...meta,
        };
      }),
      readings: [...readings].map(([metric, upsert]) => ({
        metric,
        upsert,
        delete: [],
        ...meta,
      })),
      ...(walks.length && { workouts: { upsert: walks, delete: [], ...meta } }),
    });
    if (result.status !== "ok") throw Error(JSON.stringify(result));
    count = 0;
    slices.clear();
    readings.clear();
    walks = [];
  }
  function summary(
    metric: SummarySlice["metric"],
    grain: SummarySlice["grain"],
    row: SummaryRow,
  ) {
    const k = metric + grain;
    const slice = slices.get(k);
    if (slice) slice.rows.push(row);
    else slices.set(k, { metric, grain, rows: [row] });
    count++;
  }
  for (let date = first; date <= todayDate; date = addDays(date, 1)) {
    // Leave room for a whole day (96 intervals for three metrics, plus
    // sleep stages, daily summaries, measurements and a walk).
    if (count > MAX_SYNC_ENTRIES - 350) await flush();
    const start = new Date(date + "T00:00"),
      ms = +start,
      offset = -start.getTimezoneOffset();
    const end = Math.min(+new Date(local(start, 1) + "T00:00"), +now);
    const idx = (Date.parse(date) - Date.parse("2025-01-01")) / DAY_MS,
      progress = Math.min(1, Math.max(0, idx / 723));
    // Restart per day so extending the demo leaves the older history stable.
    let seed = (idx + 80) * 7919;
    function random() {
      seed = (1664525 * seed + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    const jitter = (n: number) => Math.round((random() * 2 - 1) * n);
    const viral =
      illness[(Date.parse(date) - Date.parse("2026-09-07")) / DAY_MS];
    const gap = date === "2026-11-04" || date === "2026-11-05";
    const recent = date >= recentFrom,
      today = date === todayDate,
      detail = recent || !!viral;
    const rainy = [5, 6].includes(start.getMonth()),
      fatigue = date >= "2026-03-15" && date <= "2026-05-18";
    const recovery =
      date >= "2026-09-14" && date <= "2026-09-20"
        ? (21 - start.getDate()) / 7
        : 0;
    const rhr =
      viral?.[1] ?? Math.round(74 - progress * 8 + jitter(3) + 4 * recovery);
    const hrv =
      viral?.[2] ?? Math.round(31 + progress * 12 + jitter(7) - 6 * recovery);
    const sleep =
      viral?.[3] ??
      shortNights.get(date) ??
      (today
        ? 428
        : Math.round(385 + progress * 50 + jitter(35) - 25 * recovery));
    function read(
      metric: ReadingSlice["metric"],
      from: number,
      to: number,
      data: Omit<ReadingRow, "externalId" | "startMs" | "endMs">,
    ) {
      if (to > end) return;
      const items = readings.get(metric) ?? [];
      readings.set(metric, items);
      items.push({
        externalId:
          metric + "-" + date + "-" + String(from) + "-" + (data.label || ""),
        startMs: from,
        endMs: to,
        utcOffset: offset,
        timeZone: reportingZone,
        ...data,
      });
      count++;
    }
    if (!gap) {
      const wake = Math.min(end, ms + (today ? 352 : 350 + jitter(9)) * minute);
      const periods = divide(
        sleep,
        Array.from({ length: 4 }, (_, i) => [
          57 + jitter(6),
          31 - i * 7 + jitter(3),
          12 + i * 7 + jitter(3),
        ]).flat(),
      );
      const awake = Array.from({ length: 4 }, () => 4 + jitter(2));
      let at = wake - (sleep + awake.reduce((a, b) => a + b, 0)) * minute;
      read("sleep", at, wake, { ...watch, label: "in_bed" });
      for (let cycle = 0; cycle < 4; cycle++)
        for (const i of [0, 1, 3, 2]) {
          const label = ["core", "deep", "rem", "awake"][i];
          const until =
            at +
            ((i === 3 ? awake[cycle] : periods[cycle * 3 + i]) ?? 0) * minute;
          read("sleep", at, until, { ...watch, label });
          at = until;
        }
      if (date === "2026-09-08" || date === "2026-09-10")
        read(
          "sleep",
          ms + 840 * minute,
          ms + (date.endsWith("08") ? 875 : 885) * minute,
          { ...watch, label: "core" },
        );
    }
    if (start.getDay() === 3) {
      const time = ms + 375 * minute;
      const [value, value2] = cuff[date] ?? [
        Math.round(136 - 12 * progress + jitter(4)),
        Math.round(85 - 7 * progress + jitter(3)),
      ];
      read("blood_pressure", time, time, {
        value,
        value2,
        producerId: "demo.cuff",
        producerName: "Home cuff",
      });
      read("weight", time + minute, time + minute, {
        value: Math.round(760 - 45 * progress + jitter(7)) / 10,
        producerId: "demo.scale",
        producerName: "Bathroom scale",
      });
    }
    const hill = date === sunday;
    const duration =
      start.getDay() === 0 && !viral && date !== "2025-03-16"
        ? hill
          ? 83
          : Math.round(23 + progress * 20 + jitter(4) - recovery * 10)
        : 0;
    const walkStart = ms + 405 * minute,
      walkEnd = walkStart + duration * minute;
    if (duration && walkEnd <= end) {
      walks.push({
        externalId: "walk-" + date,
        activity: "walking",
        startMs: walkStart,
        endMs: walkEnd,
        durationS: duration * 60,
        distanceM: duration * (hill ? 76 : 72 + jitter(5)),
        activeEnergyKcal: duration * (hill ? 6 : 4),
        avgHr: hill ? 128 : 108 + jitter(6),
        maxHr: hill ? 152 : 130 + jitter(6),
        indoor: false,
        ...watch,
        utcOffset: offset,
        timeZone: reportingZone,
      });
      count++;
    }
    const base = Math.round(
      4300 +
        3500 * progress +
        jitter(1400) -
        (rainy ? 1450 : 0) -
        (fatigue ? 1200 : 0) -
        2300 * recovery +
        (duration ? duration * 58 : 0) -
        (random() < 0.05 ? 900 : 0),
    );
    const target = viral?.[0] ?? Math.max(base, duration * 105 + 1400, 900);
    const full = Array.from({ length: 96 }, (_, i) => i);
    const weights = full.map((i) =>
      i < 24 || i >= 88
        ? 0
        : 0.2 + random() ** 2 * 1.6 + (i >= 68 && i < 73 ? 2 : 0),
    );
    const steps = divide(target - duration * 100, weights);
    if (duration) {
      const during = divide(
        duration * 100,
        full.map(
          (i) =>
            Math.min(15, Math.max(0, duration - (i - 27) * 15)) *
            (i >= 27 ? 1 : 0),
        ),
      );
      steps.forEach((n, i) => (steps[i] = n + (during[i] ?? 0)));
    }
    if (today && !duration) {
      steps.splice(24, 24, ...divide(3160, weights.slice(24, 48)));
      steps.splice(
        48,
        40,
        ...divide(Math.max(3000, target - 3160), weights.slice(48, 88)),
      );
    }
    const span = {
      startMs: ms,
      endMs: end,
      utcOffset: offset,
      localDate: date,
    };
    const slots = Math.min(96, Math.floor((end - ms) / (15 * minute)));
    const pulse = [],
      energy = [];
    for (let i = 0; i < slots; i++) {
      const startMs = ms + i * 15 * minute,
        slot = { startMs, endMs: startMs + 15 * minute, utcOffset: offset };
      const stepCount = steps[i] ?? 0;
      const walking = startMs >= walkStart && startMs < walkEnd;
      const avg = walking
        ? (hill ? 128 : 108) + jitter(5)
        : rhr +
          (i < 24 || i >= 88 ? -5 : 8) +
          Math.round(stepCount * 0.029) +
          jitter(4);
      const hr = {
        avg,
        min: avg - 5,
        max: avg + (walking ? 24 : 8),
        sampleCount: walking ? 30 : 4,
      };
      pulse.push(hr);
      const kcal = Math.round(
        stepCount * (hill && walking ? 0.059 : 0.04) +
          (stepCount ? 1 + random() * 1.5 : 0),
      );
      energy.push(kcal);
      if (detail && !gap) {
        summary("heart_rate", "15m", { ...slot, ...hr });
        if (stepCount) {
          summary("steps", "15m", { ...slot, sum: stepCount });
          summary("active_energy", "15m", { ...slot, sum: kcal });
        }
      }
    }
    if (end === ms) span.endMs = ms + 1;
    // Before the first complete slot the daily cards can still hold a live reading.
    if (!pulse.length)
      pulse.push({ avg: rhr, min: rhr, max: rhr, sampleCount: 1 });
    summary("steps", "day", {
      ...span,
      sum: steps.slice(0, slots).reduce((a, b) => a + b, 0),
    });
    if (gap) continue;
    summary("active_energy", "day", {
      ...span,
      sum: energy.reduce((a, b) => a + b, 0),
    });
    const sampleCount = pulse.reduce((n, p) => n + p.sampleCount, 0);
    summary("heart_rate", "day", {
      ...span,
      avg: pulse.reduce((n, p) => n + p.avg * p.sampleCount, 0) / sampleCount,
      min: Math.min(...pulse.map((p) => p.min)),
      max: Math.max(...pulse.map((p) => p.max)),
      sampleCount,
    });
    for (const [metric, avg] of [
      ["resting_heart_rate", rhr],
      ["hrv_sdnn", hrv],
    ] as const)
      summary(metric, "day", {
        ...span,
        avg,
        min: avg - 3,
        max: avg + 3,
        sampleCount: 6,
      });
  }
  await flush();
}
