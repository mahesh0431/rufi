// Today on the Medicines page (docs/help/record.md): what to take at each
// time today, from each current medicine's times, and what the person
// logged for each dose (docs/adr/0033). A time already past is muted: it
// means only "earlier today". A dose with no log is not logged, never
// missed, and has Taken and Skipped; a logged one says so, with Undo. With
// no dose today but one to come, it says so; with none to come, it isn't
// shown. Reminders are a status here: they change in the chat, with Ask Rufi.
import type { DoseState, MedicineUseRow, Today } from "@rufi/contracts/record";
import {
  Bell,
  BellOff,
  Check,
  RotateCw,
  SkipForward,
  Undo2,
} from "lucide-react";
import type { MouseEvent } from "react";
import { AskRufi } from "./ask.tsx";
import { shortDate, today as longDay } from "./dates.ts";
import { type DoseLogs, logOf, useDoseLogs } from "./dose-log.ts";
import { useToday } from "./reads.ts";
import { Button, ICON, Problem } from "./ui.tsx";

/** "until 6 Nov, 08:00": a course's last dose, without its year this year. */
export function untilWords(until: MedicineUseRow["until"]): string | undefined {
  if (until === undefined) return undefined;
  const [date = "", time] = until.date.split("T");
  return `until ${shortDate(date)}${time === undefined ? "" : `, ${time}`}`;
}

/** A medicine's reminders, as a status. */
export function Reminders({ on }: { on: boolean }) {
  const Icon = on ? Bell : BellOff;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-muted">
      <Icon size={ICON} aria-hidden />
      {on ? "Reminders on" : "Reminders off"}
    </span>
  );
}

/** Where a dose was logged: "Mac", "iPhone" or "Rufi AI". */
export function loggedWhere(by: string): string {
  if (by === "mac") return "Mac";
  if (by === "rufi_ai") return "Rufi AI";
  // The paired apps are iPhones for now.
  if (by.startsWith("app:")) return "iPhone";
  return by;
}

/** An ISO time as the local "21:02". */
export const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });

type Dose = Today["doses"][number];
const UNSURE = "Not sure it was logged";

/**
 * Logs that need the person and have no dose in sight: unanswered ones, sent
 * again as they were made, and refused ones, each with its day unless today.
 */
export function DoseTroubles({
  logs,
  day,
}: {
  logs: DoseLogs;
  day: Today["day"] | undefined;
}) {
  return logs.map(({ id, log, name, state, again }) => {
    if (state === "sending") return null;
    const [date = "", at] = log.doseAt.split("T");
    return (
      <div key={id} className="mb-3 flex min-h-9 flex-wrap items-center gap-2">
        <span role="alert">
          {date !== day && `${shortDate(date)}, `}
          {[at, name].filter(Boolean).join(" ")} ·{" "}
          {state === "unsure" ? UNSURE : state.refused}
        </span>
        {state === "unsure" && (
          <Button look="quiet" icon={RotateCw} onClick={again}>
            Try again
          </Button>
        )}
      </div>
    );
  });
}

/**
 * A dose's log on Today: what was logged, with Undo, or Taken and Skipped.
 * When a log's answer is lost, the same log goes again on Try again.
 */
function DoseLogged({
  dose,
  log,
  press,
}: {
  dose: Dose;
  /** Its log on its way, unanswered or refused. */
  log: DoseLogs[number] | undefined;
  press: (state: DoseState) => void;
}) {
  if (log?.state === "unsure") {
    return (
      <span className="flex items-center gap-2">
        <span role="alert">{UNSURE}</span>
        <Button look="quiet" icon={RotateCw} onClick={log.again}>
          Try again
        </Button>
      </span>
    );
  }
  const sending = log?.state === "sending";
  const busy = (state: DoseState, label: string) =>
    sending && log.log.state === state && label;
  const pressed = (state: DoseState) => (event: MouseEvent) => {
    // The second click of a double one can land on the button that came.
    if (event.detail < 2) press(state);
  };
  const { logged } = dose;
  return (
    <span className="flex items-center justify-end gap-1">
      {typeof log?.state === "object" && (
        <span role="alert" className="text-muted">
          {log.state.refused}
        </span>
      )}
      {logged ? (
        <>
          <span className="whitespace-nowrap">
            {logged.state === "taken"
              ? // Without when it was taken, only that it was.
                logged.takenAt === undefined
                ? "Taken"
                : `Taken ${clockTime(logged.takenAt)}`
              : "Skipped"}{" "}
            · {loggedWhere(logged.by)}
          </span>
          <Button
            look="quiet"
            icon={Undo2}
            busy={busy("cleared", "Undo")}
            disabled={sending}
            onClick={pressed("cleared")}
          >
            Undo
          </Button>
        </>
      ) : (
        <>
          <Button
            look="quiet"
            icon={Check}
            busy={busy("taken", "Taken")}
            disabled={sending}
            onClick={pressed("taken")}
          >
            Taken
          </Button>
          <Button
            look="quiet"
            icon={SkipForward}
            busy={busy("skipped", "Skipped")}
            disabled={sending}
            onClick={pressed("skipped")}
          >
            Skipped
          </Button>
        </>
      )}
    </span>
  );
}

const dayOf = (day: Today["day"]) => {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return longDay(new Date(y, m - 1, d));
};

export function MedicinesToday({
  personId,
  onAsk,
}: {
  personId: string;
  onAsk: (medicine: MedicineUseRow) => void;
}) {
  const read = useToday(personId);
  // A read that failed leaves the one before: what it says may be over.
  const today = read.isError ? undefined : read.data;
  const { logs, press } = useDoseLogs(personId, today);
  const inRows = today?.doses.map((dose) => logOf(logs, today, dose)) ?? [];
  return (
    <>
      {!read.isPending && (
        <DoseTroubles
          logs={logs.filter((log) => !inRows.includes(log))}
          day={today?.day}
        />
      )}
      {read.error && (
        <div className="mb-4">
          <Problem error={read.error} retry={() => void read.refetch()} />
        </div>
      )}
      {today && (today.doses.length > 0 || today.upcoming) && (
        <section
          aria-labelledby="today-heading"
          className="mb-4 rounded-xl border border-line bg-surface"
        >
          <h2
            id="today-heading"
            className="border-b border-line px-3 py-2 font-semibold"
          >
            Today{" "}
            <span className="font-normal text-muted">· {dayOf(today.day)}</span>
          </h2>
          {today.doses.length === 0 ? (
            <p className="px-3 py-2 text-muted">Nothing to take today.</p>
          ) : (
            <ul>
              {today.doses.map((dose) => {
                const { at, past, medicine } = dose;
                return (
                  // Below 640 px of page: the time, the medicine and Ask Rufi,
                  // then its amount and directions, then what was logged and
                  // its buttons; whether it reminds is on the medicine's row.
                  <li
                    key={`${today.day}T${at}:${medicine.id}`}
                    className={`grid grid-cols-[48px_1.2fr_2fr_224px_auto_auto] items-center gap-2 border-t border-line px-3 py-2 first:border-t-0 @max-[640px]:grid-cols-[48px_1fr_auto] @max-[640px]:gap-y-0 ${past ? "text-muted" : ""}`}
                  >
                    <span className="font-semibold tabular-nums">
                      {at}
                      {past && <span className="sr-only">, earlier today</span>}
                    </span>
                    <span className="min-w-0 font-semibold">
                      {[medicine.name, medicine.strength]
                        .filter(Boolean)
                        .join(" ")}
                    </span>
                    <span className="min-w-0 text-muted @max-[640px]:col-start-2 @max-[640px]:row-start-2">
                      {[
                        medicine.amount,
                        medicine.directions,
                        untilWords(medicine.until),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <div className="@max-[640px]:col-span-2 @max-[640px]:col-start-2 @max-[640px]:row-start-3 @max-[640px]:[&>span]:justify-start">
                      <DoseLogged
                        dose={dose}
                        log={logOf(logs, today, dose)}
                        press={(state) => {
                          press(dose, state);
                        }}
                      />
                    </div>
                    <span className="contents @max-[640px]:hidden">
                      <Reminders on={medicine.remind} />
                    </span>
                    <AskRufi
                      className="@max-[640px]:col-start-3 @max-[640px]:row-span-2 @max-[640px]:row-start-1 @max-[640px]:self-start"
                      onClick={() => {
                        onAsk(medicine);
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
