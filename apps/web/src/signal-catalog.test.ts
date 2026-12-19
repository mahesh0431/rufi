import { describe, expect, it } from "vitest";
import {
  formatReadingContext,
  formatSignalNumber,
  localClockTime,
  localDatePart,
  localUtcOffset,
} from "./signal-catalog.ts";

describe("signal-catalog formatting", () => {
  it("labels high and low heart rate alerts once as thresholds with and without a value", () => {
    expect(formatSignalNumber("high_heart_rate_alert", 120)).toEqual({
      value: "> 120",
      unit: "bpm threshold",
    });
    expect(formatSignalNumber("low_heart_rate_alert", 45)).toEqual({
      value: "< 45",
      unit: "bpm threshold",
    });
    expect(
      formatSignalNumber(
        "high_heart_rate_alert",
        null,
        null,
        "high_heart_rate",
      ),
    ).toEqual({ value: "High heart rate" });
    expect(formatSignalNumber("low_heart_rate_alert", null)).toEqual({
      value: "Low heart rate",
    });
    expect(
      formatReadingContext("high_heart_rate_alert", {
        id: "hr-1",
        startedAt: "2026-11-01T17:30:00+05:30",
        endedAt: "2026-11-01T17:30:00+05:30",
        tzOffsetMin: 330,
        sourceId: "s1",
        producer: "Apple Watch",
        producerId: "com.apple.watch",
        device: null,
        details: null,
        value: 120,
        value2: null,
        label: "high_heart_rate",
      }),
    ).toEqual([]);
  });

  it("extracts date, clock, and UTC offset from the same timestamp for travel and fall-back DST", () => {
    const travel = "2026-11-01T17:30:00+05:30";
    expect(localDatePart(travel)).toBe("2026-11-01");
    expect(localClockTime(travel)).toBe("17:30");
    expect(localUtcOffset(travel)).toBe("+05:30");
    expect(
      Date.parse(
        `${localDatePart(travel)}T${localClockTime(travel)}:00${localUtcOffset(travel)}`,
      ),
    ).toBe(Date.parse("2026-11-01T12:00:00.000Z"));

    const first = "2026-11-01T01:15:00-04:00";
    const second = "2026-11-01T01:15:00-05:00";
    expect(localUtcOffset(first)).toBe("-04:00");
    expect(localUtcOffset(second)).toBe("-05:00");
    expect(Date.parse(second) - Date.parse(first)).toBe(3_600_000);
    expect(localUtcOffset("2026-11-01T12:00:00Z")).toBe("+00:00");
  });
});
