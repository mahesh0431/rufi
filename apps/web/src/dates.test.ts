import { expect, it } from "vitest";
import { dayIn } from "./dates.ts";

it("gives the date in the zone asked for, on each side of its midnight", () => {
  const before = new Date("2026-10-14T21:59:59Z");
  const after = new Date("2026-10-14T22:00:00Z");
  expect(dayIn("Europe/Berlin", before)).toBe("2026-10-14");
  expect(dayIn("Europe/Berlin", after)).toBe("2026-10-15");
  expect(dayIn("America/New_York", after)).toBe("2026-10-14");
});
