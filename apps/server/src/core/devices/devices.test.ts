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
});
