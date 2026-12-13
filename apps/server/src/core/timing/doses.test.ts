// Medicine dose calendar math (docs/adr/0031): course start/until boundaries
// and RRULE expansion / rejection.
import { describe, expect, it } from "vitest";
import {
  daysProblem,
  daysWords,
  dosesOn,
  latestDose,
  laterDose,
  type Timing,
} from "./doses.ts";

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min);

const amoxicillin: Timing = {
  times: ["08:00", "21:00"],
  days: null,
  started: "2026-11-01T21:00",
  until: "2026-11-06T08:00",
};

const november = (timing: Timing) =>
  Array.from({ length: 30 }, (_, i) => dosesOn(timing, at(2026, 11, i + 1)))
    .flat()
    .map((dose) => dose.toLocaleString("sv"));

describe("doses", () => {
  it("expands course start/until boundaries for datetime and day-only untils", () => {
    expect(november(amoxicillin)).toEqual([
      "2026-11-01 21:00:00",
      ...["02", "03", "04", "05"].flatMap((d) => [
        `2026-11-${d} 08:00:00`,
        `2026-11-${d} 21:00:00`,
      ]),
      "2026-11-06 08:00:00",
    ]);
    const dayUntil = november({ ...amoxicillin, until: "2026-11-06" });
    expect(dayUntil).toHaveLength(11);
    expect(dayUntil.at(-1)).toBe("2026-11-06 21:00:00");
    expect(
      latestDose(amoxicillin, at(2026, 11, 1, 21), at(2026, 11, 9)),
    ).toEqual(at(2026, 11, 6, 8));
    expect(laterDose(amoxicillin, at(2026, 11, 5))).toBe(true);
    expect(laterDose(amoxicillin, at(2026, 11, 6))).toBe(false);
  });

  it("expands RRULE intervals and rejects unsupported or invalid rules", () => {
    const iron: Timing = {
      times: ["08:00"],
      days: "DTSTART;VALUE=DATE:20261101\nRRULE:FREQ=DAILY;INTERVAL=2",
      started: null,
      until: null,
    };
    expect(november(iron).slice(0, 4)).toEqual([
      "2026-11-01 08:00:00",
      "2026-11-03 08:00:00",
      "2026-11-05 08:00:00",
      "2026-11-07 08:00:00",
    ]);
    expect(dosesOn(iron, at(2026, 11, 4))).toEqual([]);

    expect(november({ ...amoxicillin, times: null })).toEqual([]);
    for (const days of [
      "FREQ=HOURLY",
      "FREQ=DAILY;BYHOUR=9",
      "FREQ=DAILY;COUNT=3",
      "FREQ=WEEKLY;BYDAY=SU;UNTIL=20261231",
      "FREQ=DAILY;INTERVAL=0",
      "FREQ=DAILY;INTERVAL=-1",
      "FREQ=MONTHLY;BYMONTHDAY=0",
      "FREQ=MONTHLY;BYMONTHDAY=32",
      "FREQ=WEEKLY;BYDAY=1SU",
      "DTSTART:20261101T080000Z\nRRULE:FREQ=DAILY",
      "DTSTART:20261101T000000Z\nRRULE:FREQ=DAILY",
      "DTSTART;VALUE=DATE:20260230\nRRULE:FREQ=DAILY",
      "FREQ=WEEKLY;BYDAY=SU;WKST=XX",
      "FREQ=DAILY;FREQ=WEEKLY",
      "DTSTART;VALUE=DATE:20260201\nRRULE:FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31",
      "every day",
    ]) {
      expect(november({ ...amoxicillin, days })).toEqual([]);
      expect(daysProblem(days)).toBeTypeOf("string");
    }

    // Valid monthly rules that skip shorter months or hit leap-year Feb 29 pass.
    expect(daysProblem("FREQ=MONTHLY;BYMONTHDAY=31")).toBeUndefined();
    expect(
      daysProblem(
        "DTSTART;VALUE=DATE:20260201\nRRULE:FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=29",
      ),
    ).toBeUndefined();
    expect(
      daysProblem("DTSTART:20261101\nRRULE:FREQ=DAILY;INTERVAL=2"),
    ).toBeUndefined();

    // WKST is standard RFC 5545 and expands + formats cleanly.
    const weeklyDays = "FREQ=WEEKLY;BYDAY=SU;WKST=MO";
    const weekly: Timing = {
      times: ["09:00"],
      days: weeklyDays,
      started: "2026-11-01",
      until: "2026-11-22",
    };
    expect(daysProblem(weeklyDays)).toBeUndefined();
    expect(daysWords(weeklyDays)).toBe("every week on Sunday");
    expect(november(weekly)).toEqual([
      "2026-11-01 09:00:00",
      "2026-11-08 09:00:00",
      "2026-11-15 09:00:00",
      "2026-11-22 09:00:00",
    ]);

    // Targeted guidance for common AI mistakes (COUNT/UNTIL, clock times).
    expect(daysProblem("FREQ=WEEKLY;BYDAY=SU;COUNT=8")).toMatch(/until/i);
    expect(daysProblem("FREQ=DAILY;BYHOUR=9")).toMatch(/times/i);
    expect(daysProblem("FREQ=DAILY;INTERVAL=0")).toMatch(/INTERVAL/i);
  });
});
