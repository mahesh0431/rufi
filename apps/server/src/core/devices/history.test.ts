// Read-only health history endpoint & query: daily summaries, sleep episodes,
// workouts, date-range validation, empty state, and strict cross-person isolation.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HealthHistory } from "@rufi/contracts/devices";
import { Schema } from "effect";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { transcripts as openTranscripts } from "../chat/transcript.ts";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { HttpError, type App } from "../../server/http.ts";
import { personRoutes } from "../../server/person-routes.ts";
import { devices } from "./devices.ts";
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
      drafts: {} as never,
      chat: { queue: { subscribe: noopSub } } as never,
      overview: () => Promise.resolve({} as never),
      healthHistory: (personId, range) =>
        readHealthHistory(store, personId, { ...range, now: now() }),
      record: {} as never,
      profile: {} as never,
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
    expect(ashaHistory).toEqual({
      from: "2026-10-01",
      to: "2026-10-05",
      reportingZone: "Asia/Kolkata",
      hasSource: true,
      lastSyncAt: clock,
      days: [
        {
          date: "2026-10-02",
          steps: 8420,
          activeEnergyKcal: 460,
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
    expect(raviHistory.days).toEqual([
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
