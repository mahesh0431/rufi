// A health thread: a test the person follows, with the condition it is
// about, the medicines taken for it, its visits and what comes next, on one
// timeline. It shows what the record holds side by side and says nothing of
// cause. My Health leads with each thread at a glance.
import type { Person } from "@rufi/contracts";
import type {
  LabTest,
  MedicineUseRow,
  RecordRow,
  ShownRow,
  ThreadPage as Thread,
} from "@rufi/contracts/record";
import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { AskRufi } from "./ask.tsx";
import type { ChartMark, ChartTrack } from "./chart-drawing.ts";
import { Chart, ChartKey, pointsOf, rangeOf } from "./chart.tsx";
import { printedDate } from "./dates.ts";
import { LinkedRow, Part, Unit } from "./panes.tsx";
import { askRufi } from "./panel.ts";
import { useThread, useToday } from "./reads.ts";
import {
  cellsOf,
  chipOf,
  dated,
  isBad,
  linkOf,
  nounOf,
  span,
} from "./record-words.ts";
import { buttonLook, ICON, Problem, Tag } from "./ui.tsx";

/** The records of a list that can be shown. */
export const shownOf = (rows: readonly ShownRow[]) =>
  rows.filter((row): row is RecordRow => !isBad(row));

/** A medicine as people say it: its everyday name and its strength. */
export const medicineName = (row: MedicineUseRow) => cellsOf(row).title;

/** The thread's medicines under the chart, those taken now first. */
const tracksOf = (rows: readonly RecordRow[]): ChartTrack[] =>
  rows
    .filter((row) => row.kind === "medicine_use")
    .toSorted(
      (a, b) =>
        Number(b.status === "current") - Number(a.status === "current") ||
        (a.started?.date ?? "").localeCompare(b.started?.date ?? ""),
    )
    .map((row) => ({
      name: medicineName(row),
      note: span(row.started, row.ended) ?? "",
      ...(row.started !== undefined && { from: row.started.date }),
      ...(row.ended !== undefined && { to: row.ended.date }),
    }));

/** The thread's visits that happened, by why. */
const marksOf = (rows: readonly RecordRow[]): ChartMark[] =>
  rows.flatMap((row) =>
    row.kind === "visit" && row.status === "completed" && row.date
      ? [{ date: row.date.date, name: row.reason ?? cellsOf(row).title }]
      : [],
  );

/** A thread's main test over time, over its medicines and visits. */
function ThreadChart({
  personId,
  thread,
}: {
  personId: string;
  thread: Thread;
}) {
  const today = useToday(personId).data?.day;
  const { main } = thread;
  if (!main || isBad(main.test) || main.test.kind !== "test") return null;
  const records = shownOf(thread.records);
  const range = rangeOf([main.latest]);
  const { name, unit } = main.test;
  return (
    <>
      <ChartKey range={range} />
      <Chart
        title={unit === undefined ? name : `${name} (${unit})`}
        points={pointsOf(main.line)}
        {...(range && { range })}
        marks={marksOf(records)}
        tracks={tracksOf(records)}
        {...(today !== undefined && { today })}
        height={264}
      />
    </>
  );
}

/** On a condition's item: the thread it is part of. */
export function ConditionThread({
  personId,
  threadId,
}: {
  personId: string;
  threadId: string;
}) {
  const thread = useThread(personId, threadId).data;
  const test = thread?.main?.test;
  if (!thread || test === undefined || isBad(test) || test.kind !== "test") {
    return null;
  }
  return (
    <Part title={test.name} note={test.unit}>
      <ThreadChart personId={personId} thread={thread} />
    </Part>
  );
}

function TestLine({ personId, test }: { personId: string; test: LabTest }) {
  const { test: row, latest } = test;
  if (isBad(row) || isBad(latest) || latest.kind !== "result") return null;
  const cells = cellsOf(latest);
  return (
    <LinkedRow
      to={linkOf(personId, row)}
      kind={dated(latest.measured) ?? ""}
      title={cellsOf(row).title}
      fact={
        <span className="flex items-center gap-2">
          {latest.flag !== undefined && <Tag>{latest.flag}</Tag>}
          <b className="font-semibold text-ink">{cells.value}</b>
        </span>
      }
    />
  );
}

/** A record's day, as a timeline puts it. */
const dayOf = (row: RecordRow) =>
  row.kind === "follow_up"
    ? cellsOf(row).date
    : row.kind === "medicine_use"
      ? (span(row.started, row.ended) ?? "")
      : row.kind === "visit"
        ? (dated(row.date) ?? "")
        : (cellsOf(row).date ?? "");

export function ThreadPage({
  person,
  threadId,
}: {
  person: Person;
  threadId: string;
}) {
  const read = useThread(person.id, threadId);
  const back = (
    <Link
      to="/people/$personId/health"
      params={{ personId: person.id }}
      className={`${buttonLook({ look: "quiet" })} -ml-3 text-muted`}
    >
      <ChevronLeft size={ICON} aria-hidden />
      My Health
    </Link>
  );
  if (read.data === undefined) {
    return (
      <div className="mx-auto max-w-[1160px] px-gutter pt-4">
        {back}
        {read.error && (
          <Problem error={read.error} retry={() => void read.refetch()} />
        )}
      </div>
    );
  }
  const thread = read.data;
  const { main, tests, next } = thread;
  const records = shownOf(thread.records);
  if (isBad(thread.thread) || thread.thread.kind !== "thread") {
    return (
      <div className="mx-auto max-w-[1160px] px-gutter pt-4">
        {back}
        <p className="text-muted italic">Can't show this row.</p>
      </div>
    );
  }
  const row = thread.thread;
  const latest =
    main?.latest && !isBad(main.latest) && main.latest.kind === "result"
      ? main.latest
      : undefined;
  const conditions = shownOf(thread.conditions);
  return (
    <div className="mx-auto max-w-[1160px] px-gutter pt-4 pb-8">
      {back}
      <header data-page-head="" className="mt-1 pr-11">
        <h1 className="flex items-center gap-2 text-2xl leading-[30px] font-bold tracking-tight">
          {row.name}
          <AskRufi
            className="opacity-100"
            onClick={() => {
              askRufi(person.id, [chipOf(row)]);
            }}
          />
        </h1>
        <p className="mt-0.5 text-sm text-muted">
          {conditions
            .map((condition) =>
              condition.kind === "condition" && condition.recognised
                ? `${condition.name}, since ${printedDate(condition.recognised.date)}`
                : cellsOf(condition).title,
            )
            .join(" · ")}
        </p>
      </header>
      <section
        aria-label="Over time"
        className="mt-5 rounded-xl border border-line bg-surface px-5 pt-4 pb-3"
      >
        {latest && main && (
          <p className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <strong className="text-[2.25rem] leading-10 font-bold tracking-tight tabular-nums">
              {latest.value}
            </strong>
            <Unit>{latest.unit}</Unit>
            {latest.flag !== undefined && <Tag>{latest.flag}</Tag>}
            <span className="text-sm text-muted">
              {isBad(main.test) ? "" : cellsOf(main.test).title} ·{" "}
              {dated(latest.measured)}
            </span>
          </p>
        )}
        <ThreadChart personId={person.id} thread={thread} />
      </section>
      {tests.length > 0 && (
        <Part title="Tests">
          <ul className="border-b border-line/70">
            {tests.map((test) => (
              <TestLine key={test.test.id} personId={person.id} test={test} />
            ))}
          </ul>
        </Part>
      )}
      {next && !isBad(next) && (
        <Part title="Next">
          <ul className="border-b border-line/70">
            <LinkedRow
              to={linkOf(person.id, next)}
              kind={nounOf(next)}
              title={
                next.kind === "visit" && next.reason !== undefined
                  ? next.reason
                  : cellsOf(next).title
              }
              fact={dayOf(next)}
            />
          </ul>
        </Part>
      )}
      <Part title="In this thread">
        <ul className="border-b border-line/70">
          {records
            .filter((record) => record.id !== next?.id)
            .map((record) => (
              <LinkedRow
                key={record.id}
                to={linkOf(person.id, record)}
                kind={nounOf(record)}
                title={
                  record.kind === "visit" && record.reason !== undefined
                    ? record.reason
                    : cellsOf(record).title
                }
                fact={dayOf(record)}
              />
            ))}
        </ul>
      </Part>
    </div>
  );
}
