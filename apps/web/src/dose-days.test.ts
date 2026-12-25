import type { DoseLogRow, MedicineUseRow } from "@rufi/contracts/record";
import { describe, expect, it } from "vitest";
import { doseDays } from "./dose-days.ts";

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
});
