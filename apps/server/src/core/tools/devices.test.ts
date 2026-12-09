// Device data AI read tools tests (ADR 0039): strict person isolation,
// 400-period and 72h refusals, missing != zero with per-metric coverage &
// empty_guarded, unstaged sleep trend averaging, measured workout zeroes &
// days_observed, DST nonexistent/ambiguous bound refusals, paired BP output,
// and true <= 32,768-byte total envelope pagination with cursor isolation.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { devices } from "../devices/devices.ts";
import { localToUtcMs } from "../devices/sleep.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../store/database.ts";
import { forAgent } from "./tools.ts";

const IST = "Asia/Kolkata";
const NY = "America/New_York";
const SYNCED_OLD = "2026-10-08T08:00:00.000Z";
const SYNCED_NEW = "2026-10-10T10:00:00.000Z";

let dbPath: string;
let reader: Store;

async function callTool(
  personId: string | undefined,
  name: "get_device_trends" | "get_device_window" | "get_device_readings",
  input: unknown,
) {
  const answer = await forAgent(
    () => ({ store: reader, personId }),
    () => undefined,
  ).call(name, input);
  return {
    ok: answer.ok,
    body: JSON.parse(answer.text) as {
      ok: boolean;
      result?: Record<string, unknown>;
      error?: string;
    },
  };
}

beforeEach(async () => {
  const home = await mkdtemp(join(tmpdir(), "rufi-device-tools-"));
  dbPath = databasePath(home);
  const writer = openWritable(dbPath);
  try {
    writer.db.exec(`
      INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional'), ('ravi', 'Ravi Fictional');
      INSERT INTO paired_apps (id, person_id, kind, name, key_sha256, paired_at) VALUES
        ('app-asha', 'asha', 'iphone', 'Asha''s iPhone', 'hash-asha', '2026-10-01T00:00:00.000Z'),
        ('app-ravi', 'ravi', 'iphone', 'Ravi''s iPhone', 'hash-ravi', '2026-10-01T00:00:00.000Z');
    `);
    let clock = SYNCED_OLD;
    const data = devices(writer, () => clock);

    // Seed Asha's sleep at SYNCED_OLD so per-metric window coverage proves
    // stale sleep doesn't look as fresh as steps synced at SYNCED_NEW.
    // Night 1: staged (23:30-06:30, 420m core). Night 2: unstaged (00:30-07:30, 420m unspecified).
    await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "asha-sleep",
        reportingZone: IST,
        policyVersion: 1,
        readings: [
          {
            metric: "sleep",
            upsert: [
              {
                externalId: "asha-slp-1",
                startMs: localToUtcMs("2026-10-07T23:30", IST),
                endMs: localToUtcMs("2026-10-08T06:30", IST),
                label: "core",
                producerId: "com.apple.watch",
                producerName: "Apple Watch",
              },
              {
                externalId: "asha-slp-2",
                startMs: localToUtcMs("2026-10-09T00:30", IST),
                endMs: localToUtcMs("2026-10-09T07:30", IST),
                label: "asleep_unspecified",
                producerId: "com.thirdparty",
                producerName: "Third Party",
              },
            ],
            delete: [],
          },
        ],
      },
    );

    clock = SYNCED_NEW;
    const d7Start = localToUtcMs("2026-10-07T00:00", IST);
    const d8Start = localToUtcMs("2026-10-08T00:00", IST);
    const d9Start = localToUtcMs("2026-10-09T00:00", IST);
    const d10Start = localToUtcMs("2026-10-10T00:00", IST);
    const slot1415 = localToUtcMs("2026-10-08T14:15", IST);
    const slot1430 = slot1415 + 900_000;

    await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "asha-1",
        reportingZone: IST,
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: d7Start,
            rangeEndMs: d10Start,
            rows: [
              {
                startMs: d7Start,
                endMs: d8Start,
                localDate: "2026-10-07",
                utcOffset: 330,
                sum: 8000,
              },
              {
                startMs: d9Start,
                endMs: d10Start,
                localDate: "2026-10-09",
                utcOffset: 330,
                sum: 10000,
              },
            ],
            historyFrom: "2026-10-01",
            backfillDone: true,
          },
          {
            metric: "heart_rate",
            grain: "15m",
            rangeStartMs: slot1415,
            rangeEndMs: slot1430,
            rows: [
              {
                startMs: slot1415,
                endMs: slot1430,
                avg: 51,
                min: 46,
                max: 58,
                sampleCount: 12,
              },
            ],
          },
        ],
        readings: [
          {
            metric: "blood_pressure",
            upsert: [
              {
                externalId: "asha-bp-1",
                startMs: localToUtcMs("2026-10-08T14:40", IST),
                endMs: localToUtcMs("2026-10-08T14:40", IST),
                value: 96,
                value2: 58,
                producerId: "com.omron",
                producerName: "Omron",
              },
            ],
            delete: [],
          },
          {
            metric: "weight",
            upsert: [
              {
                externalId: "asha-wt-1",
                startMs: localToUtcMs("2026-10-08T07:30", IST),
                endMs: localToUtcMs("2026-10-08T07:30", IST),
                value: 62.4,
                producerId: "com.withings",
                producerName: "Withings",
              },
            ],
            delete: [],
          },
        ],
        workouts: {
          upsert: [
            // Workout 1: explicit measured 0 kcal & 0 m distance (must NOT be dropped as falsy)
            {
              externalId: "asha-wk-1",
              activity: "yoga",
              startMs: localToUtcMs("2026-10-08T06:45", IST),
              endMs: localToUtcMs("2026-10-08T07:15", IST),
              durationS: 1800,
              distanceM: 0,
              activeEnergyKcal: 0,
              indoor: true,
              producerId: "com.apple.watch",
              producerName: "Apple Watch",
            },
            // Workout 2: null energy & distance on next day (tests partial counts & days_observed)
            {
              externalId: "asha-wk-2",
              activity: "strength_training",
              startMs: localToUtcMs("2026-10-09T07:00", IST),
              endMs: localToUtcMs("2026-10-09T07:30", IST),
              durationS: 1800,
              producerId: "com.apple.watch",
              producerName: "Apple Watch",
            },
          ],
          delete: [],
        },
      },
    );

    // Trigger empty_guarded on Asha's steps so coverage surfaces it.
    await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "asha-empty",
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: d7Start,
            rangeEndMs: d10Start,
            rows: [],
          },
        ],
      },
    );

    // Seed Ravi in America/New_York (for DST window tests + cross-person isolation).
    await data.syncApp(
      { id: "app-ravi", personId: "ravi" },
      {
        syncId: "ravi-1",
        reportingZone: NY,
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: d7Start,
            rangeEndMs: d8Start,
            rows: [
              {
                startMs: d7Start,
                endMs: d8Start,
                localDate: "2026-10-07",
                utcOffset: -240,
                sum: 77777,
              },
            ],
          },
        ],
        readings: [
          {
            metric: "blood_pressure",
            upsert: [
              {
                externalId: "ravi-secret-bp",
                startMs: localToUtcMs("2026-10-08T14:40", IST),
                endMs: localToUtcMs("2026-10-08T14:40", IST),
                value: 199,
                value2: 111,
                producerId: "com.ravi.cuff",
                producerName: "Ravi Secret Cuff",
              },
            ],
            delete: [],
          },
        ],
      },
    );
  } finally {
    writer.close();
  }
  const opened = openReadOnly(dbPath);
  if (!opened) throw new Error("failed to open read-only store");
  reader = opened;
});

afterEach(() => {
  reader.close();
});

describe("device data AI read tools", () => {
  it("isolates every tool strictly to ToolContext.personId and refuses missing person or AI-supplied person", async () => {
    for (const [tool, input] of [
      [
        "get_device_trends",
        { metrics: ["steps"], from: "2026-10-07", to: "2026-10-09" },
      ],
      [
        "get_device_window",
        { from: "2026-10-08T13:00", to: "2026-10-08T16:00" },
      ],
      ["get_device_readings", { kind: "readings" }],
    ] as const) {
      expect((await callTool(undefined, tool, input)).ok).toBe(false);
    }

    expect(
      (
        await callTool("asha", "get_device_trends", {
          metrics: ["steps"],
          from: "2026-10-07",
          to: "2026-10-09",
          personId: "ravi",
        })
      ).ok,
    ).toBe(false);

    const trends = await callTool("asha", "get_device_trends", {
      metrics: ["steps", "blood_pressure"],
      from: "2026-10-07",
      to: "2026-10-09",
    });
    const window = await callTool("asha", "get_device_window", {
      from: "2026-10-08T13:00",
      to: "2026-10-08T16:00",
    });
    const list = await callTool("asha", "get_device_readings", {
      kind: "readings",
    });
    for (const res of [trends, window, list]) {
      expect(res.ok).toBe(true);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain("77777");
      expect(text).not.toContain("ravi-secret-bp");
      expect(text).not.toContain("Ravi Secret Cuff");
    }
  });

  it("get_device_trends reports days_observed consistently, excludes unstaged nights from stage averages, preserves measured 0 workouts, and caps at 400 periods", async () => {
    const res = await callTool("asha", "get_device_trends", {
      metrics: ["steps", "sleep", "blood_pressure", "workout"],
      from: "2026-10-07",
      to: "2026-10-09",
      by: "day",
    });
    expect(res.ok).toBe(true);
    const result = res.body.result as {
      reporting_zone: string;
      coverage: Record<string, Record<string, unknown>>;
      series: Record<string, unknown[]>;
    };
    expect(result.reporting_zone).toBe(IST);
    // Oct 8 is missing, not zero.
    expect(result.series["steps"]).toEqual([
      { date: "2026-10-07", sum: 8000 },
      { date: "2026-10-09", sum: 10000 },
    ]);
    expect(result.coverage["steps"]).toMatchObject({
      last_synced_at: SYNCED_NEW,
      history_from: "2026-10-01",
      backfill_done: true,
      status: "empty_guarded",
      days_observed: 2,
      days_missing: 1,
    });
    // Day 1 workout preserves explicit measured 0 kcal & 0 m.
    expect(result.series["workout"]).toEqual([
      {
        date: "2026-10-08",
        workouts: 1,
        duration_min: 30,
        active_energy_kcal: 0,
        distance_m: 0,
      },
      {
        date: "2026-10-09",
        workouts: 1,
        duration_min: 30,
      },
    ]);

    // Weekly rollup: consistent days_observed across all metrics; sleep averages
    // stages across ONLY the 1 staged night (420m core, not diluted to 210m!);
    // workout reports partial counts (energy_workouts: 1, distance_workouts: 1).
    const weekly = await callTool("asha", "get_device_trends", {
      metrics: ["steps", "sleep", "workout", "blood_pressure"],
      from: "2026-10-07",
      to: "2026-10-09",
      by: "week",
    });
    expect(weekly.ok).toBe(true);
    const wSeries = (
      weekly.body.result as { series: Record<string, unknown[]> }
    ).series;
    expect(wSeries["steps"]).toEqual([
      { period: "2026-W41", days_observed: 2, sum: 18000, daily_avg: 9000 },
    ]);
    expect(wSeries["sleep"]).toEqual([
      expect.objectContaining({
        period: "2026-W41",
        days_observed: 2,
        nights_observed: 2,
        staged_nights: 1,
        avg_asleep_min: 420,
        avg_core_min: 420,
        avg_deep_min: 0,
        avg_rem_min: 0,
        avg_bedtime: "00:00",
      }),
    ]);
    expect(wSeries["workout"]).toEqual([
      {
        period: "2026-W41",
        days_observed: 2,
        workouts: 2,
        duration_min: 60,
        active_energy_kcal: 0,
        energy_workouts: 1,
        distance_m: 0,
        distance_workouts: 1,
      },
    ]);
    expect(wSeries["blood_pressure"]).toEqual([
      expect.objectContaining({
        period: "2026-W41",
        days_observed: 1,
        readings: 1,
        systolic_avg: 96,
        diastolic_avg: 58,
      }),
    ]);

    // > 400 periods refused.
    const tooLong = await callTool("asha", "get_device_trends", {
      metrics: ["steps"],
      from: "2025-01-01",
      to: "2026-06-01",
      by: "day",
    });
    expect(tooLong.ok).toBe(false);
    expect(tooLong.body.error).toContain("400");
  });

  it("get_device_window returns offset-bearing timestamps + per-metric coverage and refuses nonexistent/ambiguous DST bounds & >72h windows", async () => {
    const win = await callTool("asha", "get_device_window", {
      from: "2026-10-08T05:00",
      to: "2026-10-08T16:00",
    });
    expect(win.ok).toBe(true);
    const result = win.body.result as {
      reporting_zone: string;
      from: string;
      to: string;
      utc_offset: number;
      intraday: { heart_rate: unknown[] };
      sleep: { stages: unknown[] }[];
      readings: unknown[];
      workouts: unknown[];
      coverage: {
        status: string;
        guarded_metrics?: string[];
        metrics: Record<string, { last_synced_at: string; status: string }>;
      };
    };
    expect(result.reporting_zone).toBe(IST);
    expect(result.from).toBe("2026-10-08T05:00:00+05:30");
    expect(result.to).toBe("2026-10-08T16:00:00+05:30");
    expect(result.intraday.heart_rate).toEqual([
      {
        start: "2026-10-08T14:15:00+05:30",
        end: "2026-10-08T14:30:00+05:30",
        utc_offset: 330,
        avg: 51,
        min: 46,
        max: 58,
        sample_count: 12,
      },
    ]);
    expect(result.readings).toContainEqual(
      expect.objectContaining({
        id: "asha-bp-1",
        metric: "blood_pressure",
        start: "2026-10-08T14:40:00+05:30",
        utc_offset: 330,
        systolic: 96,
        diastolic: 58,
        unit: "mm[Hg]",
      }),
    );
    // Per-metric coverage keeps stale sleep timestamp distinct from fresh steps.
    expect(result.coverage.metrics["sleep"]).toMatchObject({
      last_synced_at: SYNCED_OLD,
      status: "ok",
    });
    expect(result.coverage.metrics["steps"]).toMatchObject({
      last_synced_at: SYNCED_NEW,
      status: "empty_guarded",
    });

    // Nonexistent spring-forward wall time (America/New_York 2026-03-08 02:30) refused.
    const nonexistent = await callTool("ravi", "get_device_window", {
      from: "2026-03-08T02:30",
      to: "2026-03-08T04:00",
    });
    expect(nonexistent.ok).toBe(false);
    expect(nonexistent.body.error).toContain("does not exist");

    // Repeated fall-back wall time (America/New_York 2026-11-01 01:30) refused without offset...
    const ambiguous = await callTool("ravi", "get_device_window", {
      from: "2026-11-01T01:30",
      to: "2026-11-01T03:00",
    });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.body.error).toContain("occurred twice");

    // ...and accepted cleanly when given an explicit offset.
    const disambiguated = await callTool("ravi", "get_device_window", {
      from: "2026-11-01T01:30:00-04:00",
      to: "2026-11-01T01:30:00-05:00",
    });
    expect(disambiguated.ok).toBe(true);
    expect(disambiguated.body.result).toMatchObject({
      from: "2026-11-01T01:30:00-04:00",
      to: "2026-11-01T01:30:00-05:00",
    });

    // > 72 hours refused.
    const tooWide = await callTool("asha", "get_device_window", {
      from: "2026-10-01T00:00",
      to: "2026-10-05T00:00",
    });
    expect(tooWide.ok).toBe(false);
    expect(tooWide.body.error).toContain("72 hours");
  });

  it("get_device_readings enforces true <= 32,768-byte total envelope cap, strips oversized single-item details, and rejects invalid cursors", async () => {
    reader.close();
    const writer = openWritable(dbPath);
    try {
      const data = devices(writer, () => SYNCED_NEW);
      const baseMs = localToUtcMs("2026-10-01T08:00", IST);
      await data.syncApp(
        { id: "app-asha", personId: "asha" },
        {
          syncId: "asha-many",
          policyVersion: 1,
          readings: [
            {
              metric: "blood_glucose",
              upsert: [
                ...Array.from({ length: 260 }, (_, i) => ({
                  externalId: `bg-${String(i).padStart(3, "0")}`,
                  startMs: baseMs + i * 60_000,
                  endMs: baseMs + i * 60_000,
                  value: 95 + (i % 30),
                  label: "preprandial",
                  producerId: "com.dexcom",
                  producerName: "Dexcom CGM",
                  device: "Dexcom G7 Sensor Reading With Detailed Label",
                })),
                // One huge single item whose details alone exceed 32 KB (newest)
                {
                  externalId: "bg-huge",
                  startMs: baseMs + 999 * 60_000,
                  endMs: baseMs + 999 * 60_000,
                  value: 110,
                  producerId: "com.dexcom",
                  producerName: "Dexcom CGM",
                  details: { note: "x".repeat(35_000) },
                },
              ],
              delete: [],
            },
          ],
        },
      );
    } finally {
      writer.close();
    }
    const reopened = openReadOnly(dbPath);
    if (!reopened) throw new Error("failed to reopen");
    reader = reopened;

    // Page 1 starts with bg-huge: strips details (details_omitted: true) and stays <= 32,768 bytes!
    const page1 = await callTool("asha", "get_device_readings", {
      kind: "readings",
      metric: "blood_glucose",
      limit: 300,
    });
    expect(page1.ok).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(page1.body.result), "utf8"),
    ).toBeLessThanOrEqual(32_768);
    const r1 = page1.body.result as {
      items: { id: string; details_omitted?: boolean; details?: unknown }[];
      complete: boolean;
      next?: string;
    };
    expect(r1.complete).toBe(false);
    expect(r1.items).toEqual([
      expect.objectContaining({ id: "bg-huge", details_omitted: true }),
    ]);
    expect(r1.items[0]?.details).toBeUndefined();

    // Cross-person, mismatched filter, and tampered cursors are all refused.
    expect(
      (
        await callTool("ravi", "get_device_readings", {
          kind: "readings",
          metric: "blood_glucose",
          limit: 300,
          after: r1.next,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await callTool("asha", "get_device_readings", {
          kind: "readings",
          metric: "weight",
          after: r1.next,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await callTool("asha", "get_device_readings", {
          kind: "readings",
          metric: "blood_glucose",
          after: `${r1.next ?? ""}x`,
        })
      ).ok,
    ).toBe(false);

    // Drain every remaining page: every page stays <= 32,768 bytes and visits all 261 items once.
    const seen = new Set(r1.items.map((x) => x.id));
    let cursor = r1.next;
    while (cursor !== undefined) {
      const nextPage = await callTool("asha", "get_device_readings", {
        kind: "readings",
        metric: "blood_glucose",
        limit: 300,
        after: cursor,
      });
      expect(nextPage.ok).toBe(true);
      expect(
        Buffer.byteLength(JSON.stringify(nextPage.body.result), "utf8"),
      ).toBeLessThanOrEqual(32_768);
      const r = nextPage.body.result as {
        items: { id: string }[];
        complete: boolean;
        next?: string;
      };
      for (const item of r.items) seen.add(item.id);
      cursor = r.complete ? undefined : r.next;
    }
    expect(seen.size).toBe(261);

    // Sleep nights pagination also works newest first.
    const nights1 = await callTool("asha", "get_device_readings", {
      kind: "sleep_nights",
      limit: 1,
    });
    expect(nights1.ok).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(nights1.body.result), "utf8"),
    ).toBeLessThanOrEqual(32_768);
    const n1 = nights1.body.result as {
      items: { wake_date: string; core_min: number | null }[];
      complete: boolean;
      next?: string;
    };
    expect(n1.items[0]).toMatchObject({
      wake_date: "2026-10-09",
      core_min: null,
    });
    const nights2 = await callTool("asha", "get_device_readings", {
      kind: "sleep_nights",
      limit: 1,
      after: n1.next,
    });
    expect(nights2.ok).toBe(true);
    const n2 = nights2.body.result as {
      items: { wake_date: string; core_min: number | null }[];
      complete: boolean;
    };
    expect(n2.items[0]).toMatchObject({
      wake_date: "2026-10-08",
      core_min: 420,
    });
    expect(n2.complete).toBe(true);
  });
});
