import { addDays } from "../../src/core/devices/selectors.ts";
import { localTime, shownDate } from "../../src/core/record/dates.ts";

export function local(now: Date, offset = 0) {
  return addDays(localTime(now.toISOString()).slice(0, 10), offset);
}

// Asha writes three days ago. The hill walk was the preceding Sunday,
// so the onset on Monday can never be later than her message.
export function hillWalk(now: Date) {
  const message = local(now, -3);
  const sunday = addDays(
    message,
    -(new Date(message + "T12:00").getDay() || 7),
  );
  return { sunday, onset: addDays(sunday, 1) };
}

export function date(date: string) {
  const words =
    date.length === 7
      ? new Date(date + "-01T12:00").toLocaleDateString("en-GB", {
          month: "long",
          year: "numeric",
        })
      : shownDate(date);
  return { date, words };
}
