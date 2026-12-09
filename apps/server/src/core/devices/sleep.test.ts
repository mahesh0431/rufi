// Shared Sleep module tests (ADR 0039): single-producer merge (Watch +
// third-party overlap), separate in_bed layer, intra-producer stage conflicts,
// midnight crossing & DST 23h/25h nights, naps, 18:00 circular bedtime
// averaging, and boundary-crossing hypnograms.
import { describe, expect, it } from "vitest";
import {
  averageClockTimeFrom1800,
  localToUtcMs,
  sleepHypnogram,
  summarizeSleepNights,
  type SleepReadingRow,
} from "./sleep.ts";

const IST = "Asia/Kolkata";
const LONDON = "Europe/London";

const row = (
  zone: string,
  start: string,
  end: string,
  label: string,
  producer_id = "com.apple.watch",
  producer_name = "Apple Watch",
): SleepReadingRow => ({
  start_ms: localToUtcMs(start, zone),
  end_ms: localToUtcMs(end, zone),
  label,
  producer_id,
  producer_name,
});

describe("shared sleep engine", () => {
  it("picks one winning producer per episode (Watch + AutoSleep overlap) and guards against tiny staged fragments", () => {
    const rows: SleepReadingRow[] = [
      // Apple Watch: staged 7h sleep (23:10 -> 06:10) with one 10-min awakening
      row(IST, "2026-10-07T23:10", "2026-10-08T01:10", "core"),
      row(IST, "2026-10-08T01:10", "2026-10-08T02:40", "deep"),
      row(IST, "2026-10-08T02:40", "2026-10-08T02:50", "awake"),
      row(IST, "2026-10-08T02:50", "2026-10-08T04:50", "rem"),
      row(IST, "2026-10-08T04:50", "2026-10-08T06:20", "core"),
      // AutoSleep overlapping the same night (unstaged, slightly longer span: 22:50 -> 06:30)
      row(
        IST,
        "2026-10-07T22:50",
        "2026-10-08T06:30",
        "asleep_unspecified",
        "com.tantsissa.autosleep",
        "AutoSleep",
      ),
      // iPhone Sleep Schedule supplies in_bed separately (22:45 -> 06:45)
      row(
        IST,
        "2026-10-07T22:45",
        "2026-10-08T06:45",
        "in_bed",
        "com.apple.iphone",
        "iPhone",
      ),
    ];

    const nights = summarizeSleepNights(rows, { reportingZone: IST });
    expect(nights).toHaveLength(1);
    expect(nights[0]).toMatchObject({
      wake_date: "2026-10-08",
      kind: "main",
      sleep_start: "2026-10-07T23:10",
      sleep_end: "2026-10-08T06:20",
      utc_offset: 330,
      in_bed_start: "2026-10-07T22:45",
      in_bed_end: "2026-10-08T06:45",
      in_bed_min: 480,
      asleep_min: 420,
      core_min: 210,
      deep_min: 90,
      rem_min: 120,
      unspecified_min: 0,
      awake_min: 10,
      awakenings: 1,
      producer_name: "Apple Watch",
    });

    // A stray 10-min staged fragment must NOT override a full 7h unstaged night.
    const fragmentRows: SleepReadingRow[] = [
      row(
        IST,
        "2026-10-08T23:00",
        "2026-10-09T06:00",
        "asleep_unspecified",
        "com.thirdparty",
        "Oura",
      ),
      row(
        IST,
        "2026-10-09T01:00",
        "2026-10-09T01:10",
        "deep",
        "com.apple.watch",
        "Apple Watch",
      ),
    ];
    const fragNights = summarizeSleepNights(fragmentRows, {
      reportingZone: IST,
    });
    expect(fragNights).toHaveLength(1);
    expect(fragNights[0]).toMatchObject({
      wake_date: "2026-10-09",
      asleep_min: 420,
      unspecified_min: 420,
      producer_name: "Oura",
    });
  });

  it("resolves intra-producer stage overrides and conflicting specific stages without double counting", () => {
    const rows: SleepReadingRow[] = [
      // Unspecified overlapped by specific deep (deep wins)
      row(IST, "2026-10-08T00:00", "2026-10-08T01:00", "asleep_unspecified"),
      row(IST, "2026-10-08T00:20", "2026-10-08T00:50", "deep"),
      // Contradictory overlap between deep and rem for 10 min -> unknown
      row(IST, "2026-10-08T00:40", "2026-10-08T01:10", "rem"),
      // Awake outside episode does not count as awakening
      row(IST, "2026-10-08T01:20", "2026-10-08T01:30", "awake"),
    ];

    const [ep] = sleepHypnogram(rows, {
      reportingZone: IST,
      fromMs: localToUtcMs("2026-10-08T00:00", IST),
      toMs: localToUtcMs("2026-10-08T02:00", IST),
    });
    expect(ep).toBeDefined();
    expect(ep).toMatchObject({
      unspecified_min: 20, // 00:00-00:20
      deep_min: 20, // 00:20-00:40
      unknown_min: 10, // 00:40-00:50 conflict
      rem_min: 20, // 00:50-01:10
      asleep_min: 60,
      awakenings: 0,
    });
    expect(
      ep?.stages.map((s) => `${s.stage}:${String(s.duration_min)}`),
    ).toEqual(["asleep_unspecified:20", "deep:20", "unknown:10", "rem:20"]);
  });

  it("handles DST 23-hour spring-forward and 25-hour fall-back nights accurately", () => {
    // UK spring-forward: 2026-03-29 01:00 GMT -> 02:00 BST (23:00 -> 07:00 = 7 real hours)
    const springRows = [
      row(LONDON, "2026-03-28T23:00", "2026-03-29T07:00", "core"),
    ];
    const [spring] = summarizeSleepNights(springRows, {
      reportingZone: LONDON,
    });
    expect(spring).toMatchObject({
      wake_date: "2026-03-29",
      sleep_start: "2026-03-28T23:00",
      sleep_end: "2026-03-29T07:00",
      asleep_min: 420, // 7h, not 8h
      utc_offset: 60, // BST at wake
    });

    // UK fall-back: 2026-10-25 02:00 BST -> 01:00 GMT (23:00 -> 07:00 = 9 real hours)
    const fallRows = [
      row(LONDON, "2026-10-24T23:00", "2026-10-25T07:00", "core"),
    ];
    const [fall] = summarizeSleepNights(fallRows, { reportingZone: LONDON });
    expect(fall).toMatchObject({
      wake_date: "2026-10-25",
      sleep_start: "2026-10-24T23:00",
      sleep_end: "2026-10-25T07:00",
      asleep_min: 540, // 9h, not 8h
      utc_offset: 0, // GMT at wake
    });
  });

  it("separates main sleep from daytime naps on the same wake day and preserves boundary-crossing episodes", () => {
    const rows = [
      row(IST, "2026-10-07T23:30", "2026-10-08T06:30", "core"),
      // >90 min gap -> separate afternoon nap on same wake_date
      row(IST, "2026-10-08T14:00", "2026-10-08T14:45", "core"),
    ];
    const nights = summarizeSleepNights(rows, {
      reportingZone: IST,
      fromDate: "2026-10-08",
      toDate: "2026-10-08",
    });
    expect(
      nights.map((n) => ({ kind: n.kind, asleep_min: n.asleep_min })),
    ).toEqual([
      { kind: "main", asleep_min: 420 },
      { kind: "nap", asleep_min: 45 },
    ]);

    // Window starting at 04:00 still returns the full night episode that began at 23:30.
    const hyp = sleepHypnogram(rows, {
      reportingZone: IST,
      fromMs: localToUtcMs("2026-10-08T04:00", IST),
      toMs: localToUtcMs("2026-10-08T09:00", IST),
    });
    expect(hyp).toHaveLength(1);
    expect(hyp[0]).toMatchObject({
      sleep_start: "2026-10-07T23:30",
      sleep_end: "2026-10-08T06:30",
      asleep_min: 420,
    });
  });

  it("averages bedtimes circularly from 18:00 so 23:30 and 00:30 average to 00:00", () => {
    const avg = averageClockTimeFrom1800(
      [
        localToUtcMs("2026-10-07T23:30", IST),
        localToUtcMs("2026-10-09T00:30", IST),
      ],
      IST,
    );
    expect(avg).toBe("00:00");
    expect(averageClockTimeFrom1800([], IST)).toBeNull();
  });
});
