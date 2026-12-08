// Device data (ADR 0023): person-from-source scope, intake idempotency and
// refusals, atomic batch conversion, arrival-order failure isolation,
// upsert/deletion/unit/series conversion, and safe retention cleanup.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import {
  devices,
  MAX_BATCH_BYTES,
  type Devices,
  type Step,
} from "./devices.ts";

const T0 = "2026-10-22T07:00:00.000Z";
let clock = T0;
const now = () => clock;
const later = (ms: number) => {
  clock = new Date(Date.parse(clock) + ms).toISOString();
};
const DAY = 24 * 60 * 60 * 1000;

let store: Store;
let device: Devices;
let phone: string;
let watch: string;
let ravi: string;

beforeEach(async () => {
  clock = T0;
  const home = await mkdtemp(join(tmpdir(), "rufi-devices-"));
  store = openWritable(databasePath(home));
  store.db.exec(
    "INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional'), ('ravi', 'Ravi Fictional')",
  );
  device = devices(store, now);
  phone = await sourceFor("asha", "Asha's iPhone");
  watch = await sourceFor("asha", "Asha's iPad");
  ravi = await sourceFor("ravi", "Ravi's iPhone");
  return () => {
    store.close();
  };
});

async function sourceFor(personId: string, name: string) {
  const made = await device.addSource({
    name,
    system: "apple_health",
    personId,
  });
  if (!("source" in made)) throw new Error("no source");
  return made.source.id;
}

const resting = (
  id: string,
  day: string,
  value: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  type: "HKQuantityTypeIdentifierRestingHeartRate",
  value,
  unit: "count/min",
  start: `${day}T00:00:00+05:30`,
  end: `${day}T23:59:59+05:30`,
  utc_offset: 330,
  time_zone: "Asia/Kolkata",
  device: "Apple Watch",
  ...extra,
});

const page = (batch: string, values: unknown[], deleted: unknown[] = []) =>
  new TextEncoder().encode(JSON.stringify({ batch, values, deleted }));

async function convertAll(): Promise<Step[]> {
  const steps: Step[] = [];
  for (;;) {
    const step = await device.convertNext();
    if ("idle" in step) return steps;
    steps.push(step);
  }
}

const rows = (query: string, ...args: (string | number)[]) =>
  store.db.prepare(query).all(...args) as Record<string, unknown>[];

const batchRow = (id: string) =>
  rows("SELECT * FROM device_batches WHERE id = ?", id)[0] as Record<
    string,
    unknown
  >;

const valuesOf = () =>
  rows(
    "SELECT external_id, value, start_at, removed_at, batch_id, source_id FROM device_values ORDER BY external_id",
  );

const got = async (sourceId: string, bytes: Uint8Array) => {
  const receipt = await device.receive(sourceId, bytes);
  if (receipt.answer !== "got_it")
    throw new Error(`not got: ${JSON.stringify(receipt)}`);
  return receipt.batch;
};

describe("device data", () => {
  it("binds person from source (multi-person requires explicit personId; same external_id isolated per person)", async () => {
    expect(
      await device.addSource({ name: "A phone", system: "apple_health" }),
    ).toHaveProperty("needsPerson");
    expect(
      await device.addSource({
        name: "A phone",
        system: "apple_health",
        personId: "nobody",
      }),
    ).toHaveProperty("needsPerson");

    await got(phone, page("p-1", [resting("v-1", "2026-10-20", 54)]));
    await got(ravi, page("p-1", [resting("v-1", "2026-10-20", 70)]));
    await convertAll();
    expect(
      rows("SELECT person_id, value FROM device_values ORDER BY person_id"),
    ).toEqual([
      { person_id: "asha", value: 54 },
      { person_id: "ravi", value: 70 },
    ]);
  });

  it("receives idempotently and refuses reused batch_id with different bytes, oversized batches, and unknown sources", async () => {
    const bytes = page("p-1", [resting("v-1", "2026-10-20", 54)]);
    const first = await got(phone, bytes);
    expect(new Uint8Array(gunzipSync(batchRow(first).body as Uint8Array))).toEqual(
      bytes,
    );
    expect(await device.receive(phone, bytes)).toEqual({
      answer: "already_got",
      batch: first,
    });
    expect(await device.receive(watch, bytes)).toMatchObject({
      answer: "got_it",
    });

    expect(
      await device.receive(phone, page("p-1", [resting("v-1", "2026-10-20", 55)])),
    ).toEqual({ answer: "refused", problems: ["batch_id_reused"] });
    expect(
      await device.receive(phone, new Uint8Array(MAX_BATCH_BYTES + 1).fill(32)),
    ).toEqual({ answer: "refused", problems: ["too_big"] });
    expect(
      await device.receive("no-such-source", page("p-1", [])),
    ).toEqual({ answer: "refused", problems: ["no_such_source"] });
  });

  it("rolls back a batch conversion atomically on mid-batch error", async () => {
    store.db.exec(
      "CREATE TRIGGER boom BEFORE INSERT ON device_values WHEN NEW.external_id = 'v-2' BEGIN SELECT RAISE(ABORT, 'test failure'); END",
    );
    const batch = await got(
      phone,
      page("p-1", [
        resting("v-1", "2026-10-20", 54),
        resting("v-2", "2026-10-21", 56),
      ]),
    );
    expect(await device.convertNext()).toEqual({
      failed: batch,
      reason: "error:1811",
    });
    expect(valuesOf()).toEqual([]);
    expect(batchRow(batch)).toMatchObject({
      status: "failed",
      tries: 1,
      done_at: null,
    });
  });

  it("converts in arrival order per person+system: failure blocks only its group", async () => {
    store.db.exec(
      "CREATE TRIGGER boom BEFORE INSERT ON device_values WHEN NEW.external_id = 'v-bad' BEGIN SELECT RAISE(ABORT, 'test failure'); END",
    );
    const stuck = await got(
      phone,
      page("p-1", [resting("v-bad", "2026-10-20", 54)]),
    );
    const behind = await got(watch, page("p-2", [], [{ id: "v-bad" }]));
    const other = await got(
      ravi,
      page("p-3", [resting("v-r", "2026-10-20", 70)]),
    );

    expect(await convertAll()).toEqual([
      { failed: stuck, reason: "error:1811" },
      { done: other },
    ]);
    expect(batchRow(behind)).toMatchObject({ status: "waiting" });

    store.db.exec("DROP TRIGGER boom");
    await device.retryFailedNow();
    expect(await convertAll()).toEqual([{ done: stuck }, { done: behind }]);
    expect(valuesOf()).toMatchObject([
      { external_id: "v-bad", removed_at: clock },
      { external_id: "v-r", removed_at: null },
    ]);
  });

  it("handles upsert, deletions-after-values, removed-stays-removed, bad-unit skips, and iPhone batch series/timezones", async () => {
    await got(
      phone,
      page("p-1", [
        resting("v-1", "2026-10-20", 54),
        resting("v-2", "2026-10-21", 56),
        resting("v-bad-unit", "2026-10-21", 99, { unit: "count/s" }),
      ]),
    );
    await got(
      phone,
      page(
        "p-2",
        [resting("v-2", "2026-10-21", 57)],
        [{ id: "v-1" }],
      ),
    );
    await got(watch, page("p-3", [resting("v-1", "2026-10-20", 54)]));

    // Also verify the iPhone golden batch contract (series, missing TZ, deletion).
    const phoneBatch = await readFile(
      join(
        import.meta.dirname,
        "../../../tests/fixtures/device/phone-batch.json",
      ),
    );
    await got(phone, phoneBatch);
    await convertAll();

    const byId = new Map(
      rows("SELECT * FROM device_values").map((row) => [
        String(row.external_id),
        row,
      ]),
    );
    // v-1 stays removed even when re-sent; v-2 updated; v-bad-unit skipped.
    expect(byId.get("v-1")?.removed_at).toBe(T0);
    expect(byId.get("v-2")?.value).toBe(57);
    expect(byId.has("v-bad-unit")).toBe(false);
    // Golden phone-batch values: missing timezone stays null; workout series preserved.
    expect(byId.get("A5E1C0DE-0002-4000-8000-000000000002")).toMatchObject({
      value: 71.5,
      utc_offset: null,
      time_zone: null,
    });
    expect(byId.get("A5E1C0DE-0003-4000-8000-000000000003")).toMatchObject({
      value: 120,
      utc_offset: 330,
      time_zone: "Asia/Kolkata",
      context: '{"HKMetadataKeyHeartRateMotionContext":2}',
    });
    expect(
      JSON.parse(
        String(byId.get("A5E1C0DE-0003-4000-8000-000000000003")?.series),
      ),
    ).toHaveLength(3);
  });

  it("retention cleanUp deletes expired values and clean done batches while keeping skipped, waiting, and failed batches", async () => {
    const plain = await got(
      phone,
      page("p-1", [
        resting("v-old", "2026-08-01", 50),
        resting("v-new", "2026-10-20", 54),
      ]),
    );
    const withSkip = await got(
      phone,
      page("p-2", [resting("v-skip", "2026-10-20", 54, { unit: "bpm" })]),
    );
    await convertAll();

    await device.setKeep("30d");
    expect(await device.cleanUp()).toEqual({ values: 1, batches: 0 });
    expect(valuesOf().map((row) => row.external_id)).toEqual(["v-new"]);

    later(30 * DAY + 1);
    store.db.exec(
      "CREATE TRIGGER boom BEFORE INSERT ON device_values BEGIN SELECT RAISE(ABORT, 'test failure'); END",
    );
    const failed = await got(
      ravi,
      page("p-4", [resting("v-r", "2026-10-20", 70)]),
    );
    await convertAll();
    const waiting = await got(phone, page("p-5", []));

    expect(await device.cleanUp()).toEqual({ values: 1, batches: 1 });
    expect(
      rows("SELECT id FROM device_batches ORDER BY seq").map((row) => row.id),
    ).toEqual([withSkip, failed, waiting]);
    expect(rows("SELECT id FROM device_batches WHERE id = ?", plain)).toEqual(
      [],
    );
  });
});
