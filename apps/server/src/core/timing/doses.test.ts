// Medicine dose calendar math (docs/adr/0031): course start/until boundaries
// and RRULE expansion / rejection.
import { describe, expect, it } from "vitest";
import { dosesOn, latestDose, laterDose, type Timing } from "./doses.ts";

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
      "every day",
    ]) {
      expect(november({ ...amoxicillin, days })).toEqual([]);
    }
  });
});
