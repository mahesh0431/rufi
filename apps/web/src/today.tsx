// A dose of today, wherever it is shown (Medicines, Focus): what the person
// logged for it (docs/adr/0033), with Undo, or Take and Skip. A dose with no
// log is not logged, never missed.
import type { DoseState, MedicineUseRow, Today } from "@rufi/contracts/record";
import { Check, RotateCw, SkipForward, Undo2 } from "lucide-react";
import type { MouseEvent } from "react";
import { shortDate } from "./dates.ts";
import type { DoseLogs } from "./dose-log.ts";
import { Button, ICON, IconButton } from "./ui.tsx";

/** "until 6 Nov, 08:00": a course's last dose, without its year this year. */
export function untilWords(until: MedicineUseRow["until"]): string | undefined {
  if (until === undefined) return undefined;
  const [date = "", time] = until.date.split("T");
  return `until ${shortDate(date)}${time === undefined ? "" : `, ${time}`}`;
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
 * Logs that need the person: unanswered ones, sent again as they were made,
 * and refused ones, each with its day unless it is one of today's doses.
 */
export function DoseTroubles({ logs }: { logs: DoseLogs }) {
  return logs.map(({ id, log, name, state, onToday, again }) => {
    if (state === "sending" || state === "logged") return null;
    const [date = "", at] = log.doseAt.split("T");
    return (
      <div key={id} className="mb-3 flex min-h-9 flex-wrap items-center gap-2">
        <span role="alert">
          {!onToday && `${shortDate(date)}, `}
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
 * A dose's log: what was logged, with Undo, or Take and Skip. When a log's
 * answer is lost, the same log goes again on Try again.
 */
export function DoseLogged({
  logged,
  log,
  dose,
  press,
}: {
  logged: Dose["logged"];
  /** Its log, when Today doesn't show it yet. */
  log: DoseLogs[number] | undefined;
  /** What its buttons are said to log, where its row doesn't: Focus. */
  dose?: string;
  press: (state: DoseState) => void;
}) {
  const said = (action: string) =>
    dose !== undefined && { "aria-label": `${dose}, ${action}` };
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
  const sending = log?.state === "sending" || log?.state === "logged";
  const busy = (state: DoseState, label: string) =>
    sending && log.log.state === state && label;
  const pressed = (state: DoseState) => (event: MouseEvent) => {
    // The second click of a double one can land on the button that came.
    if (event.detail < 2) press(state);
  };
  return (
    <span className="flex items-center justify-end gap-1">
      {typeof log?.state === "object" && (
        <span role="alert" className="text-muted">
          {log.state.refused}
        </span>
      )}
      {logged ? (
        <>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted">
            {logged.state === "taken" && (
              <Check size={ICON} aria-hidden className="text-ink" />
            )}
            {logged.state === "taken"
              ? // Without when it was taken, only that it was.
                logged.takenAt === undefined
                ? "Taken"
                : `Taken ${clockTime(logged.takenAt)}`
              : "Skipped"}
          </span>
          <IconButton
            label={dose === undefined ? "Undo" : `${dose}, Undo`}
            tip="Undo"
            icon={Undo2}
            disabled={sending}
            onClick={pressed("cleared")}
          />
        </>
      ) : (
        <>
          <Button
            look="quiet"
            icon={SkipForward}
            busy={busy("skipped", "Skip")}
            disabled={sending}
            onClick={pressed("skipped")}
            {...said("Skip")}
            className="px-2.5 text-muted"
          >
            Skip
          </Button>
          <Button
            icon={Check}
            busy={busy("taken", "Take")}
            disabled={sending}
            onClick={pressed("taken")}
            {...said("Take")}
            className="px-2.5"
          >
            Take
          </Button>
        </>
      )}
    </span>
  );
}
