// Rufi AI and the dose log (ADR 0033): replay idempotency, person scope,
// chat-only boundary, and invalid taken_at refusal.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { transcripts, type ChatRow } from "../chat/transcript.ts";
import { doseLog, type DoseLog } from "../doses/log.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../store/database.ts";
import { turnScope } from "../../../tests/scope.ts";
import { forAgent, rufiCaller } from "./tools.ts";

const TZ = process.env["TZ"];
process.env["TZ"] = "Asia/Kolkata";
afterAll(() => {
  if (TZ === undefined) delete process.env["TZ"];
  else process.env["TZ"] = TZ;
});

const family = await readFile(
  new URL("../../../tests/fixtures/fictional-family.sql", import.meta.url),
  "utf8",
);
const TIMES = `UPDATE medicine_uses SET times = '["08:00","21:00"]', remind = 1 WHERE id = 'med-a1';
  UPDATE medicine_uses SET times = '["22:00"]' WHERE id = 'med-r1';`;
const NOW = "2026-11-04T04:30:00.000Z";

let clock: string;
let store: Store;
let reader: Store;
let doses: DoseLog;
let chat: ChatRow;

beforeEach(async () => {
  const path = databasePath(await mkdtemp(join(tmpdir(), "rufi-doses-")));
  store = openWritable(path);
  store.db.exec(family);
  store.db.exec(TIMES);
  reader = openReadOnly(path) as Store;
  clock = NOW;
  doses = doseLog(store, () => new Date(clock));
  chat = (await transcripts(store, () => clock).chat("asha")) as ChatRow;
});

async function call(name: string, input: unknown, callId = "agent-1/1/c-1") {
  const answer = await rufiCaller(
    reader,
    transcripts(store, () => clock),
    () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    doses,
  )(turnScope(chat, "t-1"))(name, input, callId);
  return JSON.parse(answer.text) as {
    ok: boolean;
    result?: Record<string, unknown>;
    error?: string;
  };
}

describe("dose tools", () => {
  it("read_doses stays within the turn's person and refuses another person's medicine", async () => {
    store.db
      .exec(`INSERT INTO dose_log (id, person_id, medicine_use_id, dose_at, state, taken_at, logged_at, received_at, logged_by) VALUES
      ('d-1', 'asha', 'med-a1', '2026-11-02T21:00', 'taken', NULL, '2026-11-02T15:32:00.000Z', '2026-11-02T15:32:01.000Z', 'app:app-m1'),
      ('d-5', 'ravi', 'med-r1', '2026-11-03T22:00', 'taken', NULL, '2026-11-03T16:31:00.000Z', '2026-11-03T16:31:00.000Z', 'mac');`);

    const read = await call("read_doses", {
      from: "2026-11-02",
      to: "2026-11-03",
    });
    expect(read.ok).toBe(true);
    expect(read.result?.["doses"]).toEqual([
      expect.objectContaining({
        medicine: "med-a1",
        dose_at: "2026-11-02T21:00",
        state: "taken",
      }),
    ]);
    expect(
      (
        await call("read_doses", {
          from: "2026-11-02",
          to: "2026-11-03",
          medicine: "med-r1",
        })
      ).ok,
    ).toBe(false);
  });

  it("log_dose replays idempotently, refuses conflicts, another person's medicine, and outside-chat calls", async () => {
    let told = 0;
    doses.subscribe("asha", () => (told += 1));
    const night = {
      medicine: "med-a1",
      dose_at: "2026-11-03T21:00",
      state: "taken",
      taken_at: "2026-11-03T21:15",
    };
    const logged = await call("log_dose", night);
    expect(logged.ok).toBe(true);

    clock = "2026-11-04T04:30:05.000Z";
    expect(await call("log_dose", night)).toEqual({
      ok: true,
      result: { ...logged.result, already: true },
    });
    expect(told).toBe(1);

    // Conflict on same callId, cross-person medicine, and taken_at on skipped all refused.
    expect(
      (
        await call("log_dose", {
          ...night,
          state: "skipped",
          taken_at: undefined,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await call(
          "log_dose",
          { medicine: "med-r1", dose_at: "2026-11-03T22:00", state: "taken" },
          "agent-1/1/c-2",
        )
      ).ok,
    ).toBe(false);
    expect(
      (await call("log_dose", { ...night, state: "skipped" }, "agent-1/1/c-3"))
        .ok,
    ).toBe(false);

    expect(
      (await doses.list("asha", "2026-11-03", "2026-11-03")).map((d) => ({
        id: d.id,
        state: d.state,
        takenAt: d.takenAt,
        by: d.by,
      })),
    ).toEqual([
      {
        id: "agent-1/1/c-1",
        state: "taken",
        takenAt: "2026-11-03T15:45:00.000Z",
        by: "rufi_ai",
      },
    ]);
    expect(await doses.list("ravi", "2026-11-03", "2026-11-03")).toEqual([]);

    // Outside Rufi's chat: refused.
    const outside = await forAgent(
      () => ({ store: reader, personId: "asha" }),
      () => undefined,
    ).call("log_dose", {
      medicine: "med-a1",
      dose_at: "2026-11-04T08:00",
      state: "taken",
    });
    expect(outside.ok).toBe(false);
  });

  it("refuses an invalid taken_at date or time, logging nothing", async () => {
    for (const [taken_at, callId] of [
      ["2026-11-31T21:15", "agent-1/1/c-4"],
      ["2026-11-02T25:15", "agent-1/1/c-5"],
    ] as const) {
      const answer = await call(
        "log_dose",
        {
          medicine: "med-a1",
          dose_at: "2026-11-02T21:00",
          state: "taken",
          taken_at,
        },
        callId,
      );
      expect(answer.ok, taken_at).toBe(false);
    }
    expect(await doses.list("asha", "2026-10-01", "2026-11-30")).toEqual([]);
  });
});
