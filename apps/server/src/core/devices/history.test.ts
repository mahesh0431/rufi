// Read-only health history endpoint & query: daily summaries, sleep episodes,
// workouts, date-range validation, empty state, and strict cross-person isolation.
import { homeLayouts } from "../home/layout.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DeviceDetailSchema,
  DeviceOverviewSchema,
  HealthHistory,
  READING_METRICS,
  SIGNAL_GROUPS,
  SUMMARY_METRICS,
  type DeviceOverview,
  type DeviceDetail,
} from "@rufi/contracts/devices";
import { Schema } from "effect";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { transcripts as openTranscripts } from "../chat/transcript.ts";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { forAgent } from "../tools/tools.ts";
import { HttpError, type App } from "../../server/http.ts";
import { personRoutes } from "../../server/person-routes.ts";
import { devices } from "./devices.ts";
import { deviceOverview, deviceDetail } from "./browse.ts";
import { BadHealthHistoryRange, readHealthHistory } from "./history.ts";

let home: string;
let store: Store;
let clock: string;

const DAY_0 = Date.parse("2026-10-01T18:30:00.000Z"); // 2026-10-02 00:00 IST
const DAY_1 = Date.parse("2026-10-02T18:30:00.000Z"); // 2026-10-03 00:00 IST
const DAY_2 = Date.parse("2026-10-03T18:30:00.000Z"); // 2026-10-04 00:00 IST

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-health-history-"));
  store = openWritable(databasePath(home));
  clock = "2026-10-10T10:00:00.000Z";
  store.db.exec(`
    INSERT INTO people (id, display_name) VALUES
      ('asha', 'Asha Fictional'),
      ('ravi', 'Ravi Fictional');
    INSERT INTO paired_apps (id, person_id, kind, name, key_sha256, paired_at) VALUES
      ('app-asha', 'asha', 'iphone', 'Asha''s iPhone', 'hash-asha', '2026-10-01T00:00:00.000Z'),
      ('app-ravi', 'ravi', 'iphone', 'Ravi''s iPhone', 'hash-ravi', '2026-10-01T00:00:00.000Z');
  `);
});

afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

function mountApp(now = () => new Date(clock)): App {
  const app: App = new Hono();
  app.onError((error, c) => {
    if (error instanceof HttpError) {
      return c.json({ error: error.message }, error.status);
    }
    return c.json({ error: "Internal error" }, 500);
  });
  const noopSub = () => () => undefined;
  personRoutes(
    app,
    {
      transcripts: openTranscripts(store, () => now().toISOString()),
      focus: homeLayouts(store),
      drafts: {} as never,
      chat: { queue: { subscribe: noopSub } } as never,
      overview: () => Promise.resolve({} as never),
      deviceOverview: (id) => deviceOverview(store, id, now()),
      deviceDetail: (id, key, query) =>
        deviceDetail(store, id, key, query, now()),
      healthHistory: (personId, range) =>
        readHealthHistory(store, personId, { ...range, now: now() }),
      record: {} as never,
      profile: {} as never,
      briefs: () => Promise.resolve([]),
      brief: () => Promise.resolve(undefined),
      briefPdf: () => Promise.resolve(undefined),
      documents: {} as never,
      deletions: {} as never,
      readings: { subscribe: noopSub } as never,
      agents: { subscribe: noopSub } as never,
      items: {} as never,
      pages: {} as never,
      doses: { subscribe: noopSub } as never,
      reminders: {} as never,
      log: () => undefined,
    },
    async (_c, next) => {
      await next();
    },
    () => "mac",
  );
  return app;
}

describe("readHealthHistory", () => {
  it("returns empty state with default 90-day window when person has no device source", async () => {
    const result = await readHealthHistory(store, "asha", {
      now: new Date("2026-10-10T10:00:00.000Z"),
    });
    expect(Schema.decodeUnknownSync(HealthHistory)(result)).toEqual(result);
    expect(result.hasSource).toBe(false);
    expect(result.lastSyncAt).toBeNull();
    expect(result.days).toEqual([]);
    const span =
      (Date.parse(`${result.to}T00:00:00Z`) -
        Date.parse(`${result.from}T00:00:00Z`)) /
        86_400_000 +
      1;
    expect(span).toBe(90);
  });

  it("merges daily summaries, sleep episodes, and workouts strictly for the requested person", async () => {
    const dev = devices(store, () => clock);

    // Sync Asha's Apple Health data
    const ashaOutcome = await dev.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-asha-1",
        reportingZone: "Asia/Kolkata",
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [
              {
                startMs: DAY_0,
                endMs: DAY_1,
                localDate: "2026-10-02",
                utcOffset: 330,
                sum: 8420,
              },
              {
                startMs: DAY_1,
                endMs: DAY_2,
                localDate: "2026-10-03",
                utcOffset: 330,
                sum: 10210,
              },
            ],
          },
          {
            metric: "active_energy",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [
              {
                startMs: DAY_0,
                endMs: DAY_1,
                localDate: "2026-10-02",
                utcOffset: 330,
                sum: 460.4,
              },
            ],
          },
          {
            metric: "resting_heart_rate",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [
              {
                startMs: DAY_0,
                endMs: DAY_1,
                localDate: "2026-10-02",
                utcOffset: 330,
                avg: 58.3,
              },
            ],
          },
          {
            metric: "hrv_sdnn",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [
              {
                startMs: DAY_0,
                endMs: DAY_1,
                localDate: "2026-10-02",
                utcOffset: 330,
                avg: 44.6,
              },
            ],
          },
          {
            metric: "exercise_minutes",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [
              {
                startMs: DAY_0,
                endMs: DAY_1,
                localDate: "2026-10-02",
                utcOffset: 330,
                sum: 42,
              },
            ],
          },
        ],
        readings: [
          {
            metric: "sleep",
            upsert: [
              // Crosses midnight IST: 2026-10-01 23:00 IST -> 2026-10-02 06:30 IST (7h 30m = 450m)
              {
                externalId: "slp-asha-1",
                startMs: Date.parse("2026-10-01T17:30:00.000Z"),
                endMs: Date.parse("2026-10-02T01:00:00.000Z"),
                label: "core",
                producerId: "com.apple.watch",
                producerName: "Apple Watch",
              },
            ],
            delete: [],
          },
        ],
        workouts: {
          upsert: [
            {
              externalId: "wk-asha-walk",
              activity: "walking",
              startMs: Date.parse("2026-10-02T03:00:00.000Z"), // 08:30 IST on 2026-10-02
              endMs: Date.parse("2026-10-02T03:20:00.000Z"),
              durationS: 1200,
              producerId: "com.apple.watch",
              producerName: "Apple Watch",
            },
            {
              externalId: "wk-asha-run",
              activity: "running",
              startMs: Date.parse("2026-10-02T12:00:00.000Z"), // 17:30 IST on 2026-10-02
              endMs: Date.parse("2026-10-02T12:40:00.000Z"),
              durationS: 2400,
              producerId: "com.apple.watch",
              producerName: "Apple Watch",
            },
          ],
          delete: [],
        },
      },
    );
    expect(ashaOutcome.status).toBe("ok");

    // Sync Ravi's Apple Health data on the exact same dates with distinct numbers
    const raviOutcome = await dev.syncApp(
      { id: "app-ravi", personId: "ravi" },
      {
        syncId: "sync-ravi-1",
        reportingZone: "Asia/Kolkata",
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [
              {
                startMs: DAY_0,
                endMs: DAY_1,
                localDate: "2026-10-02",
                utcOffset: 330,
                sum: 19999,
              },
            ],
          },
        ],
        readings: [
          {
            metric: "sleep",
            upsert: [
              {
                externalId: "slp-ravi-1",
                startMs: Date.parse("2026-10-02T17:30:00.000Z"),
                endMs: Date.parse("2026-10-03T00:30:00.000Z"),
                label: "deep",
                producerId: "com.apple.watch",
                producerName: "Apple Watch",
              },
            ],
            delete: [],
          },
        ],
        workouts: {
          upsert: [
            {
              externalId: "wk-ravi-cycle",
              activity: "cycling",
              startMs: Date.parse("2026-10-03T03:00:00.000Z"),
              endMs: Date.parse("2026-10-03T04:00:00.000Z"),
              durationS: 3600,
              producerId: "com.apple.watch",
              producerName: "Apple Watch",
            },
          ],
          delete: [],
        },
      },
    );
    expect(raviOutcome.status).toBe("ok");

    const ashaHistory = await readHealthHistory(store, "asha", {
      from: "2026-10-01",
      to: "2026-10-05",
      now: new Date(clock),
    });
    expect(Schema.decodeUnknownSync(HealthHistory)(ashaHistory)).toEqual(
      ashaHistory,
    );
    expect(ashaHistory).toMatchObject({
      from: "2026-10-01",
      to: "2026-10-05",
      reportingZone: "Asia/Kolkata",
      hasSource: true,
      lastSyncAt: clock,
      days: [
        {
          date: "2026-10-02",
          steps: 8420,
          activeEnergyKcal: 460.4,
          restingHrBpm: 58.3,
          hrvMs: 44.6,
          exerciseMin: 42,
          sleepAsleepMin: 450,
          workoutCount: 2,
          topWorkout: "running",
        },
        {
          date: "2026-10-03",
          steps: 10210,
          activeEnergyKcal: null,
          restingHrBpm: null,
          hrvMs: null,
          exerciseMin: null,
          sleepAsleepMin: null,
          workoutCount: 0,
          topWorkout: null,
        },
      ],
    });

    // Ravi sees only Ravi's data, never Asha's
    const raviHistory = await readHealthHistory(store, "ravi", {
      from: "2026-10-01",
      to: "2026-10-05",
      now: new Date(clock),
    });
    expect(raviHistory.days).toMatchObject([
      {
        date: "2026-10-02",
        steps: 19999,
        activeEnergyKcal: null,
        restingHrBpm: null,
        hrvMs: null,
        exerciseMin: null,
        sleepAsleepMin: null,
        workoutCount: 0,
        topWorkout: null,
      },
      {
        date: "2026-10-03",
        steps: null,
        activeEnergyKcal: null,
        restingHrBpm: null,
        hrvMs: null,
        exerciseMin: null,
        sleepAsleepMin: 420,
        workoutCount: 1,
        topWorkout: "cycling",
      },
    ]);
  });

  it("rejects invalid date strings, inverted ranges, and spans over 400 days", async () => {
    const now = new Date(clock);
    await expect(
      readHealthHistory(store, "asha", {
        from: "2026-02-30",
        to: "2026-03-01",
        now,
      }),
    ).rejects.toBeInstanceOf(BadHealthHistoryRange);
    await expect(
      readHealthHistory(store, "asha", {
        from: "not-a-date",
        to: "2026-10-05",
        now,
      }),
    ).rejects.toBeInstanceOf(BadHealthHistoryRange);
    await expect(
      readHealthHistory(store, "asha", {
        from: "2026-10-10",
        to: "2026-10-05",
        now,
      }),
    ).rejects.toBeInstanceOf(BadHealthHistoryRange);
    await expect(
      readHealthHistory(store, "asha", {
        from: "2025-01-01",
        to: "2026-10-10",
        now,
      }),
    ).rejects.toBeInstanceOf(BadHealthHistoryRange);

    // Exactly 400 inclusive calendar days is allowed
    const maxAllowed = await readHealthHistory(store, "asha", {
      from: "2025-09-06",
      to: "2026-10-10",
      now,
    });
    expect(maxAllowed.from).toBe("2025-09-06");
    expect(maxAllowed.to).toBe("2026-10-10");
  });
});

describe("GET /api/people/:personId/health-history", () => {
  it("enforces person scope, validates query params, and returns 404 for unknown person", async () => {
    const app = mountApp();

    const missing = await app.request("/api/people/nobody/health-history");
    expect(missing.status).toBe(404);

    const bad = await app.request(
      "/api/people/asha/health-history?from=2026-10-10&to=2026-10-01",
    );
    expect(bad.status).toBe(400);

    const tooWide = await app.request(
      "/api/people/asha/health-history?from=2024-01-01&to=2026-10-10",
    );
    expect(tooWide.status).toBe(400);

    const ok = await app.request(
      "/api/people/asha/health-history?from=2026-10-01&to=2026-10-10",
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as unknown;
    const decoded = Schema.decodeUnknownSync(HealthHistory)(body);
    expect(decoded.hasSource).toBe(false);
    expect(decoded.days).toEqual([]);
  });
});

describe("person device data", () => {
  const path = "/api/people/asha/device-data";
  const date = "2026-10-02";
  const range = `from=${date}&to=${date}`;
  const minute = 60_000;
  beforeEach(() => {
    store.db.exec(`
      INSERT INTO device_sources(id,person_id,system,name,created_at,last_sync_at,reporting_zone) VALUES
        ('old','asha','apple_health','Old','2026-08-01','2026-10-01','Asia/Kolkata'),
        ('new','asha','apple_health','New','2026-07-01','2026-10-09','Asia/Kolkata'),
        ('other','ravi','apple_health','Other','2026-07-01','2026-10-10','UTC');
      INSERT INTO device_sync(person_id,source_id,metric,synced_at,allowed_from,history_from,backfill_done,last_status)
        VALUES('asha','old','steps','2026-10-01','2026-01-01','2026-02-01',1,'empty_guarded');
      INSERT INTO device_summaries(person_id,source_id,metric,grain,start_ms,end_ms,local_date,sum) VALUES
        ('asha','new','steps','day',${String(DAY_0)},${String(DAY_1)},'2026-10-02',700),
        ('asha','old','steps','day',${String(DAY_0)},${String(DAY_1)},'2026-10-02',600),
        ('asha','old','steps','day',${String(DAY_2)},${String(DAY_2 + 86400000)},'2026-10-04',0),
        ('asha','new','steps','15m',${String(DAY_0)},${String(DAY_0 + 900000)},null,11),
        ('asha','old','steps','15m',${String(DAY_0)},${String(DAY_0 + 900000)},null,9),
        ('ravi','other','steps','day',${String(DAY_0)},${String(DAY_1)},'2026-10-02',999);
      INSERT INTO device_readings(person_id,source_id,system,external_id,metric,start_ms,end_ms,label,producer_id,producer_name) VALUES
        ('asha','new','apple_health','main','sleep',${String(DAY_0 - 60 * minute)},${String(DAY_0 + 360 * minute)},'core','watch','Watch'),
        ('asha','old','apple_health','alt','sleep',${String(DAY_0 - 90 * minute)},${String(DAY_0 + 360 * minute)},'asleep_unspecified','ring','Ring'),
        ('asha','new','apple_health','nap','sleep',${String(DAY_0 + 840 * minute)},${String(DAY_0 + 880 * minute)},'asleep_unspecified','watch','Watch'),
        ('asha','new','apple_health','bed','sleep',${String(DAY_2 + 4 * 86400000)},${String(DAY_2 + 5 * 86400000)},'in_bed','watch','Watch');
    `);
  });
  it("agrees with history and trends on main sleep, naps, missing days and the preferred sender", async () => {
    const app = mountApp();
    const hub = (await (await app.request(path)).json()) as DeviceOverview;
    expect(hub.metrics).toHaveLength(24);
    expect(hub).toMatchObject({
      reportingZone: "Asia/Kolkata",
      today: "2026-10-10",
      lastSyncAt: "2026-10-09",
    });
    expect(
      hub.metrics
        .filter((m) => m.supports15m)
        .map((m) => m.key)
        .sort(),
    ).toEqual(["active_energy", "heart_rate", "steps"]);
    expect(hub.sources).toMatchObject([
      {
        id: "new",
        metrics: ["sleep", "steps"],
        producers: [{ id: "watch", name: "Watch", metrics: ["sleep"] }],
      },
      {
        id: "old",
        metrics: ["sleep", "steps"],
        producers: [{ id: "ring", name: "Ring", metrics: ["sleep"] }],
      },
    ]);
    expect(Schema.decodeUnknownSync(DeviceOverviewSchema)(hub)).toEqual(hub);
    expect(hub.sources[0]?.latestReadingAt).not.toBeNull();
    expect(hub.sources[0]?.producers[0]?.latestAt).not.toBeNull();
    expect(hub.metrics.find((m) => m.key === "sleep")).toMatchObject({
      latest: { date, value: 420, napMin: 40, producer: "Watch" },
    });
    expect(
      hub.metrics.find((m) => m.key === "steps")?.days?.map((d) => d.value),
    ).toEqual([0, null, null, null, null, null, null]);
    const get = async (suffix: string): Promise<unknown> =>
      (await app.request(path + suffix)).json();
    expect(await get("/sleep?" + range)).toMatchObject({
      rawIntervals: 3,
      items: [
        {
          date,
          mainMin: 420,
          napMin: 40,
          totalMin: 460,
          episodes: [
            { kind: "main", coreMin: 420 },
            { kind: "nap", coreMin: null },
          ],
        },
      ],
    });
    expect(await get("/sleep?" + range + "&producer=ring")).toMatchObject({
      items: [{ mainMin: 450, napMin: 0 }],
      coverage: [{ sourceId: "old" }],
    });
    expect(await get("/steps?" + range)).toMatchObject({
      items: [{ sourceId: "new", sum: 700 }],
    });
    expect(await get("/steps?" + range + "&sourceId=old")).toMatchObject({
      items: [{ sum: 600 }],
      coverage: [
        {
          sourceId: "old",
          allowedFrom: "2026-01-01",
          historyFrom: "2026-02-01",
          backfillDone: true,
          status: "empty_guarded",
        },
      ],
    });
    expect(await get("/steps?" + range + "&sourceId=other")).toMatchObject({
      items: [],
      coverage: [],
    });
    expect(
      await (await app.request("/api/people/asha/health-history")).json(),
    ).toMatchObject({
      days: [
        { date, sleepAsleepMin: 420, sleepNapMin: 40, steps: 700 },
        { sleepAsleepMin: null, steps: 0 },
      ],
    });
    const result = await forAgent(
      () => ({ store, personId: "asha" }),
      () => undefined,
    ).call("get_device_trends", {
      metrics: ["steps", "sleep"],
      from: date,
      to: date,
      by: "day",
    });
    expect(JSON.parse(result.text)).toMatchObject({
      result: {
        series: {
          sleep: [{ date, asleep_min: 420, nap_asleep_min: 40 }],
          steps: [{ date, sum: 700 }],
        },
      },
    });
  });
  it("breaks equal sync times by creation time for each bucket", async () => {
    store.db.exec(
      "UPDATE device_sources SET last_sync_at = '2026-10-09' WHERE id = 'old'",
    );
    const app = mountApp();
    for (const grain of ["day", "15m"]) {
      const response = await app.request(
        path + "/steps?" + range + "&grain=" + grain,
      );
      expect(await response.json()).toMatchObject({
        items: [{ sourceId: "old", sum: grain === "day" ? 600 : 9 }],
      });
    }
  });
  it("checks real dates, bounds, supported grains and empty coverage", async () => {
    const app = mountApp();
    for (const metric of ["steps", "active_energy", "heart_rate"]) {
      const response = await app.request(
        path + "/" + metric + "?" + range + "&grain=15m",
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        items:
          metric === "steps"
            ? [{ sum: 11, startedAt: "2026-10-02T00:00:00+05:30" }]
            : [],
        coverage: [{ sourceId: "new" }, { sourceId: "old" }],
      });
    }
    for (const suffix of [
      "steps?grain=15m",
      "flights_climbed?" + range + "&grain=15m",
      "steps?grain=week",
      "sleep?to=2026-02-29",
      "steps?from=2025-01-01",
      "workout?from=2026-11-01&to=2026-10-01",
      "blood_pressure?grain=day",
      "steps?after=bad",
    ]) {
      expect((await app.request(path + "/" + suffix)).status, suffix).toBe(400);
    }
    expect((await app.request(path + "/unknown")).status).toBe(404);
  });
  it.each(["blood_pressure", "workout"])(
    "pages tied %s events with signed filter-bound cursors",
    async (metric) => {
      const app = mountApp();
      store.db
        .exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<101)
      INSERT INTO ${metric === "workout" ? "device_workouts" : "device_readings"}(person_id,source_id,system,external_id,start_ms,end_ms,producer_id,producer_name,${metric === "workout" ? "activity,duration_s" : "metric,value,value2"})
      SELECT 'asha','new','apple_health',printf('event%03d',i),${String(DAY_0)},${String(DAY_0 + minute)},'watch','Watch',${metric === "workout" ? "'walking',60" : "'blood_pressure',122,78"} FROM ids;`);
      const url = path + "/" + metric + "?" + range;
      const first = (await (await app.request(url)).json()) as DeviceDetail;
      expect(first.items).toHaveLength(100);
      expect(first.items[0]).toMatchObject({
        id: "event101",
        ...(metric === "workout"
          ? { activeMin: 1 }
          : { value: 122, value2: 78 }),
      });
      const hub = (await (await app.request(path)).json()) as DeviceOverview;
      if (metric === "workout") {
        expect(hub.recentWorkouts).toEqual(first.items.slice(0, 2));
      } else {
        expect(hub.metrics.find((m) => m.key === metric)?.latest).toMatchObject(
          { date, value: 122, value2: 78, sourceId: "new", producer: "Watch" },
        );
      }
      const after = "&after=" + String(first.next);
      const last: unknown = await (await app.request(url + after)).json();
      expect(last).toMatchObject({ items: [{ id: "event001" }], next: null });
      for (const bad of [
        url + after + "x",
        url + "&producer=watch" + after,
        url.replace("asha", "ravi") + after,
        url.replace(metric, "weight") + after,
      ]) {
        expect((await app.request(bad)).status).toBe(400);
      }
    },
  );

  it("organizes all 24 canonical metrics into 6 groups with zero omissions", () => {
    const grouped = SIGNAL_GROUPS.flatMap((g) => g.metrics);
    const expected = [...SUMMARY_METRICS, ...READING_METRICS];
    expect(SIGNAL_GROUPS).toHaveLength(6);
    expect(grouped).toHaveLength(24);
    expect(new Set(grouped).size).toBe(24);
    expect(new Set(grouped)).toEqual(new Set(expected));
  });

  it("supports source query alias, decodes all detail schemas, and enforces cross-person 404", async () => {
    const app = mountApp();
    store.db.exec(`
      INSERT INTO device_readings(person_id,source_id,system,external_id,metric,start_ms,end_ms,value,value2,producer_id,producer_name,device) VALUES
        ('asha','new','apple_health','bp-1','blood_pressure',${String(DAY_0)},${String(DAY_0)},122,78,'omron','Omron Cuff','HEM-7361T'),
        ('asha','old','apple_health','bp-2','blood_pressure',${String(DAY_1)},${String(DAY_1)},118,76,'manual','Apple Health',NULL),
        ('ravi','other','apple_health','bp-ravi','blood_pressure',${String(DAY_0)},${String(DAY_0)},140,90,'omron','Omron Cuff',NULL);
      INSERT INTO device_workouts(person_id,source_id,system,external_id,activity,start_ms,end_ms,duration_s,distance_m,active_energy_kcal,avg_hr,max_hr,indoor,producer_id,producer_name) VALUES
        ('asha','new','apple_health','wk-1','running',${String(DAY_0)},${String(DAY_0 + 1800_000)},1800,5200,340,148,172,0,'watch','Watch');
    `);

    const hub = (await (await app.request(path)).json()) as DeviceOverview;
    expect(Schema.decodeUnknownSync(DeviceOverviewSchema)(hub)).toEqual(hub);
    expect(hub.sources.map((s) => s.id)).toEqual(["new", "old"]);
    expect(hub.sources[0]?.metrics).toEqual([
      "blood_pressure",
      "sleep",
      "steps",
      "workout",
    ]);
    expect(hub.sources[0]?.producers).toMatchObject([
      { id: "omron", name: "Omron Cuff", metrics: ["blood_pressure"] },
      { id: "watch", name: "Watch", metrics: ["sleep", "workout"] },
    ]);

    // `source` alias matches `sourceId` on summary and reading detail
    const bySource = (await (
      await app.request(`${path}/blood_pressure?source=old`)
    ).json()) as DeviceDetail;
    expect(Schema.decodeUnknownSync(DeviceDetailSchema)(bySource)).toEqual(
      bySource,
    );
    expect(bySource.kind).toBe("reading");
    expect(bySource.items).toHaveLength(1);
    expect(bySource.items[0]).toMatchObject({
      id: "bp-2",
      value: 118,
      value2: 76,
    });

    // Conflicting `source` and `sourceId` is rejected with 400
    expect(
      (await app.request(`${path}/steps?${range}&source=old&sourceId=new`))
        .status,
    ).toBe(400);

    // Every detail kind decodes cleanly against DeviceDetailSchema
    for (const suffix of [
      `/steps?${range}&grain=15m`,
      `/sleep?${range}`,
      `/blood_pressure`,
      `/workout`,
    ]) {
      const detail: unknown = await (await app.request(path + suffix)).json();
      expect(Schema.decodeUnknownSync(DeviceDetailSchema)(detail)).toEqual(
        detail,
      );
    }

    // Unknown person returns 404; foreign sourceId never leaks another person's rows
    expect((await app.request("/api/people/nobody/device-data")).status).toBe(
      404,
    );
    expect(
      (await app.request("/api/people/nobody/device-data/blood_pressure"))
        .status,
    ).toBe(404);
    const foreign = (await (
      await app.request(`${path}/blood_pressure?source=other`)
    ).json()) as DeviceDetail;
    expect(foreign.items).toEqual([]);
    expect(foreign.coverage).toEqual([]);
  });

  it("keeps startedAt clock and offset consistent for travel and fall-back DST, preserves nested source+producer filters, and never reports tomorrow for daily summary boundaries", async () => {
    const app = mountApp();
    // 1. Travel: 2026-11-01 12:00 UTC with Kolkata reporting zone (+05:30) and NY recorded offset (-300).
    const travelMs = Date.parse("2026-11-01T12:00:00.000Z");
    // 2. Partial day vs daily summary boundary, and summary-only connection.
    const noonMs = DAY_0 + 12 * 3_600_000;
    store.db.exec(`
      UPDATE device_sources SET reporting_zone = 'Asia/Kolkata' WHERE id IN ('new', 'old');
      INSERT INTO device_readings(person_id,source_id,system,external_id,metric,start_ms,end_ms,utc_offset,value,value2,producer_id,producer_name) VALUES
        ('asha','new','apple_health','bp-travel','blood_pressure',${String(travelMs)},${String(travelMs)},-300,124,80,'shared','Shared App'),
        ('asha','old','apple_health','bp-other-conn','blood_pressure',${String(noonMs)},${String(noonMs)},330,116,74,'shared','Shared App');
    `);

    // Travel reading's startedAt carries the reporting zone's offset (+05:30) and parses back to exact 12:00 UTC.
    const nested = (await (
      await app.request(`${path}/blood_pressure?source=new&producer=shared`)
    ).json()) as DeviceDetail;
    expect(nested.kind).toBe("reading");
    if (nested.kind !== "reading") throw new Error("expected reading");
    expect(nested.items).toHaveLength(1);
    const travelItem = nested.items[0];
    expect(travelItem?.startedAt).toBe("2026-11-01T17:30:00+05:30");
    expect(Date.parse(travelItem?.startedAt ?? "")).toBe(travelMs);

    // Partial day: real noon reading outranks daily summary start_ms and never shows tomorrow's midnight.
    // Summary-only connection: daily summary uses covered day start_ms, never tomorrow's midnight end_ms.
    store.db.exec(`
      INSERT INTO device_sources(id,person_id,system,name,created_at,last_sync_at,reporting_zone) VALUES
        ('partial-day','asha','apple_health','Partial Watch','2026-10-01T00:00:00Z','2026-10-02T10:00:00Z','Asia/Kolkata'),
        ('summary-only','asha','apple_health','Summary Watch','2026-10-01T00:00:00Z','2026-10-02T10:00:00Z','Asia/Kolkata');
      INSERT INTO device_summaries(person_id,source_id,metric,grain,start_ms,end_ms,local_date,sum) VALUES
        ('asha','partial-day','steps','day',${String(DAY_0)},${String(DAY_0 + 86_400_000)},'${date}',4200),
        ('asha','summary-only','steps','day',${String(DAY_0)},${String(DAY_0 + 86_400_000)},'${date}',4200);
      INSERT INTO device_readings(person_id,source_id,system,external_id,metric,start_ms,end_ms,utc_offset,value,producer_id,producer_name) VALUES
        ('asha','partial-day','apple_health','wt-noon','weight',${String(noonMs)},${String(noonMs)},330,64.2,'scale','Scale');
    `);
    const hub = (await (await app.request(path)).json()) as DeviceOverview;
    const summaryOnlySrc = hub.sources.find((s) => s.id === "summary-only");
    expect(summaryOnlySrc?.latestReadingAt).toBe(new Date(DAY_0).toISOString());
    const partialDaySrc = hub.sources.find((s) => s.id === "partial-day");
    expect(partialDaySrc?.latestReadingAt).toBe(new Date(noonMs).toISOString());

    // Fall-back DST: both 01:15 occurrences in America/New_York carry distinct -04:00 and -05:00 offsets.
    store.db.exec(`
      UPDATE device_sources SET reporting_zone = 'America/New_York' WHERE id = 'new';
    `);
    const first0115 = Date.parse("2026-11-01T05:15:00.000Z"); // 01:15 EDT (-04:00)
    const second0115 = Date.parse("2026-11-01T06:15:00.000Z"); // 01:15 EST (-05:00)
    store.db.exec(`
      INSERT INTO device_readings(person_id,source_id,system,external_id,metric,start_ms,end_ms,utc_offset,value,producer_id,producer_name) VALUES
        ('asha','new','apple_health','bg-dst-1','blood_glucose',${String(first0115)},${String(first0115)},-240,95,'cgm','CGM'),
        ('asha','new','apple_health','bg-dst-2','blood_glucose',${String(second0115)},${String(second0115)},-300,102,'cgm','CGM');
    `);
    const dst = (await (
      await app.request(`${path}/blood_glucose?source=new`)
    ).json()) as DeviceDetail;
    expect(dst.kind).toBe("reading");
    if (dst.kind !== "reading") throw new Error("expected reading");
    expect(dst.items.map((r) => r.startedAt)).toEqual([
      "2026-11-01T01:15:00-05:00",
      "2026-11-01T01:15:00-04:00",
    ]);
    expect(dst.items.map((r) => Date.parse(r.startedAt))).toEqual([
      second0115,
      first0115,
    ]);
  });

  it("aggregates calendar year queries into 12 monthly buckets across summary, sleep, reading, and workout metrics with strict person isolation", async () => {
    const app = mountApp();
    const jan15Ms = Date.parse("2026-01-15T06:00:00.000Z");
    const mar10Ms = Date.parse("2026-03-10T06:00:00.000Z");
    const mar11Ms = Date.parse("2026-03-11T06:00:00.000Z");
    const dec2025Ms = Date.parse("2025-12-31T06:00:00.000Z");

    store.db.exec(`
      INSERT INTO device_summaries(person_id,source_id,metric,grain,start_ms,end_ms,local_date,sum,avg,min,max) VALUES
        ('asha','new','steps','day',${String(jan15Ms)},${String(jan15Ms + 86_400_000)},'2026-01-15',6000,NULL,NULL,NULL),
        ('asha','new','steps','day',${String(mar10Ms)},${String(mar10Ms + 86_400_000)},'2026-03-10',8000,NULL,NULL,NULL),
        ('asha','new','steps','day',${String(mar11Ms)},${String(mar11Ms + 86_400_000)},'2026-03-11',12000,NULL,NULL,NULL),
        ('asha','new','steps','day',${String(dec2025Ms)},${String(dec2025Ms + 86_400_000)},'2025-12-31',9999,NULL,NULL,NULL),
        ('asha','new','resting_heart_rate','day',${String(jan15Ms)},${String(jan15Ms + 86_400_000)},'2026-01-15',NULL,60,57,63),
        ('asha','new','resting_heart_rate','day',${String(mar10Ms)},${String(mar10Ms + 86_400_000)},'2026-03-10',NULL,56,54,58),
        ('ravi','other','steps','day',${String(jan15Ms)},${String(jan15Ms + 86_400_000)},'2026-01-15',50000,NULL,NULL,NULL);
      INSERT INTO device_readings(person_id,source_id,system,external_id,metric,start_ms,end_ms,value,value2,producer_id,producer_name) VALUES
        ('asha','new','apple_health','bp-jan','blood_pressure',${String(jan15Ms)},${String(jan15Ms)},120,80,'omron','Omron Cuff'),
        ('asha','new','apple_health','bp-mar-1','blood_pressure',${String(mar10Ms)},${String(mar10Ms)},124,82,'omron','Omron Cuff'),
        ('asha','new','apple_health','bp-mar-2','blood_pressure',${String(mar11Ms)},${String(mar11Ms)},116,78,'omron','Omron Cuff'),
        ('ravi','other','apple_health','bp-ravi-jan','blood_pressure',${String(jan15Ms)},${String(jan15Ms)},160,100,'omron','Omron Cuff');
      INSERT INTO device_workouts(person_id,source_id,system,external_id,activity,start_ms,end_ms,duration_s,producer_id,producer_name) VALUES
        ('asha','new','apple_health','wk-jan','running',${String(jan15Ms)},${String(jan15Ms + 1800_000)},1800,'watch','Watch'),
        ('asha','new','apple_health','wk-mar-1','walking',${String(mar10Ms)},${String(mar10Ms + 1200_000)},1200,'watch','Watch'),
        ('asha','new','apple_health','wk-mar-2','cycling',${String(mar11Ms)},${String(mar11Ms + 3600_000)},3600,'watch','Watch'),
        ('ravi','other','apple_health','wk-ravi','running',${String(jan15Ms)},${String(jan15Ms + 7200_000)},7200,'watch','Watch');
    `);

    // Summary cumulative (steps): 12 monthly buckets, excludes 2025 & Ravi's data
    const stepsRes = await app.request(`${path}/steps?year=2026`);
    expect(stepsRes.status).toBe(200);
    const steps = (await stepsRes.json()) as DeviceDetail;
    expect(Schema.decodeUnknownSync(DeviceDetailSchema)(steps)).toEqual(steps);
    expect(steps.from).toBe("2026-01-01");
    expect(steps.to).toBe("2026-12-31");
    expect(steps.monthly).toHaveLength(12);
    expect(steps.monthly?.[0]).toEqual({
      month: "2026-01",
      count: 1,
      valueCount: 1,
      value2Count: 0,
      sum: 6000,
      mean: 6000,
      mean2: null,
      min: 6000,
      max: 6000,
    });
    expect(steps.monthly?.[1]?.count).toBe(0);
    expect(steps.monthly?.[1]?.mean).toBeNull();
    expect(steps.monthly?.[2]).toEqual({
      month: "2026-03",
      count: 2,
      valueCount: 2,
      value2Count: 0,
      sum: 20000,
      mean: 10000,
      mean2: null,
      min: 8000,
      max: 12000,
    });
    // October has beforeEach fixtures: 2026-10-02 (700) + 2026-10-04 (0) -> mean 350
    expect(steps.monthly?.[9]).toMatchObject({
      month: "2026-10",
      count: 2,
      sum: 700,
      mean: 350,
      min: 0,
      max: 700,
    });

    // Summary gauge/rate (resting_heart_rate): sum is null, preserves min/max
    const rhr = (await (
      await app.request(`${path}/resting_heart_rate?year=2026`)
    ).json()) as DeviceDetail;
    expect(Schema.decodeUnknownSync(DeviceDetailSchema)(rhr)).toEqual(rhr);
    expect(rhr.monthly?.[0]).toEqual({
      month: "2026-01",
      count: 1,
      valueCount: 1,
      value2Count: 0,
      sum: null,
      mean: 60,
      mean2: null,
      min: 57,
      max: 63,
    });

    // Sleep: 12 monthly buckets with main sleep minutes
    const sleep = (await (
      await app.request(`${path}/sleep?year=2026`)
    ).json()) as DeviceDetail;
    expect(Schema.decodeUnknownSync(DeviceDetailSchema)(sleep)).toEqual(sleep);
    expect(sleep.monthly).toHaveLength(12);
    expect(sleep.monthly?.[9]).toEqual({
      month: "2026-10",
      count: 1,
      valueCount: 1,
      value2Count: 0,
      sum: 420,
      mean: 420,
      mean2: null,
      min: 420,
      max: 420,
    });

    // Reading (blood_pressure): averages both systolic (mean) and diastolic (mean2), excludes Ravi
    const bp = (await (
      await app.request(`${path}/blood_pressure?year=2026`)
    ).json()) as DeviceDetail;
    expect(Schema.decodeUnknownSync(DeviceDetailSchema)(bp)).toEqual(bp);
    expect(bp.monthly).toHaveLength(12);
    expect(bp.monthly?.[0]).toEqual({
      month: "2026-01",
      count: 1,
      valueCount: 1,
      value2Count: 1,
      sum: null,
      mean: 120,
      mean2: 80,
      min: 120,
      max: 120,
    });
    expect(bp.monthly?.[2]).toEqual({
      month: "2026-03",
      count: 2,
      valueCount: 2,
      value2Count: 2,
      sum: null,
      mean: 120,
      mean2: 80,
      min: 116,
      max: 124,
    });

    // Optional-value reading (ECG): Jan has 2 ECGs (60 bpm + classification-only), Feb has 1 (90 bpm)
    const feb05Ms = Date.parse("2026-02-05T06:00:00.000Z");
    store.db.exec(`
      INSERT INTO device_readings(person_id,source_id,system,external_id,metric,start_ms,end_ms,value,value2,label,producer_id,producer_name) VALUES
        ('asha','new','apple_health','ecg-jan-1','ecg',${String(jan15Ms)},${String(jan15Ms + 30_000)},60,NULL,'sinus_rhythm','watch','Watch'),
        ('asha','new','apple_health','ecg-jan-2','ecg',${String(jan15Ms + 3_600_000)},${String(jan15Ms + 3_630_000)},NULL,NULL,'sinus_rhythm','watch','Watch'),
        ('asha','new','apple_health','ecg-feb-1','ecg',${String(feb05Ms)},${String(feb05Ms + 30_000)},90,NULL,'sinus_rhythm','watch','Watch');
    `);
    const ecg = (await (
      await app.request(`${path}/ecg?year=2026`)
    ).json()) as DeviceDetail;
    expect(Schema.decodeUnknownSync(DeviceDetailSchema)(ecg)).toEqual(ecg);
    expect(ecg.monthly?.[0]).toEqual({
      month: "2026-01",
      count: 2,
      valueCount: 1,
      value2Count: 0,
      sum: null,
      mean: 60,
      mean2: null,
      min: 60,
      max: 60,
    });
    expect(ecg.monthly?.[1]).toEqual({
      month: "2026-02",
      count: 1,
      valueCount: 1,
      value2Count: 0,
      sum: null,
      mean: 90,
      mean2: null,
      min: 90,
      max: 90,
    });

    // Workout: sums active minutes and counts sessions per month, excludes Ravi
    const wk = (await (
      await app.request(`${path}/workout?year=2026`)
    ).json()) as DeviceDetail;
    expect(Schema.decodeUnknownSync(DeviceDetailSchema)(wk)).toEqual(wk);
    expect(wk.monthly).toHaveLength(12);
    expect(wk.monthly?.[0]).toEqual({
      month: "2026-01",
      count: 1,
      valueCount: 1,
      value2Count: 0,
      sum: 30,
      mean: 30,
      mean2: null,
      min: 30,
      max: 30,
    });
    expect(wk.monthly?.[2]).toEqual({
      month: "2026-03",
      count: 2,
      valueCount: 2,
      value2Count: 0,
      sum: 80,
      mean: 40,
      mean2: null,
      min: 20,
      max: 60,
    });

    // Leap year works cleanly (366 days)
    const leapRes = await app.request(`${path}/steps?year=2024`);
    expect(leapRes.status).toBe(200);
    const leap = (await leapRes.json()) as DeviceDetail;
    expect(leap.from).toBe("2024-01-01");
    expect(leap.to).toBe("2024-12-31");
    expect(leap.monthly).toHaveLength(12);

    // Invalid year parameters and conflicting combinations return 400
    for (const bad of [
      "steps?year=abc",
      "steps?year=1800",
      "steps?year=2026&from=2026-01-01",
      "steps?year=2026&to=2026-12-31",
      "steps?year=2026&days=7",
      "steps?year=2026&grain=15m",
    ]) {
      expect((await app.request(`${path}/${bad}`)).status, bad).toBe(400);
    }
  });
});
