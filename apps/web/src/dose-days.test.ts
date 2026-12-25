import type { DoseLogRow, MedicineUseRow } from "@rufi/contracts/record";
import { describe, expect, it } from "vitest";
import { daysSaid, daysTo, doseDays } from "./dose-days.ts";

const medicine: MedicineUseRow = {
  kind: "medicine_use",
  id: "m1",
  name: "Calcium carbonate",
  status: "current",
  times: ["19:00"],
  started: { date: "2026-12-14", words: "14 Dec 2026" },
  remind: false,
};
const log = (
  day: string,
  state: DoseLogRow["state"],
  over: Partial<DoseLogRow> = {},
): DoseLogRow => ({
  id: `${day}-${state}`,
  medicine: { id: "m1", name: medicine.name },
  doseAt: `${day}T19:00`,
  state,
  loggedAt: `${day}T19:05:00.000Z`,
  receivedAt: `${day}T19:05:00.000Z`,
  by: "mac",
  ...over,
});
const marks = (rows: DoseLogRow[], one = medicine) =>
  Object.fromEntries(
    doseDays(one, rows, "2026-12-26").map(({ day, mark }) => [day, mark]),
  );

describe("a medicine's last 14 days", () => {
  it("marks each day by its own logs, a correction as one, and never calls a day missed", () => {
    const shown = marks([
      log("2026-12-20", "taken"),
      log("2026-12-21", "skipped"),
      log("2026-12-22", "skipped"),
      log("2026-12-22", "taken"),
      log("2026-12-23", "taken"),
      log("2026-12-23", "cleared"),
      log("2026-12-25", "taken", { medicine: { id: "other", name: "Other" } }),
    ]);
    expect(Object.keys(shown)).toHaveLength(14);
    expect(shown).toMatchObject({
      "2026-12-13": "none",
      "2026-12-14": "not_logged",
      "2026-12-20": "taken",
      "2026-12-21": "skipped",
      "2026-12-22": "corrected",
      "2026-12-23": "not_logged",
      "2026-12-25": "not_logged",
    });
  });

  it("says nothing of a day without a log when the medicine isn't for every day", () => {
    const shown = marks([log("2026-12-20", "taken")], {
      ...medicine,
      days: "FREQ=WEEKLY;BYDAY=SU",
    });
    expect(shown["2026-12-20"]).toBe("taken");
    expect(shown["2026-12-21"]).toBe("none");
  });

  it("isn't taken while one of a day's doses has no log", () => {
    const twice = { ...medicine, times: ["08:00", "19:00"] };
    const rows = [log("2026-12-20", "taken")];
    expect(marks(rows, twice)["2026-12-20"]).toBe("not_logged");
    const evening = doseDays(twice, rows, "2026-12-26", "19:00");
    expect(evening.find(({ day }) => day === "2026-12-20")?.mark).toBe("taken");
  });

  it("says taken every day only when each day was logged so", () => {
    const today = "2026-12-26";
    const daily = {
      ...medicine,
      started: { date: "2026-01-01", words: "1 Jan 2026" },
    };
    const said = (one: MedicineUseRow, rows: DoseLogRow[]) =>
      daysSaid(doseDays(one, rows, today));
    const all = daysTo(today).map((day) => log(day, "taken"));
    expect(said(daily, all)).toBe("taken every day");
    expect(said(daily, all.slice(0, -1))).toBe("Not logged on Sat 26 Dec");

    const weekly = { ...daily, days: "FREQ=WEEKLY;BYDAY=SU" };
    expect(said(weekly, [])).toBe("no dose logged");
    expect(said(weekly, [log("2026-12-20", "taken")])).toBe(
      "Taken on Sun 20 Dec, no dose logged on the other days",
    );
    // Started two days ago: the days before it aren't claimed.
    expect(
      said(
        { ...daily, started: { date: "2026-12-25", words: "25 Dec 2026" } },
        all.slice(-2),
      ),
    ).toBe(
      "Taken on Fri 25 Dec, Taken on Sat 26 Dec, no dose logged on the other days",
    );
    expect(daysSaid([])).toBe("no dose logged");
  });
});
