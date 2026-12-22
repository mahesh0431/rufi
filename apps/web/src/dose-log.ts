// Logging a dose, from Medicines and from Focus. A log is kept in this
// tab's storage before it goes, by person, medicine and dose, until the core
// answers for sure: a log whose answer was lost shows again after another
// page, a reload or midnight, and Try again sends it as it was made, so the
// core takes it once (docs/adr/0033).
import {
  type DoseState,
  LogDose,
  type MedicineUseRow,
  type Today,
} from "@rufi/contracts/record";
import { Option, Schema } from "effect";
import { useEffect, useState } from "react";
import { ApiError } from "./api.ts";
import { dayIn } from "./dates.ts";
import { dosesChanged, logDose } from "./reads.ts";
import { doseId } from "./widgets/focus-providers.ts";
import type { WidgetHandlers } from "./widgets/WidgetRenderer.tsx";

const PREFIX = (personId: string) => `rufi.dose:${personId}:`;

/** A log as it is kept: with its medicine's name, to say which it is. */
const Kept = Schema.Struct({
  ...LogDose.fields,
  name: Schema.optionalKey(Schema.String),
});
interface Sent {
  log: LogDose;
  name?: string | undefined;
}

/** The person's logs whose answer never came. */
function keptLogs(personId: string): Sent[] {
  try {
    return Object.entries(sessionStorage).flatMap(([key, kept]) => {
      if (!key.startsWith(PREFIX(personId))) return [];
      try {
        return Option.toArray(
          Schema.decodeUnknownOption(Kept)(JSON.parse(kept as string)),
        ).map(({ name, ...log }) => ({ log, name }));
      } catch {
        // Unreadable: as if nothing was kept.
        return [];
      }
    });
  } catch {
    // No storage to read: nothing was kept.
    return [];
  }
}

/** Sends a log, and answers once what shows the doses has read them again. */
async function sendDose(
  personId: string,
  { log, name }: Sent,
): Promise<"logged" | "unsure" | { refused: string }> {
  const key = `${PREFIX(personId)}${log.medicineUseId}:${log.doseAt}`;
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...log, name }));
  } catch (error) {
    // Not kept, so not sent: a lost answer could never be resolved.
    return { refused: error instanceof Error ? error.message : String(error) };
  }
  try {
    await logDose(personId, log);
    sessionStorage.removeItem(key);
    await dosesChanged(personId);
    return "logged";
  } catch (error) {
    // No answer, or the core failed: it may have stored it.
    if (
      !(error instanceof ApiError) ||
      error.status === 0 ||
      error.status >= 500
    ) {
      return "unsure";
    }
    sessionStorage.removeItem(key);
    return { refused: error.message };
  }
}

/** How long a pressed dose keeps its row, so the next never takes its place. */
const HOLD_MS = 30_000;

type Dose = Today["doses"][number];
type Entry = Sent & { state: "sending" | "unsure" | { refused: string } };

/**
 * The person's dose logs on a page: what a press sends, and what became of
 * it. `today` is missing while it can't be read: nothing new is logged then,
 * and the logs that need the person stay.
 */
export function useDoseLogs(personId: string, today: Today | undefined) {
  const [entries, setEntries] = useState<readonly Entry[]>(() =>
    keptLogs(personId).map((kept) => ({ ...kept, state: "unsure" })),
  );
  const [held, setHeld] = useState<{ id: string }>();
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => {
      setHeld(undefined);
    }, HOLD_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [held]);

  const send = async (sent: Sent) => {
    const others = (all: readonly Entry[]) =>
      all.filter(({ log }) => log.id !== sent.log.id);
    setEntries((all) => [
      // A new log ends what was said of a refused one.
      ...others(all).filter(({ state }) => typeof state === "string"),
      { ...sent, state: "sending" },
    ]);
    const state = await sendDose(personId, sent);
    setEntries((all) =>
      state === "logged" ? others(all) : [...others(all), { ...sent, state }],
    );
  };

  // Each by its own day, so another day's log never marks today's dose.
  const logs = entries.map(({ log, name, state }) => ({
    id: doseId(log.medicineUseId, log.doseAt),
    log,
    name,
    state,
    again: () => void send({ log, name }),
  }));
  const pending = logs.flatMap(({ id, state }) =>
    typeof state === "string" ? [id] : [],
  );

  /** Logs a dose of today, unless its last log is still on its way. */
  const press = (
    { at, medicine }: { at: string; medicine: MedicineUseRow },
    state: DoseState,
  ) => {
    if (!today) return;
    const now = new Date();
    if (dayIn(today.zone, now) !== today.day) {
      // The day shown is over: the new one is read, to choose again.
      void dosesChanged(personId);
      return;
    }
    const doseAt = `${today.day}T${at}`;
    const id = doseId(medicine.id, doseAt);
    if (pending.includes(id)) return;
    setHeld({ id });
    const loggedAt = now.toISOString();
    void send({
      log: {
        id: crypto.randomUUID(),
        medicineUseId: medicine.id,
        doseAt,
        state,
        loggedAt,
        // Taken on a tap is taken as it is tapped.
        ...(state === "taken" && { takenAt: loggedAt }),
      },
      name: medicine.name,
    });
  };

  /** Take and Undo for every widget on Focus: one press shows on them all. */
  const onDose: NonNullable<WidgetHandlers["onDose"]> = (shown, state) => {
    // What the page has now decides, however old the drawing.
    const dose = today?.doses.find(
      ({ at, medicine }) =>
        at === shown.time &&
        medicine.id === shown.medicineId &&
        medicine.name === shown.name,
    );
    const from = state === "taken" ? undefined : "taken";
    if (dose && dose.logged?.state === from) press(dose, state);
  };

  return { press, onDose, logs, pending, held: held?.id };
}

export type DoseLogs = ReturnType<typeof useDoseLogs>["logs"];

/** What became of the log of one of today's doses, if anything needs saying. */
export const logOf = (logs: DoseLogs, today: Today, { at, medicine }: Dose) =>
  logs.find(({ id }) => id === doseId(medicine.id, `${today.day}T${at}`));
