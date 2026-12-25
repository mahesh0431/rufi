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
import { hashKey } from "@tanstack/react-query";
import { Option, Schema } from "effect";
import { useEffect } from "react";
import { useStore } from "zustand/react";
import { createStore, type StoreApi } from "zustand/vanilla";
import { ApiError } from "./api.ts";
import { dayIn } from "./dates.ts";
import { dosesChanged, logDose, queries, todayKey } from "./reads.ts";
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

/**
 * Where a log is: on its way, `logged` until Today is read again, without an
 * answer, or refused.
 */
type State = "sending" | "logged" | "unsure" | { refused: string };
type Entry = Sent & { state: State };
interface Active {
  entries: readonly Entry[];
  /** The dose just pressed, for a moment. */
  held: { id: string } | undefined;
}

/**
 * A person's logs that Today doesn't show yet. Focus and Medicines share
 * them, so a dose pressed on one is as far along on the other.
 */
const stores = new Map<string, StoreApi<Active>>();
function activeOf(personId: string): StoreApi<Active> {
  const found = stores.get(personId);
  if (found) return found;
  const store = createStore<Active>(() => ({
    entries: keptLogs(personId).map((kept) => ({ ...kept, state: "unsure" })),
    held: undefined,
  }));
  stores.set(personId, store);
  return store;
}

const drop = (personId: string, gone: (state: State) => boolean) => {
  activeOf(personId).setState(({ entries }) => ({
    entries: entries.filter(({ state }) => !gone(state)),
  }));
};

// Today was read: it has every log that was `logged` by then.
queries.getQueryCache().subscribe((event) => {
  if (event.type !== "updated" || event.action.type !== "success") return;
  for (const personId of stores.keys()) {
    if (event.query.queryHash === hashKey(todayKey(personId))) {
      drop(personId, (state) => state === "logged");
    }
  }
});

async function send(personId: string, sent: Sent): Promise<void> {
  const { log, name } = sent;
  const store = activeOf(personId);
  const put = (state: State) => {
    store.setState(({ entries }) => ({
      entries: [
        ...entries.filter((each) => each.log.id !== log.id),
        { ...sent, state },
      ],
    }));
  };
  // A new log ends what was said of a refused one.
  drop(personId, (state) => typeof state === "object");
  put("sending");
  const key = `${PREFIX(personId)}${log.medicineUseId}:${log.doseAt}`;
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...log, name }));
  } catch (error) {
    // Not kept, so not sent: a lost answer could never be resolved.
    put({ refused: error instanceof Error ? error.message : String(error) });
    return;
  }
  try {
    await logDose(personId, log);
  } catch (error) {
    // No answer, or the core failed: it may have stored it.
    if (
      !(error instanceof ApiError) ||
      error.status === 0 ||
      error.status >= 500
    ) {
      put("unsure");
      return;
    }
    sessionStorage.removeItem(key);
    put({ refused: error.message });
    return;
  }
  sessionStorage.removeItem(key);
  // A read already on its way may be from before the log: it is dropped, so
  // the next that comes has it.
  await queries.cancelQueries({ queryKey: todayKey(personId) });
  put("logged");
  await dosesChanged(personId);
}

/** How long a pressed dose keeps its row, so the next never takes its place. */
const HOLD_MS = 30_000;
function hold(personId: string, id: string) {
  const store = activeOf(personId);
  const held = { id };
  store.setState({ held });
  setTimeout(() => {
    if (store.getState().held === held) store.setState({ held: undefined });
  }, HOLD_MS);
}

/**
 * The person's dose logs on a page: what a press sends, and what became of
 * it. `today` is missing while it can't be read: nothing new is logged then,
 * and the logs that need the person stay.
 */
export function useDoseLogs(personId: string, today: Today | undefined) {
  const { entries, held } = useStore(activeOf(personId));
  // Why a log was refused is said until the person leaves the page.
  useEffect(
    () => () => {
      drop(personId, (state) => typeof state === "object");
    },
    [personId],
  );

  // Each by its own day, so another day's log never marks today's dose.
  const rows = today?.doses.map(({ at, medicine }) =>
    doseId(medicine.id, `${today.day}T${at}`),
  );
  const logs = entries.map(({ log, name, state }) => {
    const id = doseId(log.medicineUseId, log.doseAt);
    return {
      id,
      log,
      name,
      state,
      /** Its dose is one of today's. */
      onToday: rows?.includes(id) ?? false,
      again: () => void send(personId, { log, name }),
    };
  });
  const pending = logs.flatMap(({ id, state }) =>
    typeof state === "string" ? [id] : [],
  );

  /** Logs a dose of today, unless Today doesn't show its last log yet. */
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
    hold(personId, id);
    const loggedAt = now.toISOString();
    void send(personId, {
      log: {
        id: crypto.randomUUID(),
        medicineUseId: medicine.id,
        doseAt,
        state,
        loggedAt,
        // Taken on a tap is taken as it is tapped.
        ...(state === "taken" && { takenAt: loggedAt }),
      },
      name: medicine.display_name ?? medicine.name,
    });
  };

  /** Take and Undo for every widget on Focus: one press shows on them all. */
  const onDose: NonNullable<WidgetHandlers["onDose"]> = (shown, state) => {
    // What the page has now decides, however old the drawing.
    const dose = today?.doses.find(
      ({ at, medicine }) =>
        at === shown.time &&
        medicine.id === shown.medicineId &&
        (medicine.display_name ?? medicine.name) === shown.name,
    );
    const from = state === "taken" ? undefined : "taken";
    if (dose && dose.logged?.state === from) press(dose, state);
  };

  return { press, onDose, logs, pending, held: held?.id };
}

export type DoseLogs = ReturnType<typeof useDoseLogs>["logs"];

/** What became of the log of one of today's doses, if anything needs saying. */
export const logOf = (
  logs: DoseLogs,
  today: Today,
  { at, medicine }: Today["doses"][number],
) => logs.find(({ id }) => id === doseId(medicine.id, `${today.day}T${at}`));
