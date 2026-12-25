// Medicines: today's doses by time, each with its last 14 days as dots and
// Take or Skip, then the medicines with no dose today and the ones that
// stopped. A medicine opens beside the list with its label's full name.
import type { Person } from "@rufi/contracts";
import type {
  DoseLogRow,
  MedicineUseRow,
  RecordRow,
  Today,
} from "@rufi/contracts/record";
import { Link, useNavigate } from "@tanstack/react-router";
import { AskRufi, AskRufiEmpty } from "./ask.tsx";
import { printedDate, shortDate, today as longDay } from "./dates.ts";
import {
  DAYS,
  type DayMark,
  type DoseDay,
  doseDays,
  daysTo,
} from "./dose-days.ts";
import { type DoseLogs, logOf, useDoseLogs } from "./dose-log.ts";
import {
  BadRow,
  Facts,
  ItemHead,
  ListRow,
  PageHead,
  Panes,
  Part,
} from "./panes.tsx";
import { askRufi } from "./panel.ts";
import {
  useDoses,
  useRecordDetail,
  useRecordPages,
  useToday,
} from "./reads.ts";
import { RemindersMenu } from "./reminders.tsx";
import { ItemEnds } from "./record-item.tsx";
import { cellsOf, chipOf, dated, isBad, linkOf } from "./record-words.ts";
import {
  clockTime,
  DoseLogged,
  DoseTroubles,
  loggedWhere,
  untilWords,
} from "./today.tsx";
import { EmptyState, Problem } from "./ui.tsx";

const NAMES: Record<DayMark, string> = {
  taken: "Taken",
  skipped: "Skipped",
  corrected: "Corrected",
  not_logged: "Not logged",
  none: "No dose",
};
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekday = (day: string) =>
  WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? "";
const dayWords = (day: string) => `${weekday(day)} ${shortDate(day)}`;

/** A log that came this much after it was made says when it arrived. */
const LATE_MS = 5 * 60_000;

/** "21:00 taken 21:15 (told Rufi AI)", "08:00 taken 08:12 (iPhone, arrived 19:02)". */
function logWords(row: DoseLogRow): string {
  const what =
    row.state === "taken"
      ? // Without when it was taken, only that it was.
        row.takenAt === undefined
        ? "taken"
        : `taken ${clockTime(row.takenAt)}`
      : row.state === "skipped"
        ? "skipped"
        : "undone";
  const where = row.by === "rufi_ai" ? "told Rufi AI" : loggedWhere(row.by);
  const late =
    Date.parse(row.receivedAt) - Date.parse(row.loggedAt) >= LATE_MS
      ? `, arrived ${clockTime(row.receivedAt)}`
      : "";
  return `${row.doseAt.slice(11)} ${what} (${where}${late})`;
}

/** One day's mark, by its shape: never by a colour. */
function Mark({
  mark,
  x,
  y,
  r,
}: {
  mark: DayMark;
  x: number;
  y: number;
  r: number;
}) {
  switch (mark) {
    case "taken":
      return <circle className="fill-mark" cx={x} cy={y} r={r - 0.5} />;
    case "skipped":
      return (
        <circle
          className="fill-none stroke-ink"
          strokeWidth={2.25}
          cx={x}
          cy={y}
          r={r}
        />
      );
    case "corrected":
      return (
        <>
          <circle className="fill-ink" cx={x} cy={y} r={r - 2.25} />
          <circle
            className="fill-none stroke-ink"
            strokeWidth={1.5}
            cx={x}
            cy={y}
            r={r + 0.75}
          />
        </>
      );
    case "not_logged":
      return (
        <circle
          className="fill-none stroke-mark-ink"
          strokeWidth={1.5}
          strokeDasharray="2.4 2.4"
          cx={x}
          cy={y}
          r={r - 0.5}
        />
      );
    case "none":
      return <circle className="fill-mark-ink" cx={x} cy={y} r={1} />;
  }
}

const isOdd = ({ mark }: DoseDay) => mark === "skipped" || mark === "corrected";

/** 14 days as dots; only a skipped or corrected day says its date. */
function DoseDots({
  days,
  large = false,
}: {
  days: readonly DoseDay[];
  large?: boolean;
}) {
  const step = large ? 24 : 16;
  const width = step * DAYS;
  const height = large ? 62 : 32;
  const y = large ? 32 : 10;
  const odd = days.filter(isOdd);
  const unlogged = days.filter(({ mark }) => mark === "not_logged");
  const said = [
    ...odd.map(({ day, mark }) => `${NAMES[mark]} on ${dayWords(day)}`),
    ...unlogged.map(({ day }) => `Not logged on ${dayWords(day)}`),
  ];
  return (
    <svg
      role="img"
      aria-label={`Last ${String(DAYS)} days: ${said.length === 0 ? "taken every day" : said.join(", ")}`}
      width={width}
      height={height}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      className="block shrink-0 text-[0.71875rem]"
    >
      {days.map((day, index) => {
        const x = index * step + step / 2;
        const strong = isOdd(day);
        return (
          <g key={day.day}>
            <title>
              {`${dayWords(day.day)} · ${day.rows.length === 0 ? NAMES[day.mark] : day.rows.map(logWords).join(", ")}`}
            </title>
            <rect
              x={index * step}
              width={step}
              height={height}
              className="fill-transparent"
            />
            {large && (
              <text className="fill-muted" x={x} y={13} textAnchor="middle">
                {weekday(day.day).charAt(0)}
              </text>
            )}
            <Mark mark={day.mark} x={x} y={y} r={large ? 7.5 : 5.5} />
            {(large || strong) && (
              <text
                className={strong ? "fill-ink font-semibold" : "fill-muted"}
                x={x}
                y={height - (large ? 4 : 2)}
                textAnchor="middle"
              >
                {Number(day.day.slice(8))}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

function Legend({ days }: { days: readonly string[] }) {
  return (
    <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 px-5 text-xs text-muted">
      {(["taken", "skipped", "corrected", "not_logged"] as const).map(
        (mark) => (
          <span key={mark} className="inline-flex items-center gap-1.5">
            <svg width={18} height={18} aria-hidden>
              <Mark mark={mark} x={9} y={9} r={5.5} />
            </svg>
            {NAMES[mark]}
          </span>
        ),
      )}
      <span className="ml-auto">
        {shortDate(days[0] ?? "")} to {shortDate(days.at(-1) ?? "")}
      </span>
    </p>
  );
}

/** What a medicine is called in lists; its label's name is on its item. */
const nameOf = (row: MedicineUseRow) => row.display_name ?? row.name;

export function MedicinesPage({
  person,
  opened,
}: {
  person: Person;
  /** The medicine open beside the list. */
  opened?: string | undefined;
}) {
  const pages = useRecordPages(person.id, "medicine_use");
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  const navigate = useNavigate();
  const read = useToday(person.id);
  // A read that failed leaves the one before: what it says may be over.
  const today = read.isError ? undefined : read.data;
  const { logs, press } = useDoseLogs(person.id, today);
  const days = today ? daysTo(today.day) : [];
  const doses = useDoses(
    person.id,
    days[0] ?? "",
    today?.day ?? "",
    today !== undefined,
  );
  const logged = doses.data?.doses ?? [];

  const rows = (pages.data?.pages ?? []).flatMap((page) =>
    page.groups.flatMap((group) => group.rows),
  );
  const medicines = rows.filter(
    (row): row is MedicineUseRow => !isBad(row) && row.kind === "medicine_use",
  );
  const due = new Set(today?.doses.map(({ medicine }) => medicine.id));
  const others = medicines.filter((row) => !due.has(row.id));
  const now = others.filter((row) => row.status === "current");
  const before = others.filter((row) => row.status !== "current");
  const taken = today?.doses.filter(
    ({ logged: log }) => log?.state === "taken",
  ).length;

  const ask = (row: RecordRow) => {
    askRufi(person.id, [chipOf(row)]);
  };
  const small = (row: MedicineUseRow) => {
    const { status, date } = cellsOf(row);
    return (
      <ListRow
        key={row.id}
        to={linkOf(person.id, row) ?? {}}
        chosen={row.id === opened}
        title={nameOf(row)}
        sub={row.strength}
        fact={
          row.status === "current"
            ? row.times === undefined
              ? "No set time"
              : "Not today"
            : row.ended
              ? `${status ?? ""} ${dated(row.ended) ?? ""}`
              : [status, date].filter(Boolean).join(" · ")
        }
        onAsk={() => {
          ask(row);
        }}
      />
    );
  };

  return (
    <Panes
      name={`${person.id}/medicines`}
      wideList
      itemName="Medicine"
      onClose={() =>
        void navigate({
          to: "/people/$personId/record/$kind",
          params: { personId: person.id, kind: "medicine_use" },
        })
      }
      item={
        opened === undefined ? undefined : (
          <MedicineItem
            key={opened}
            personId={person.id}
            id={opened}
            today={today}
            logged={logged}
          />
        )
      }
      list={
        <>
          <PageHead
            title="Medicines"
            actions={<RemindersMenu personId={person.id} />}
          >
            {today &&
              `${longDate(today.day)}${today.doses.length > 0 ? ` · ${String(taken)} of ${String(today.doses.length)} taken` : ""}`}
          </PageHead>
          {!read.isPending && (
            <DoseTroubles logs={logs.filter(({ onToday }) => !onToday)} />
          )}
          {[pages, read, doses].map(
            (each, index) =>
              each.error && (
                <div key={index} className="mb-3">
                  <Problem
                    error={each.error}
                    retry={() => void each.refetch()}
                  />
                </div>
              ),
          )}
          {pages.data !== undefined && rows.length === 0 && (
            <EmptyState action={<AskRufiEmpty personId={person.id} />}>
              Nothing here yet.
            </EmptyState>
          )}
          {today && (today.doses.length > 0 || today.upcoming) && (
            <section aria-label="Today">
              {today.doses.length === 0 ? (
                <p className="rounded-xl border border-line bg-surface px-5 py-3 text-muted">
                  Nothing to take today.
                </p>
              ) : (
                <>
                  <ul className="overflow-hidden rounded-xl border border-line bg-surface">
                    {today.doses.map((dose) => (
                      <DoseRow
                        key={`${dose.at}:${dose.medicine.id}`}
                        personId={person.id}
                        dose={dose}
                        days={doseDays(
                          dose.medicine,
                          logged,
                          today.day,
                          dose.at,
                        )}
                        log={logOf(logs, today, dose)}
                        press={(state) => {
                          press(dose, state);
                        }}
                        chosen={dose.medicine.id === opened}
                        onAsk={ask}
                      />
                    ))}
                  </ul>
                  <Legend days={days} />
                </>
              )}
            </section>
          )}
          <Others title="Other medicines" rows={now.map(small)} />
          <Others title="Not taking now" rows={before.map(small)} />
          {rows.filter(isBad).map((row) => (
            <ul key={row.id}>
              <BadRow />
            </ul>
          ))}
          {hasNextPage && (
            <button
              type="button"
              className="mt-3 rounded-md px-5 text-accent-ink"
              disabled={isFetchingNextPage}
              onClick={() => void fetchNextPage()}
            >
              Show more
            </button>
          )}
        </>
      }
    />
  );
}

const longDate = (day: string) => {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return longDay(new Date(y, m - 1, d));
};

function Others({
  title,
  rows,
}: {
  title: string;
  rows: readonly React.ReactNode[];
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title} className="mt-6">
      <h2 className="mb-1.5 text-sm font-semibold">{title}</h2>
      <ul className="overflow-hidden rounded-xl border border-line bg-surface [--row-in:20px] [--row-out:0px]">
        {rows}
      </ul>
    </section>
  );
}

/**
 * A dose of today: its time, its medicine, its 14 days, and Take or Skip.
 * With less room the days go under the name, then the buttons too.
 */
function DoseRow({
  personId,
  dose: { at, past, medicine, logged },
  days,
  log,
  press,
  chosen,
  onAsk,
}: {
  personId: string;
  dose: Today["doses"][number];
  days: readonly DoseDay[];
  log: DoseLogs[number] | undefined;
  press: Parameters<typeof DoseLogged>[0]["press"];
  chosen: boolean;
  onAsk: (medicine: MedicineUseRow) => void;
}) {
  return (
    <li
      className={`relative grid min-h-[76px] grid-cols-[52px_minmax(0,1fr)_auto_176px_32px] items-center gap-x-3 py-3 pr-2 pl-5 before:absolute before:top-0 before:right-4 before:left-20 before:h-px before:bg-line/70 first:before:hidden @max-[820px]:grid-cols-[52px_minmax(0,1fr)_176px_32px] @max-[820px]:gap-y-1.5 @max-[640px]:grid-cols-[48px_minmax(0,1fr)_32px] ${chosen ? "bg-chosen before:hidden [&+li]:before:hidden" : "hover:bg-hover"}`}
    >
      <span className="col-start-1 row-start-1 self-start text-sm leading-5 font-semibold tabular-nums">
        {at}
        {past && <span className="sr-only">, earlier today</span>}
      </span>
      <span className="col-start-2 row-start-1 min-w-0 self-start">
        {/* The whole row opens it; its buttons stand over the link. */}
        <Link
          {...linkOf(personId, medicine)}
          data-row=""
          aria-current={chosen ? "true" : undefined}
          className="text-sm leading-5 font-semibold after:absolute after:inset-0"
        >
          {nameOf(medicine)}
        </Link>
        <span className="mt-0.5 block text-muted">
          {[medicine.strength, untilWords(medicine.until)]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <span className="relative col-start-3 row-start-1 @max-[820px]:col-start-2 @max-[820px]:row-start-2">
        <DoseDots days={days} />
      </span>
      <span className="relative col-start-4 row-start-1 @max-[820px]:col-start-3 @max-[820px]:row-span-2 @max-[640px]:col-span-2 @max-[640px]:col-start-2 @max-[640px]:row-span-1 @max-[640px]:row-start-3 @max-[640px]:justify-self-start">
        <DoseLogged logged={logged} log={log} press={press} />
      </span>
      <AskRufi
        className="col-start-5 row-start-1 size-7 @max-[820px]:col-start-4 @max-[820px]:row-span-2 @max-[640px]:col-start-3 @max-[640px]:row-span-1"
        onClick={() => {
          onAsk(medicine);
        }}
      />
    </li>
  );
}

/** A medicine open beside the list. */
function MedicineItem({
  personId,
  id,
  today,
  logged,
}: {
  personId: string;
  id: string;
  today: Today | undefined;
  logged: readonly DoseLogRow[];
}) {
  const detail = useRecordDetail(personId, "medicine_use", id);
  if (detail.data === undefined) {
    return detail.error ? (
      <Problem error={detail.error} retry={() => void detail.refetch()} />
    ) : null;
  }
  const { row } = detail.data;
  if (isBad(row) || row.kind !== "medicine_use") {
    return <p className="text-muted italic">Can't show this row.</p>;
  }
  const days = today ? doseDays(row, logged, today.day) : [];
  const kept = days.filter(({ rows }) => rows.length > 0).toReversed();
  const { status } = cellsOf(row);
  return (
    <>
      <ItemHead
        title={nameOf(row)}
        onAsk={() => {
          askRufi(personId, [chipOf(row)]);
        }}
      >
        {[row.strength, row.status !== "current" && status]
          .filter(Boolean)
          .join(" · ")}
      </ItemHead>
      {(row.status === "current" ? row.times !== undefined : false) ||
      kept.length > 0 ? (
        <Part title={`Last ${String(DAYS)} days`}>
          <DoseDots days={days} large />
          <ul className="mt-2">
            {days.filter(isOdd).map(({ day, rows }) => (
              <li key={day}>
                <b className="font-semibold">{dayWords(day)}</b> ·{" "}
                {rows.map(logWords).join(", ")}
              </li>
            ))}
          </ul>
          {kept.length > 0 && (
            <details className="mt-1.5 text-muted">
              <summary className="w-fit cursor-pointer rounded-md hover:text-ink">
                Dose log
              </summary>
              <ul className="mt-1.5">
                {kept.map(({ day, rows }) => (
                  <li key={day} className="grid grid-cols-[92px_1fr] gap-x-3">
                    <span>{dayWords(day)}</span>
                    <span className="text-ink">
                      {rows.map(logWords).join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Part>
      ) : null}
      <Facts
        facts={[
          [
            "When",
            [row.times?.join(", "), row.directions].filter(Boolean).join(" · "),
          ],
          ["Label", row.display_name !== undefined && row.name],
          ["Amount", row.amount],
          ["Route", row.route],
          ["For", row.purpose],
          ["Days", row.days_words ?? row.days],
          ["Since", dated(row.started)],
          ["Until", untilWords(row.until)?.replace(/^until /, "")],
          ["Ended", row.ended && printedDate(row.ended.date)],
          ["Reminders", row.times !== undefined && (row.remind ? "On" : "Off")],
        ]}
      />
      <ItemEnds personId={personId} kind="medicine_use" id={row.id} />
    </>
  );
}
