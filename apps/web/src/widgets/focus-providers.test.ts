import type { DeviceOverviewSchema } from "@rufi/contracts/devices";
import type { FollowUpNeed, Overview, Today } from "@rufi/contracts/record";
import { describe, expect, it } from "vitest";
import { type FocusData, focusProviders } from "./focus-providers.ts";

type Devices = typeof DeviceOverviewSchema.Type;
type Dose = Today["doses"][number];
type Value = number | null;

// A Wednesday.
const DAY = "2026-10-14";
const NOW = new Date(2026, 9, 14, 9, 30);

/** An overview with these weeks, each ending on DAY. */
const devices = (weeks: Record<string, Value[]>): Devices => ({
  reportingZone: "Europe/Berlin",
  today: DAY,
  lastSyncAt: null,
  sources: [],
  recentWorkouts: [],
  metrics: Object.entries(weeks).map(([key, values]) => ({
    key: key as Devices["metrics"][number]["key"],
    kind: "summary",
    unit: null,
    supports15m: false,
    latest: null,
    days: values.map((value, at) => ({
      date: `2026-10-${String(8 + at).padStart(2, "0")}`,
      value,
    })),
  })),
});
const dose = (
  id: string,
  at: string,
  state?: "taken" | "skipped",
  past = false,
  amount?: string,
): Dose => ({
  at,
  past,
  medicine: {
    kind: "medicine_use",
    id,
    name: "Metformin",
    status: "current",
    remind: false,
    ...(id === "med-1" && { strength: "500 mg" }),
    ...(amount !== undefined && { amount }),
  },
  ...(state && {
    logged: { state, loggedAt: "2026-10-14T06:00:00Z", by: "mac" },
  }),
});
const today = (...doses: Dose[]): Today => ({
  day: DAY,
  zone: "Europe/Berlin",
  upcoming: false,
  doses,
});
const overview = (...followUps: FollowUpNeed[]): Overview => ({
  person: "asha",
  needsYou: { documents: [], followUps },
  tiles: [],
  recent: [],
  openFollowUps: followUps.length,
});
const need = (
  title: string,
  date: string,
  state: FollowUpNeed["state"] = "coming_up",
): FollowUpNeed => ({
  state,
  followUp: {
    kind: "follow_up",
    id: title,
    title,
    status: "open",
    due: { date, words: date },
  },
});
const read = (data: Partial<FocusData>) =>
  focusProviders({
    now: NOW,
    today: undefined,
    overview: undefined,
    devices: undefined,
    ...data,
  });

describe("signals", () => {
  it("gives the week, its average, the difference and the weekday letters", () => {
    const { "signals.today": signals } = read({
      devices: devices({
        steps: [6000, 6000, 6000, 6000, 6000, 6000, 9000],
        sleep: [420, 420, 420, 420, 420, 420, 455],
        resting_heart_rate: [60, 60, 60, 60, 60, 60, 53],
        hrv_sdnn: [40, 40, 40, 40, 40, 40, 40],
      }),
    });
    expect(signals).toMatchObject({
      steps: 9000,
      stepsWeek: [6000, 6000, 6000, 6000, 6000, 6000, 9000],
      stepsDeltaText: "+40%",
      stepsNote: "+40%",
      stepsDay: null,
      sleepMinutes: 455,
      sleepText: "7h 35m",
      sleepAvgText: "7h 05m",
      sleepDeltaText: "+30m",
      restingHr: 53,
      restingHrAvg: 59,
      restingHrDeltaText: "-6 bpm",
      hrvDeltaText: "0 ms",
      hasEarlier: false,
      weekday0: "T",
      weekday5: "T",
      weekday6: "W",
    });
  });

  it("leaves out what isn't recorded, and never makes it a zero", () => {
    const { "signals.today": signals } = read({
      devices: devices({ steps: [null, null, null, null, null, null, 0] }),
    });
    expect(signals).toMatchObject({
      steps: 0,
      stepsWeek: [null, null, null, null, null, null, 0],
      // One reading has nothing to differ from.
      stepsDeltaText: null,
      sleepMinutes: null,
      sleepText: null,
      sleepAvgText: null,
      sleepWeek: [null, null, null, null, null, null, null],
      restingHr: null,
      restingHrDay: null,
      hrvAvg: null,
    });
    expect(read({})).toEqual({});
    expect(read({ today: today() })).not.toHaveProperty(["signals.today"]);
  });

  it("names the day of an earlier reading, which HRV alone doesn't make earlier", () => {
    const week = [50, 50, 50, 50, 50, 60, null];
    const { "signals.today": hrv } = read({
      devices: devices({ hrv_sdnn: week }),
    });
    expect(hrv).toMatchObject({
      hrv: 60,
      hrvDay: "Tue",
      hrvNote: "Tue",
      hasEarlier: false,
    });
    const { "signals.today": heart } = read({
      devices: devices({ resting_heart_rate: week }),
    });
    expect(heart).toMatchObject({ restingHrDay: "Tue", hasEarlier: true });
  });
});

describe("doses", () => {
  it("keeps each dose as it is named, with its state now", () => {
    const { "doses.today": doses } = read({
      today: today(
        dose("med-1", "08:00", "taken", true),
        dose("med-2", "08:00", "skipped", true),
        dose("med-1", "13:00", undefined, true),
        dose("med-1", "20:00"),
      ),
      pending: [
        "med-1@2026-10-14T13:00",
        // Yesterday's, at a time today has too.
        "med-1@2026-10-13T20:00",
      ],
    });
    expect(doses).toMatchObject({
      day: DAY,
      takenCount: 1,
      skippedCount: 1,
      pendingCount: 1,
      remainingCount: 1,
      totalCount: 4,
      allDone: false,
      nextIndex: 3,
      items: [
        {
          id: "med-1@08:00",
          medicineId: "med-1",
          doseAt: "2026-10-14T08:00",
          time: "08:00",
          name: "Metformin",
          strength: "500 mg",
          state: "taken",
          past: true,
        },
        { id: "med-2@08:00", strength: null, state: "skipped" },
        { id: "med-1@13:00", state: "pending", past: true },
        { id: "med-1@20:00", state: "open", past: false },
      ],
    });
  });

  it("keeps the amount two doses of one medicine and strength differ in", () => {
    const { "doses.today": doses } = read({
      today: today(
        dose("med-1", "08:00", undefined, false, "1 tablet"),
        dose("med-1b", "20:00", undefined, false, "2 tablets"),
        dose("med-1", "22:00"),
      ),
    });
    expect(doses).toMatchObject({
      items: [
        { time: "08:00", amount: "1 tablet" },
        { time: "20:00", amount: "2 tablets" },
        { time: "22:00", amount: null },
      ],
    });
  });

  it("keeps the row of the dose just pressed, then moves to the first left", () => {
    const day = today(
      dose("med-1", "08:00", "taken"),
      dose("med-1", "13:00", "taken"),
      dose("med-1", "20:00"),
    );
    expect(read({ today: day, held: "med-1@2026-10-14T13:00" })).toMatchObject({
      "doses.today": { held: true, nextIndex: 1 },
    });
    // None pressed, or one at that time the day before.
    for (const held of [undefined, "med-1@2026-10-13T13:00"]) {
      expect(read({ today: day, held })).toMatchObject({
        "doses.today": { held: false, nextIndex: 2 },
      });
    }
  });

  it("is done once every dose is taken or skipped, and not when there is none", () => {
    expect(
      read({
        today: today(
          dose("med-1", "08:00", "taken"),
          dose("med-1", "20:00", "skipped"),
        ),
      }),
    ).toMatchObject({ "doses.today": { allDone: true } });
    expect(read({ today: today() })).toMatchObject({
      "doses.today": { hasDoses: false, allDone: false },
    });
  });
});

describe("coming up", () => {
  const next = (...followUps: FollowUpNeed[]) =>
    read({ today: today(), overview: overview(...followUps) })["comingUp.next"];

  it("includes a planned visit before a later follow-up", () => {
    const data = overview(need("Eye test", "2026-10-20"));
    expect(
      read({
        today: today(),
        overview: {
          ...data,
          needsYou: {
            ...data.needsYou,
            visits: [
              {
                kind: "visit",
                id: "v1",
                status: "planned",
                setting: "clinic",
                doctor: "Dr Iyer",
                date: { date: "2026-10-15T10:30" },
              },
            ],
          },
        },
      })["comingUp.next"],
    ).toEqual({
      hasNext: true,
      title: "Dr Iyer",
      dueLabel: "Due tomorrow at 10:30",
    });
  });
  it("skips what is due already, then takes the first one ahead", () => {
    expect(
      next(
        need("Lab recheck", "2026-10-01", "overdue"),
        need("Refill", "2026-10-14", "due"),
        need("Dental checkup", "2026-10-15"),
        need("Eye test", "2026-10-20"),
      ),
    ).toEqual({
      hasNext: true,
      title: "Dental checkup",
      dueLabel: "Due tomorrow",
    });
  });

  it("says today once its day has come, and drops one whose day has passed", () => {
    expect(
      next(need("Passed", "2026-10-13"), need("Dental checkup", DAY)),
    ).toMatchObject({ title: "Dental checkup", dueLabel: "Due today" });
    expect(next(need("Passed", "2026-10-13"))).toEqual({ hasNext: false });
    // A month alone stays as rough as it was said.
    expect(next(need("Eye test", "2026-11"))).toMatchObject({
      dueLabel: "Due Nov 2026",
    });
  });
});
