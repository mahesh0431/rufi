// Logging a dose, from Medicines and from Focus. A log is kept in this
// tab's storage before it goes, by person, medicine and dose, until the core
// answers for sure: a log whose answer was lost shows again after another
// page or a reload, and Try again sends it as it was made, so the core takes
// it once (docs/adr/0033).
import { type DoseState, LogDose, type Today } from "@rufi/contracts/record";
import { Option, Schema } from "effect";
import { useEffect, useState } from "react";
import { ApiError } from "./api.ts";
import { dosesChanged, logDose } from "./reads.ts";
import { doseId } from "./widgets/focus-providers.ts";
import type { WidgetHandlers } from "./widgets/WidgetRenderer.tsx";

const PREFIX = (personId: string) => `rufi.dose:${personId}:`;

/** The person's logs whose answer never came. */
export function keptLogs(personId: string): LogDose[] {
  try {
    return Object.entries(sessionStorage).flatMap(([key, kept]) => {
      if (!key.startsWith(PREFIX(personId))) return [];
      try {
        return Option.toArray(
          Schema.decodeUnknownOption(LogDose)(JSON.parse(kept as string)),
        );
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

/** A press as a log, with an id of its own. */
export function newLog(
  medicineUseId: string,
  doseAt: string,
  state: DoseState,
): LogDose {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    medicineUseId,
    doseAt,
    state,
    loggedAt: now,
    // Taken on a tap is taken as it is tapped.
    ...(state === "taken" && { takenAt: now }),
  };
}

/** Sends a log, and answers once what shows the doses has read them again. */
export async function sendDose(
  personId: string,
  log: LogDose,
): Promise<"logged" | "unsure" | { refused: string }> {
  const key = `${PREFIX(personId)}${log.medicineUseId}:${log.doseAt}`;
  try {
    sessionStorage.setItem(key, JSON.stringify(log));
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

/** Take and Undo for every widget on Focus: one press shows on them all. */
export function useDoseLogs(personId: string, today: Today | undefined) {
  const [waiting, setWaiting] = useState<{ log: LogDose; unsure: boolean }[]>(
    () => keptLogs(personId).map((log) => ({ log, unsure: true })),
  );
  const [refused, setRefused] = useState<{ log: LogDose; why: string }>();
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

  const send = async (log: LogDose) => {
    const others = (all: typeof waiting) =>
      all.filter((each) => each.log.id !== log.id);
    setRefused(undefined);
    setWaiting((all) => [...others(all), { log, unsure: false }]);
    const sent = await sendDose(personId, log);
    setWaiting((all) =>
      sent === "unsure" ? [...others(all), { log, unsure: true }] : others(all),
    );
    if (typeof sent === "object") setRefused({ log, why: sent.refused });
  };
  const doseOf = (log: LogDose) =>
    today?.doses.find(
      ({ at, medicine }) =>
        medicine.id === log.medicineUseId &&
        `${today.day}T${at}` === log.doseAt,
    );
  const pending = waiting.flatMap(({ log }) => {
    const dose = doseOf(log);
    return dose ? [doseId(dose.medicine.id, dose.at)] : [];
  });

  const press: NonNullable<WidgetHandlers["onDose"]> = (shown, state) => {
    // What the page has now decides, however old the drawing.
    const id = doseId(shown.medicineId, shown.time);
    const dose = today?.doses.find(
      ({ at, medicine }) =>
        at === shown.time &&
        medicine.id === shown.medicineId &&
        medicine.name === shown.name,
    );
    const from = state === "taken" ? undefined : "taken";
    if (!today || !dose || dose.logged?.state !== from) return;
    if (pending.includes(id)) return;
    setHeld({ id });
    void send(newLog(dose.medicine.id, `${today.day}T${dose.at}`, state));
  };

  return {
    press,
    pending,
    held: held?.id,
    /** Logs of today's doses that need the person: sent again, or refused. */
    troubles: [
      ...waiting
        .filter(({ log, unsure }) => unsure && doseOf(log))
        .map(({ log }) => ({
          dose: doseOf(log),
          words: "Not sure it was logged",
          again: () => void send(log),
        })),
      ...(refused
        ? [{ dose: doseOf(refused.log), words: refused.why, again: undefined }]
        : []),
    ],
  };
}
