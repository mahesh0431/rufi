import { describe, expect, it } from "vitest";
import {
  SIGNAL_CATALOG,
  recordedSections,
  formatReadingContext,
  formatSignalNumber,
  isAtLatestSignalPeriod,
  localClockTime,
  localDatePart,
  localUtcOffset,
  signalPeriodQuery,
  stepSignalPeriodAnchor,
  summarizeYearMonths,
} from "./signal-catalog.ts";

describe("signal-catalog formatting", () => {
  it("groups every recorded signal once and skips empty sections", () => {
    const keys = SIGNAL_CATALOG.map((entry) => entry.key);
    expect(
      recordedSections(new Set(keys))
        .flatMap((section) => section.keys)
        .toSorted(),
    ).toEqual(keys.toSorted());
    expect(
      recordedSections(new Set(["weight"])).map((group) => group.title),
    ).toEqual(["Body"]);
    expect(
      recordedSections(new Set(["blood_glucose"])).map((group) => group.title),
    ).toEqual(["Metabolic"]);
    expect(
      recordedSections(new Set(["blood_glucose", "body_fat"])).map(
        (group) => group.title,
      ),
    ).toEqual(["Body & Metabolic"]);
  });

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

  it("computes Day/Week/Month/Year period bounds, stepping, and year Average/Min/Max rollups", () => {
    expect(signalPeriodQuery("day", "2026-10-10", true)).toEqual({
      kind: "range",
      from: "2026-10-10",
      to: "2026-10-10",
      grain: "15m",
    });
    expect(signalPeriodQuery("day", "2026-10-10", false)).toEqual({
      kind: "range",
      from: "2026-10-10",
      to: "2026-10-10",
      grain: "day",
    });
    expect(signalPeriodQuery("week", "2026-10-10", true)).toEqual({
      kind: "range",
      from: "2026-10-04",
      to: "2026-10-10",
      grain: "day",
    });
    expect(signalPeriodQuery("month", "2024-02-15", false)).toEqual({
      kind: "range",
      from: "2024-02-01",
      to: "2024-02-29",
      grain: "day",
    });
    expect(signalPeriodQuery("year", "2026-10-10", true)).toEqual({
      kind: "year",
      year: 2026,
      from: "2026-01-01",
      to: "2026-12-31",
    });

    // Stepping backward/forward clamps cleanly to latest (null)
    expect(stepSignalPeriodAnchor("year", "2026-10-10", "2026-10-10", -1)).toBe(
      "2025-01-01",
    );
    expect(stepSignalPeriodAnchor("year", "2025-01-01", "2026-10-10", 1)).toBe(
      null,
    );
    expect(isAtLatestSignalPeriod("year", "2026-01-01", "2026-10-10")).toBe(
      true,
    );
    expect(isAtLatestSignalPeriod("year", "2025-12-31", "2026-10-10")).toBe(
      false,
    );
    expect(
      stepSignalPeriodAnchor("month", "2026-01-15", "2026-02-10", -1),
    ).toBe("2025-12-01");
    expect(isAtLatestSignalPeriod("month", "2026-02-01", "2026-02-10")).toBe(
      true,
    );

    // Weighted year average across uneven months, ignoring empty months
    const summary = summarizeYearMonths([
      {
        month: "2026-01",
        count: 1,
        sum: 6000,
        mean: 6000,
        mean2: null,
        min: 6000,
        max: 6000,
      },
      {
        month: "2026-02",
        count: 0,
        sum: null,
        mean: null,
        mean2: null,
        min: null,
        max: null,
      },
      {
        month: "2026-03",
        count: 3,
        sum: 30000,
        mean: 10000,
        mean2: null,
        min: 8000,
        max: 12000,
      },
    ]);
    expect(summary).toEqual({
      recordedMonths: 2,
      totalCount: 4,
      measuredCount: 4,
      totalSum: 36000,
      average: 9000,
      average2: null,
      min: 6000,
      max: 12000,
    });

    // Optional-value readings (e.g. ECG): 2 Jan ECGs (60 bpm + classification-only), 1 Feb ECG (90 bpm)
    // -> 3 total events, 2 measured rates, annual average 75 bpm (not 70 bpm).
    const ecgSummary = summarizeYearMonths([
      {
        month: "2026-01",
        count: 2,
        valueCount: 1,
        value2Count: 0,
        sum: null,
        mean: 60,
        mean2: null,
        min: 60,
        max: 60,
      },
      {
        month: "2026-02",
        count: 1,
        valueCount: 1,
        value2Count: 0,
        sum: null,
        mean: 90,
        mean2: null,
        min: 90,
        max: 90,
      },
    ]);
    expect(ecgSummary).toEqual({
      recordedMonths: 2,
      totalCount: 3,
      measuredCount: 2,
      totalSum: null,
      average: 75,
      average2: null,
      min: 60,
      max: 90,
    });
  });
});
