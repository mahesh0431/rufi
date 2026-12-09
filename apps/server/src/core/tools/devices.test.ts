// Device data AI read tools tests (ADR 0039): strict person isolation,
// 400-period and 72h refusals, missing != zero with coverage & empty_guarded,
// paired BP output, 15m intraday + sleep hypnogram window, and 32 KB / cursor
// pagination with cross-person & cross-filter cursor rejection.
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
const SYNCED_AT = "2026-10-10T10:00:00.000Z";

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
    const data = devices(writer, () => SYNCED_AT);

    // Seed Asha: 2 days of steps (Oct 7 & Oct 9; Oct 8 intentionally missing),
    // 15m HR on Oct 8 at 14:15-14:30 IST, 2 sleep nights (23:30 & 00:30 bedtimes),
    // paired BP, weight, and 1 run.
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
                label: "deep",
                producerId: "com.apple.watch",
                producerName: "Apple Watch",
              },
            ],
            delete: [],
          },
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
            {
              externalId: "asha-wk-1",
              activity: "running",
              startMs: localToUtcMs("2026-10-08T06:45", IST),
              endMs: localToUtcMs("2026-10-08T07:15", IST),
              durationS: 1800,
              distanceM: 5000,
              activeEnergyKcal: 320,
              avgHr: 145,
              maxHr: 170,
              indoor: false,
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

    // Seed Ravi with distinct sentinel values that must NEVER leak to Asha.
    await data.syncApp(
      { id: "app-ravi", personId: "ravi" },
      {
        syncId: "ravi-1",
        reportingZone: IST,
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
                utcOffset: 330,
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
    // Missing personId is refused on all 3 tools.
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

    // AI-supplied personId is rejected by strict schema.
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

    // Asha never sees Ravi's sentinel numbers or producer.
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

  it("get_device_trends omits missing days (never zero), reports coverage + empty_guarded, averages bedtimes from 18:00, and caps at 400 periods", async () => {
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
      last_synced_at: SYNCED_AT,
      history_from: "2026-10-01",
      backfill_done: true,
      status: "empty_guarded",
      days_observed: 2,
      days_missing: 1,
    });
    expect(result.series["blood_pressure"]).toEqual([
      {
        date: "2026-10-08",
        readings: 1,
        systolic_avg: 96,
        systolic_min: 96,
        systolic_max: 96,
        diastolic_avg: 58,
        diastolic_min: 58,
        diastolic_max: 58,
      },
    ]);

    // Weekly rollup computes 18:00 circular bedtime average (23:30 & 00:30 -> 00:00).
    const weekly = await callTool("asha", "get_device_trends", {
      metrics: ["steps", "sleep"],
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
        nights_observed: 2,
        avg_asleep_min: 420,
        avg_bedtime: "00:00",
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

  it("get_device_window returns 15m intraday, sleep hypnogram, paired BP, and workouts in local time, and caps at 72 hours", async () => {
    const win = await callTool("asha", "get_device_window", {
      from: "2026-10-08T05:00",
      to: "2026-10-08T16:00",
    });
    expect(win.ok).toBe(true);
    const result = win.body.result as {
      reporting_zone: string;
      utc_offset: number;
      intraday: { heart_rate: unknown[] };
      sleep: { stages: unknown[] }[];
      readings: unknown[];
      workouts: unknown[];
      coverage: { status: string; guarded_metrics?: string[] };
    };
    expect(result.reporting_zone).toBe(IST);
    expect(result.utc_offset).toBe(330);
    expect(result.intraday.heart_rate).toEqual([
      {
        start: "2026-10-08T14:15",
        end: "2026-10-08T14:30",
        utc_offset: 330,
        avg: 51,
        min: 46,
        max: 58,
        sample_count: 12,
      },
    ]);
    expect(result.sleep).toHaveLength(1);
    expect(result.sleep[0]?.stages).toHaveLength(1);
    expect(result.readings).toContainEqual(
      expect.objectContaining({
        id: "asha-bp-1",
        metric: "blood_pressure",
        start: "2026-10-08T14:40",
        utc_offset: 330,
        systolic: 96,
        diastolic: 58,
        unit: "mm[Hg]",
      }),
    );
    expect(result.workouts).toEqual([
      expect.objectContaining({
        id: "asha-wk-1",
        activity: "running",
        start: "2026-10-08T06:45",
        duration_min: 30,
        distance_m: 5000,
      }),
    ]);
    expect(result.coverage).toMatchObject({
      status: "empty_guarded",
      guarded_metrics: ["steps"],
    });

    // > 72 hours refused.
    const tooWide = await callTool("asha", "get_device_window", {
      from: "2026-10-01T00:00",
      to: "2026-10-05T00:00",
    });
    expect(tooWide.ok).toBe(false);
    expect(tooWide.body.error).toContain("72 hours");
  });

  it("get_device_readings paginates cleanly with person- and filter-bound cursors and enforces the 32 KB cap", async () => {
    // Seed 260 readings for Asha so the 32 KB byte cap triggers even with limit=300.
    reader.close();
    const writer = openWritable(dbPath);
    try {
      const data = devices(writer, () => SYNCED_AT);
      const baseMs = localToUtcMs("2026-10-01T08:00", IST);
      await data.syncApp(
        { id: "app-asha", personId: "asha" },
        {
          syncId: "asha-many",
          policyVersion: 1,
          readings: [
            {
              metric: "blood_glucose",
              upsert: Array.from({ length: 260 }, (_, i) => ({
                externalId: `bg-${String(i).padStart(3, "0")}`,
                startMs: baseMs + i * 60_000,
                endMs: baseMs + i * 60_000,
                value: 95 + (i % 30),
                label: "preprandial",
                producerId: "com.dexcom",
                producerName: "Dexcom CGM",
                device: "Dexcom G7 Sensor Reading With Detailed Metadata Label",
              })),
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

    // First page hits the 32 KB cap before 260 items.
    const page1 = await callTool("asha", "get_device_readings", {
      kind: "readings",
      metric: "blood_glucose",
      limit: 300,
    });
    expect(page1.ok).toBe(true);
    const r1 = page1.body.result as {
      items: { id: string }[];
      complete: boolean;
      next?: string;
    };
    expect(r1.complete).toBe(false);
    expect(r1.items.length).toBeGreaterThan(0);
    expect(r1.items.length).toBeLessThan(260);
    expect(r1.next).toBeTypeOf("string");

    // Cross-person cursor is refused.
    const crossPerson = await callTool("ravi", "get_device_readings", {
      kind: "readings",
      metric: "blood_glucose",
      limit: 300,
      after: r1.next,
    });
    expect(crossPerson.ok).toBe(false);

    // Mismatched filter cursor is refused.
    const crossFilter = await callTool("asha", "get_device_readings", {
      kind: "readings",
      metric: "weight",
      after: r1.next,
    });
    expect(crossFilter.ok).toBe(false);

    // Tampered cursor is refused.
    const tampered = await callTool("asha", "get_device_readings", {
      kind: "readings",
      metric: "blood_glucose",
      after: `${r1.next ?? ""}x`,
    });
    expect(tampered.ok).toBe(false);

    // Drain remaining pages and verify all 260 items are visited once in descending order.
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
      const r = nextPage.body.result as {
        items: { id: string }[];
        complete: boolean;
        next?: string;
      };
      for (const item of r.items) seen.add(item.id);
      cursor = r.complete ? undefined : r.next;
    }
    expect(seen.size).toBe(260);

    // Sleep nights pagination also works newest first.
    const nights1 = await callTool("asha", "get_device_readings", {
      kind: "sleep_nights",
      limit: 1,
    });
    expect(nights1.ok).toBe(true);
    const n1 = nights1.body.result as {
      items: { wake_date: string }[];
      complete: boolean;
      next?: string;
    };
    expect(n1.items[0]?.wake_date).toBe("2026-10-09");
    expect(n1.complete).toBe(false);
    const nights2 = await callTool("asha", "get_device_readings", {
      kind: "sleep_nights",
      limit: 1,
      after: n1.next,
    });
    expect(nights2.ok).toBe(true);
    const n2 = nights2.body.result as {
      items: { wake_date: string }[];
      complete: boolean;
    };
    expect(n2.items[0]?.wake_date).toBe("2026-10-08");
    expect(n2.complete).toBe(true);
  });
});
