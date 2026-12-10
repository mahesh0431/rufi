// Device data v2 (ADR 0039): atomic sync across summaries, readings, and
// workouts; reporting_zone first-sync persistence; empty-read safety guard;
// explicit deletions and manual clear; strict all-or-nothing validation;
// revoked pairing rejection; and retention preview/cleanUp.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { devices, MAX_SYNC_ENTRIES } from "./devices.ts";

let store: Store;
let clock: string;

const DAY_0 = Date.parse("2026-10-01T18:30:00.000Z"); // 2026-10-02 00:00 IST
const DAY_1 = Date.parse("2026-10-02T18:30:00.000Z"); // 2026-10-03 00:00 IST
const DAY_2 = Date.parse("2026-10-03T18:30:00.000Z"); // 2026-10-04 00:00 IST
const SLOT_0 = Date.parse("2026-10-02T09:00:00.000Z"); // 14:30 IST (15m aligned)
const SLOT_1 = SLOT_0 + 900_000;

beforeEach(async () => {
  const home = await mkdtemp(join(tmpdir(), "rufi-devices-"));
  store = openWritable(databasePath(home));
  clock = "2026-10-10T10:00:00.000Z";
  store.db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional'), ('ravi', 'Ravi Fictional');
    INSERT INTO paired_apps (id, person_id, kind, name, key_sha256, paired_at)
      VALUES ('app-asha', 'asha', 'iphone', 'Asha''s iPhone', 'hash-asha', '2026-10-01T00:00:00.000Z');
  `);
});

afterEach(() => {
  store.close();
});

const open = () => devices(store, () => clock);

function sampleSync(overrides: Record<string, unknown> = {}) {
  return {
    syncId: "sync-1",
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
            sum: 9105,
          },
        ],
        historyFrom: "2026-10-02",
        backfillDone: true,
      },
      {
        metric: "heart_rate",
        grain: "15m",
        rangeStartMs: SLOT_0,
        rangeEndMs: SLOT_1,
        rows: [
          {
            startMs: SLOT_0,
            endMs: SLOT_1,
            avg: 74,
            min: 62,
            max: 91,
            sampleCount: 18,
          },
        ],
      },
    ],
    readings: [
      {
        metric: "sleep",
        upsert: [
          {
            externalId: "slp-1",
            startMs: DAY_0,
            endMs: DAY_0 + 3_600_000,
            utcOffset: 330,
            timeZone: "Asia/Kolkata",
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
            externalId: "bp-1",
            startMs: SLOT_0,
            endMs: SLOT_0,
            value: 124,
            value2: 80,
            producerId: "com.omron",
            producerName: "Omron",
          },
        ],
        delete: [],
      },
    ],
    workouts: {
      upsert: [
        {
          externalId: "wk-1",
          activity: "running",
          startMs: SLOT_0,
          endMs: SLOT_0 + 1_920_000,
          durationS: 1920,
          distanceM: 5100,
          activeEnergyKcal: 340,
          avgHr: 142,
          maxHr: 168,
          indoor: false,
          producerId: "com.apple.watch",
          producerName: "Apple Watch",
        },
      ],
      delete: [],
    },
    ...overrides,
  };
}

describe("device data v2", () => {
  it("syncs summaries, readings, and workouts atomically, stays idempotent on retry, and keeps first reporting_zone", async () => {
    const data = open();

    const first = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      sampleSync(),
    );
    expect(first).toEqual({
      status: "ok",
      answer: {
        ok: true,
        syncedAt: clock,
        counts: { summaries: 3, readings: 2, workouts: 1, deleted: 0 },
        guarded: [],
      },
    });

    // Retrying with a different travel timezone doesn't duplicate rows or shift reporting_zone.
    clock = "2026-10-10T10:05:00.000Z";
    const retry = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      sampleSync({ reportingZone: "Asia/Tokyo" }),
    );
    expect(retry.status).toBe("ok");

    const listed = await data.sources();
    expect(listed).toEqual([
      expect.objectContaining({
        person: { id: "asha", name: "Asha Fictional" },
        summaries: 3,
        readings: 2,
        workouts: 1,
        lastSyncAt: "2026-10-10T10:05:00.000Z",
        reportingZone: "Asia/Kolkata",
        guardedMetrics: [],
      }),
    ]);

    // Explicit deletion tombstones remove matching readings and workouts cleanly.
    const del = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-del",
        policyVersion: 1,
        readings: [{ metric: "blood_pressure", upsert: [], delete: ["bp-1"] }],
        workouts: { upsert: [], delete: ["wk-1"] },
      },
    );
    expect(del).toEqual({
      status: "ok",
      answer: {
        ok: true,
        syncedAt: "2026-10-10T10:05:00.000Z",
        counts: { summaries: 0, readings: 0, workouts: 0, deleted: 2 },
        guarded: [],
      },
    });
    const after = await data.sources();
    expect(after[0]).toMatchObject({ summaries: 3, readings: 1, workouts: 0 });
  });

  it("guards against empty summary reads erasing existing history, while allowing non-empty replacement and manual clear", async () => {
    const data = open();
    const initial = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      sampleSync(),
    );
    expect(initial.status).toBe("ok");

    // Empty read (e.g. HealthKit read permission switched off) MUST preserve rows and flag empty_guarded.
    const emptyRead = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-empty",
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [],
            reset: true, // even reset: true with 0 rows never wipes history
          },
        ],
      },
    );
    expect(emptyRead).toEqual({
      status: "ok",
      answer: {
        ok: true,
        syncedAt: clock,
        counts: { summaries: 0, readings: 0, workouts: 0, deleted: 0 },
        guarded: ["steps"],
      },
    });

    const guardedSources = await data.sources();
    expect(guardedSources[0]).toMatchObject({
      summaries: 3,
      guardedMetrics: ["steps"],
    });

    // A non-empty slice for the window replaces deleted days cleanly and clears the guard flag.
    const recovered = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-recover",
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [
              {
                startMs: DAY_1,
                endMs: DAY_2,
                localDate: "2026-10-03",
                utcOffset: 330,
                sum: 9200,
              },
            ],
          },
        ],
      },
    );
    expect(recovered).toEqual({
      status: "ok",
      answer: {
        ok: true,
        syncedAt: clock,
        counts: { summaries: 1, readings: 0, workouts: 0, deleted: 0 },
        guarded: [],
      },
    });
    const afterRecover = await data.sources();
    expect(afterRecover[0]).toMatchObject({
      summaries: 2, // 1 remaining day of steps + 1 15m HR bucket
      guardedMetrics: [],
    });

    // Explicit manual clear removes all synced rows and resets lastSyncAt & reportingZone.
    const sourceId = afterRecover[0]?.id ?? "";
    expect(await data.clearSource(sourceId)).toBe(true);
    expect(await data.clearSource("no-such-source")).toBe(false);
    const cleared = await data.sources();
    expect(cleared[0]).toMatchObject({
      summaries: 0,
      readings: 0,
      workouts: 0,
      lastSyncAt: null,
      reportingZone: null,
      guardedMetrics: [],
    });
  });

  it("refuses invalid payloads atomically with zero writes, and rejects revoked paired apps", async () => {
    const data = open();

    // Excess property (attempting to smuggle personId), daily-only metric at 15m,
    // unaligned 15m bucket, incomplete blood pressure, invalid sleep stage, >5000 entries.
    const invalidCases = [
      sampleSync({ personId: "ravi" }),
      {
        syncId: "s-bad-grain",
        policyVersion: 1,
        summaries: [
          {
            metric: "resting_heart_rate",
            grain: "15m",
            rangeStartMs: SLOT_0,
            rangeEndMs: SLOT_1,
            rows: [{ startMs: SLOT_0, endMs: SLOT_1, avg: 58 }],
          },
        ],
      },
      {
        syncId: "s-bad-15m",
        policyVersion: 1,
        summaries: [
          {
            metric: "heart_rate",
            grain: "15m",
            rangeStartMs: SLOT_0,
            rangeEndMs: SLOT_1 + 1_000,
            rows: [{ startMs: SLOT_0 + 1_000, endMs: SLOT_1 + 1_000, avg: 70 }],
          },
        ],
      },
      {
        syncId: "s-bad-bp",
        policyVersion: 1,
        readings: [
          {
            metric: "blood_pressure",
            upsert: [
              {
                externalId: "bp-bad",
                startMs: SLOT_0,
                endMs: SLOT_0,
                value: 120,
                producerId: "p",
                producerName: "P",
              },
            ],
            delete: [],
          },
        ],
      },
      {
        syncId: "s-bad-sleep",
        policyVersion: 1,
        readings: [
          {
            metric: "sleep",
            upsert: [
              {
                externalId: "slp-bad",
                startMs: SLOT_0,
                endMs: SLOT_1,
                label: "nap",
                producerId: "p",
                producerName: "P",
              },
            ],
            delete: [],
          },
        ],
      },
      {
        syncId: "s-too-many",
        policyVersion: 1,
        readings: [
          {
            metric: "weight",
            upsert: [],
            delete: Array.from(
              { length: MAX_SYNC_ENTRIES + 1 },
              (_, i) => `id-${String(i)}`,
            ),
          },
        ],
      },
    ];

    for (const payload of invalidCases) {
      const result = await data.syncApp(
        { id: "app-asha", personId: "asha" },
        payload,
      );
      expect(result.status).toBe("invalid");
    }
    expect(await data.sources()).toEqual([]);

    // Revoked paired app must be refused inside the transaction.
    store.db.exec(
      "UPDATE paired_apps SET revoked_at = '2026-10-10T09:00:00.000Z' WHERE id = 'app-asha'",
    );
    const revoked = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      sampleSync(),
    );
    expect(revoked).toEqual({ status: "unpaired" });
    expect(await data.sources()).toEqual([]);
  });

  it("previews and cleans up summaries, readings, and workouts older than Keep values", async () => {
    const data = open();
    const oldStart = Date.parse("2026-07-01T18:30:00.000Z"); // > 30d old
    const oldEnd = oldStart + 86_400_000;
    const recentStart = Date.parse("2026-10-08T18:30:00.000Z"); // within 30d
    const recentEnd = recentStart + 86_400_000;

    const synced = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-ret",
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: oldStart,
            rangeEndMs: recentEnd,
            rows: [
              {
                startMs: oldStart,
                endMs: oldEnd,
                localDate: "2026-07-02",
                utcOffset: 330,
                sum: 5000,
              },
              {
                startMs: recentStart,
                endMs: recentEnd,
                localDate: "2026-10-09",
                utcOffset: 330,
                sum: 8000,
              },
            ],
          },
        ],
        readings: [
          {
            metric: "weight",
            upsert: [
              {
                externalId: "w-old",
                startMs: oldStart,
                endMs: oldStart,
                value: 70,
                producerId: "p",
                producerName: "Scale",
              },
              {
                externalId: "w-new",
                startMs: recentStart,
                endMs: recentStart,
                value: 69,
                producerId: "p",
                producerName: "Scale",
              },
            ],
            delete: [],
          },
        ],
        workouts: {
          upsert: [
            {
              externalId: "wk-old",
              activity: "walking",
              startMs: oldStart,
              endMs: oldStart + 1800_000,
              durationS: 1800,
              producerId: "p",
              producerName: "Watch",
            },
          ],
          delete: [],
        },
      },
    );
    expect(synced.status).toBe("ok");

    const preview = await data.preview("30d");
    expect(preview.values).toBe(3); // 1 old summary + 1 old reading + 1 old workout
    expect(preview.before).toBe("2026-09-10T10:00:00.000Z");

    await data.setKeep("30d");
    expect(await data.cleanUp()).toEqual({ values: 3 });
    expect((await data.sources())[0]).toMatchObject({
      summaries: 1,
      readings: 1,
      workouts: 0,
    });
  });

  it("preserves older history on partial reset pages and ignores empty-guarded reset metadata", async () => {
    const data = open();
    const DAY_3 = Date.parse("2026-10-04T18:30:00.000Z"); // 2026-10-05 00:00 IST

    expect(
      (await data.syncApp({ id: "app-asha", personId: "asha" }, sampleSync()))
        .status,
    ).toBe("ok");

    // Empty-guarded reset must not clobber reporting_zone, history_from, backfill_done, or generation.
    const emptyReset = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-empty-reset",
        reportingZone: "Asia/Tokyo",
        policyVersion: 1,
        generation: 2,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: DAY_0,
            rangeEndMs: DAY_2,
            rows: [],
            historyFrom: "2026-10-03",
            backfillDone: false,
            reset: true,
          },
        ],
      },
    );
    expect(emptyReset.status).toBe("ok");
    expect((await data.sources())[0]?.reportingZone).toBe("Asia/Kolkata");
    const syncAfterEmpty = store.db
      .prepare(
        "SELECT history_from, backfill_done, generation, last_status FROM device_sync WHERE metric = 'steps'",
      )
      .get() as {
      history_from: string;
      backfill_done: number;
      generation: number;
      last_status: string;
    };
    expect(syncAfterEmpty).toEqual({
      history_from: "2026-10-02",
      backfill_done: 1,
      generation: 1,
      last_status: "empty_guarded",
    });

    // Subsequent empty read on a non-overlapping range keeps `empty_guarded` sticky until real data arrives.
    const laterEmpty = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-later-empty",
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: DAY_2,
            rangeEndMs: DAY_3,
            rows: [],
            backfillDone: false,
          },
        ],
      },
    );
    expect(laterEmpty.status).toBe("ok");
    const syncAfterLaterEmpty = store.db
      .prepare(
        "SELECT backfill_done, last_status FROM device_sync WHERE metric = 'steps'",
      )
      .get() as { backfill_done: number; last_status: string };
    expect(syncAfterLaterEmpty).toEqual({
      backfill_done: 1, // monotonic: does not regress 1 -> 0
      last_status: "empty_guarded", // sticky until real data arrives
    });

    // First Read History Again page scoped to newer data preserves older summaries, readings, and workouts.
    const firstResetPage = await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-reset-p1",
        reportingZone: "Asia/Kolkata",
        policyVersion: 1,
        generation: 2,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: DAY_2,
            rangeEndMs: DAY_3,
            rows: [
              {
                startMs: DAY_2,
                endMs: DAY_3,
                localDate: "2026-10-04",
                utcOffset: 330,
                sum: 7500,
              },
            ],
            historyFrom: "2026-10-04",
            backfillDone: false,
            reset: true,
          },
        ],
        readings: [
          {
            metric: "blood_pressure",
            upsert: [
              {
                externalId: "bp-2",
                startMs: DAY_2,
                endMs: DAY_2,
                value: 118,
                value2: 76,
                producerId: "com.omron",
                producerName: "Omron",
              },
            ],
            delete: [],
            reset: true,
          },
        ],
        workouts: {
          upsert: [
            {
              externalId: "wk-2",
              activity: "walking",
              startMs: DAY_2,
              endMs: DAY_2 + 1_800_000,
              durationS: 1800,
              producerId: "com.apple.watch",
              producerName: "Apple Watch",
            },
          ],
          delete: [],
          reset: true,
        },
      },
    );
    expect(firstResetPage.status).toBe("ok");

    // Older rows outside the first reset page survived across all 3 data tables.
    expect((await data.sources())[0]).toMatchObject({
      summaries: 4, // 2 older steps days + 1 new steps day + 1 15m HR bucket
      readings: 3, // slp-1 + bp-1 + bp-2
      workouts: 2, // wk-1 + wk-2
      guardedMetrics: [], // real data cleared empty_guarded
    });
  });

  it("preserves stored summary rows before allowedFrom while still applying deletions inside the readable portion", async () => {
    const data = open();
    const DAY_3 = Date.parse("2026-10-04T18:30:00.000Z"); // 2026-10-05 00:00 IST

    // Seed 3 days of steps: 2026-10-02, 2026-10-03, 2026-10-04.
    expect(
      (
        await data.syncApp(
          { id: "app-asha", personId: "asha" },
          {
            syncId: "sync-3d",
            reportingZone: "Asia/Kolkata",
            policyVersion: 1,
            summaries: [
              {
                metric: "steps",
                grain: "day",
                rangeStartMs: DAY_0,
                rangeEndMs: DAY_3,
                rows: [
                  {
                    startMs: DAY_0,
                    endMs: DAY_1,
                    localDate: "2026-10-02",
                    utcOffset: 330,
                    sum: 8000,
                  },
                  {
                    startMs: DAY_1,
                    endMs: DAY_2,
                    localDate: "2026-10-03",
                    utcOffset: 330,
                    sum: 9000,
                  },
                  {
                    startMs: DAY_2,
                    endMs: DAY_3,
                    localDate: "2026-10-04",
                    utcOffset: 330,
                    sum: 7000,
                  },
                ],
              },
            ],
          },
        )
      ).status,
    ).toBe("ok");

    // Permission is now limited to 2026-10-03 onward; 2026-10-03 was legitimately
    // deleted on the phone, leaving only 2026-10-04 in the rolling 3-day slice.
    expect(
      (
        await data.syncApp(
          { id: "app-asha", personId: "asha" },
          {
            syncId: "sync-straddle",
            policyVersion: 1,
            summaries: [
              {
                metric: "steps",
                grain: "day",
                rangeStartMs: DAY_0,
                rangeEndMs: DAY_3,
                allowedFrom: "2026-10-03",
                rows: [
                  {
                    startMs: DAY_2,
                    endMs: DAY_3,
                    localDate: "2026-10-04",
                    utcOffset: 330,
                    sum: 7100,
                  },
                ],
              },
            ],
          },
        )
      ).status,
    ).toBe("ok");

    const remaining = store.db
      .prepare(
        "SELECT local_date, sum FROM device_summaries WHERE metric = 'steps' ORDER BY local_date",
      )
      .all() as Array<{ local_date: string; sum: number }>;
    // 2026-10-02 (before allowedFrom) survived; 2026-10-03 (readable) was deleted; 2026-10-04 updated.
    expect(remaining).toEqual([
      { local_date: "2026-10-02", sum: 8000 },
      { local_date: "2026-10-04", sum: 7100 },
    ]);

    // 15m buckets in a negative UTC offset (America/Los_Angeles, UTC-7) also
    // honor a date-only allowedFrom supplied on a sibling daily slice.
    store.db.exec(
      "UPDATE device_sources SET reporting_zone = 'America/Los_Angeles' WHERE person_id = 'asha'",
    );
    const oct2Evening = Date.parse("2026-10-03T02:00:00.000Z"); // 2026-10-02 19:00 PDT
    const oct3Morning = Date.parse("2026-10-03T15:00:00.000Z"); // 2026-10-03 08:00 PDT
    const oct3Noon = Date.parse("2026-10-03T19:00:00.000Z"); // 2026-10-03 12:00 PDT
    expect(
      (
        await data.syncApp(
          { id: "app-asha", personId: "asha" },
          {
            syncId: "sync-la-seed",
            policyVersion: 1,
            summaries: [
              {
                metric: "heart_rate",
                grain: "15m",
                rangeStartMs: oct2Evening,
                rangeEndMs: oct3Noon + 900_000,
                rows: [
                  {
                    startMs: oct2Evening,
                    endMs: oct2Evening + 900_000,
                    avg: 68,
                  },
                  {
                    startMs: oct3Morning,
                    endMs: oct3Morning + 900_000,
                    avg: 72,
                  },
                  { startMs: oct3Noon, endMs: oct3Noon + 900_000, avg: 75 },
                ],
              },
            ],
          },
        )
      ).status,
    ).toBe("ok");

    // Sibling day slice carries allowedFrom = '2026-10-03'; 15m slice omits oct3Morning.
    expect(
      (
        await data.syncApp(
          { id: "app-asha", personId: "asha" },
          {
            syncId: "sync-la-straddle",
            policyVersion: 1,
            summaries: [
              {
                metric: "heart_rate",
                grain: "15m",
                rangeStartMs: oct2Evening,
                rangeEndMs: oct3Noon + 900_000,
                rows: [
                  { startMs: oct3Noon, endMs: oct3Noon + 900_000, avg: 76 },
                ],
              },
              {
                metric: "heart_rate",
                grain: "day",
                rangeStartMs: Date.parse("2026-10-03T07:00:00.000Z"),
                rangeEndMs: Date.parse("2026-10-04T07:00:00.000Z"),
                allowedFrom: "2026-10-03",
                rows: [
                  {
                    startMs: Date.parse("2026-10-03T07:00:00.000Z"),
                    endMs: Date.parse("2026-10-04T07:00:00.000Z"),
                    localDate: "2026-10-03",
                    utcOffset: -420,
                    avg: 76,
                  },
                ],
              },
            ],
          },
        )
      ).status,
    ).toBe("ok");

    const hrBuckets = store.db
      .prepare(
        "SELECT start_ms, avg FROM device_summaries WHERE metric = 'heart_rate' AND grain = '15m' ORDER BY start_ms",
      )
      .all() as Array<{ start_ms: number; avg: number }>;
    // oct2Evening (before 2026-10-03 PDT) survived; oct3Morning (readable) was deleted; oct3Noon updated.
    expect(hrBuckets).toEqual([
      { start_ms: oct2Evening, avg: 68 },
      { start_ms: oct3Noon, avg: 76 },
    ]);
  });

  it("reports the newest non-null allowedFrom cutoff per source and clears it when lifted", async () => {
    const data = open();

    // Initially no allowedFrom restriction.
    await data.syncApp({ id: "app-asha", personId: "asha" }, sampleSync());
    expect((await data.sources())[0]?.allowedFrom).toBeNull();

    // Sync two metrics with different allowedFrom cutoffs: newest cutoff wins.
    await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-allowed-1",
        policyVersion: 1,
        readings: [
          {
            metric: "weight",
            upsert: [],
            delete: [],
            allowedFrom: "2026-09-01T00:00:00.000Z",
          },
          {
            metric: "blood_pressure",
            upsert: [],
            delete: [],
            allowedFrom: "2026-10-08T00:00:00.000Z",
          },
        ],
      },
    );
    expect((await data.sources())[0]?.allowedFrom).toBe(
      "2026-10-08T00:00:00.000Z",
    );

    // Lifting the newer restriction falls back to the remaining older cutoff.
    await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-allowed-lift-bp",
        policyVersion: 1,
        readings: [
          {
            metric: "blood_pressure",
            upsert: [],
            delete: [],
            allowedFrom: null,
          },
        ],
      },
    );
    expect((await data.sources())[0]?.allowedFrom).toBe(
      "2026-09-01T00:00:00.000Z",
    );

    // Lifting the last restriction clears allowedFrom back to null.
    await data.syncApp(
      { id: "app-asha", personId: "asha" },
      {
        syncId: "sync-allowed-lift-wt",
        policyVersion: 1,
        readings: [
          {
            metric: "weight",
            upsert: [],
            delete: [],
            allowedFrom: null,
          },
        ],
      },
    );
    expect((await data.sources())[0]?.allowedFrom).toBeNull();
  });
});
