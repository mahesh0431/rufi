// My Health: the person's threads, each with its latest value and what comes
// next, then today's signals, then what stands outside a thread. A person
// with no threads sees their labs and medicines instead. Every part opens
// its page; what the sidebar already leads to isn't said twice.
import type { Person } from "@rufi/contracts";
import type { DeviceMetricKey } from "@rufi/contracts/home";
import type {
  PageKind,
  RecordRow,
  ThreadSummary,
  Today,
} from "@rufi/contracts/record";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { AskRufiEmpty } from "./ask.tsx";
import { MiniChart, pointsOf, rangeOf } from "./chart.tsx";
import { shortDate } from "./dates.ts";
import { PageHead, Unit } from "./panes.tsx";
import {
  useDeviceOverview,
  useLabResults,
  useOverview,
  useProfile,
  useRecordPages,
  useThreads,
  useToday,
  useVitals,
} from "./reads.ts";
import { KIND_TITLES } from "./record-kinds.ts";
import { cellsOf, isBad, join, linkOf, wordsOf } from "./record-words.ts";
import { formatSignalNumber } from "./signal-catalog.ts";
import { MiniDays } from "./signals/cards.tsx";
import { avgOf } from "./signals/format.ts";
import { medicineName, shownOf } from "./threads.tsx";
import { clockTime } from "./today.tsx";
import { EmptyState, Problem, Tag } from "./ui.tsx";
import { newestOf } from "./vitals.tsx";

const SHEET = "rounded-xl border border-line bg-surface";

/** Where today's doses of a medicine stand: "Taken 06:07", or the next time. */
function doseWords(today: Today | undefined, medicineId: string) {
  const doses =
    today?.doses.filter(({ medicine }) => medicine.id === medicineId) ?? [];
  const next = doses.find(({ logged }) => logged === undefined);
  if (next) return next.at;
  const last = doses.at(-1)?.logged;
  if (!last) return undefined;
  if (last.state !== "taken") return "Skipped";
  return last.takenAt === undefined
    ? "Taken"
    : `Taken ${clockTime(last.takenAt)}`;
}

/** What a thread is about: "Hypothyroidism, since 2018". */
function aboutWords(rows: readonly RecordRow[]) {
  const [condition] = rows;
  if (condition?.kind !== "condition") return "";
  const since = condition.recognised?.date.slice(0, 4);
  return since === undefined
    ? condition.name
    : `${condition.name}, since ${since}`;
}

/** What comes next in a thread, and when. */
function nextWords(row: RecordRow): readonly [string, string | undefined] {
  const { title } = cellsOf(row);
  if (row.kind === "visit") {
    return [
      row.doctor ?? row.reason ?? title,
      row.date && shortDate(row.date.date),
    ];
  }
  const due = row.kind === "follow_up" ? row.due : undefined;
  return [
    title,
    due === undefined
      ? undefined
      : due === "next_visit"
        ? "Next visit"
        : shortDate(due.date),
  ];
}

function TwoEnds({
  left,
  right,
}: {
  left: string;
  right?: string | undefined;
}) {
  return (
    <span className="flex items-baseline justify-between gap-3">
      <span className="line-clamp-2 min-w-0">{left}</span>
      {right !== undefined && (
        <span className="shrink-0 text-muted tabular-nums">{right}</span>
      )}
    </span>
  );
}

/** A thread at a glance, opening it. */
function ThreadCard({
  personId,
  thread: { thread, main, conditions, medicines, next },
  today,
}: {
  personId: string;
  thread: ThreadSummary;
  today: Today | undefined;
}) {
  if (isBad(thread) || thread.kind !== "thread") return null;
  const latest =
    main?.latest && !isBad(main.latest) && main.latest.kind === "result"
      ? main.latest
      : undefined;
  // The thread's own order: the medicine it was made with comes first.
  const taken = shownOf(medicines).filter((row) => row.kind === "medicine_use");
  const medicine = thread.members
    .flatMap(({ id }) => taken.find((row) => row.id === id) ?? [])
    .at(0);
  return (
    <li className="min-w-0">
      <Link
        to="/people/$personId/threads/$threadId"
        params={{ personId, threadId: thread.id }}
        className={`${SHEET} flex h-full flex-col px-4 pt-3.5 pb-4 transition-colors hover:border-mark-ink`}
      >
        <h2 className="text-base leading-[22px] font-semibold">
          {thread.name}
        </h2>
        <span className="truncate text-muted">
          {aboutWords(shownOf(conditions))}
        </span>
        {latest && main && (
          <>
            <span className="mt-3 flex flex-wrap items-baseline gap-x-1.5">
              <strong className="text-[1.625rem] leading-8 font-bold tracking-tight tabular-nums">
                {latest.value}
              </strong>
              <Unit>{latest.unit}</Unit>
              {latest.flag !== undefined && (
                <span className="self-center">
                  <Tag>{latest.flag}</Tag>
                </span>
              )}
              <span className="ml-auto text-xs text-muted">
                {isBad(main.test) ? "" : cellsOf(main.test).title}
              </span>
            </span>
            <span className="my-2 block">
              <MiniChart
                points={pointsOf(main.line)}
                range={rangeOf(
                  [main.latest],
                  isBad(main.test) || main.test.kind !== "test"
                    ? undefined
                    : main.test.unit,
                )}
                width={236}
                height={84}
                className="h-auto w-full"
              />
            </span>
          </>
        )}
        <span className="mt-auto flex flex-col gap-1.5 pt-1">
          {medicine && (
            <TwoEnds
              left={medicineName(medicine)}
              right={doseWords(today, medicine.id)}
            />
          )}
          {next && !isBad(next) && (
            <TwoEnds left={nextWords(next)[0]} right={nextWords(next)[1]} />
          )}
        </span>
      </Link>
    </li>
  );
}

const SIGNALS = [
  ["sleep", "Sleep", "bars"],
  ["resting_heart_rate", "Resting HR", "line"],
  ["steps", "Steps", "bars"],
  ["active_energy", "Active energy", "bars"],
] as const satisfies readonly (readonly [
  DeviceMetricKey,
  string,
  "bars" | "line",
])[];

/** Four signals and their last seven days. Nothing while none has come. */
function SignalStrip({ personId }: { personId: string }) {
  const devices = useDeviceOverview(personId).data;
  const cells = SIGNALS.flatMap(([key, name, kind]) => {
    const metric = devices?.metrics.find((each) => each.key === key);
    const days = metric?.days ?? [];
    const last = days.findLast(({ value }) => value !== null);
    return last ? [{ key, name, kind, days, last }] : [];
  });
  if (devices === undefined || cells.length === 0) return null;
  return (
    <Sheet
      title="Signals"
      note={
        cells.some(({ last }) => last.date === devices.today)
          ? "Today"
          : undefined
      }
      to={{ to: "/people/$personId/signals", params: { personId } }}
    >
      <ul className="grid grid-cols-1 gap-px overflow-hidden bg-line/70 @[460px]:grid-cols-2 @[880px]:grid-cols-4">
        {cells.map(({ key, name, kind, days, last }) => {
          const shown = formatSignalNumber(key, last.value);
          const usual = avgOf(days.map(({ value }) => value));
          return (
            <li key={key} className="bg-surface">
              <Link
                to="/people/$personId/signals/$metric"
                params={{ personId, metric: key }}
                className="block h-full px-4 pt-2 pb-3.5 transition-colors hover:bg-hover"
              >
                <span className="flex justify-between gap-2 text-muted">
                  {name}
                  {last.date !== devices.today && (
                    <span>{shortDate(last.date)}</span>
                  )}
                </span>
                <span className="flex items-baseline gap-1">
                  <strong className="text-[1.375rem] leading-[30px] font-bold tracking-tight tabular-nums">
                    {shown.value}
                  </strong>
                  <Unit>{shown.unit}</Unit>
                </span>
                <MiniDays
                  values={days.map(({ value }) => value)}
                  kind={kind}
                  className="mt-2 h-10"
                />
                <span className="mt-2 block text-xs text-muted">
                  7-day average {formatSignalNumber(key, usual).value}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

/** A part of the page: its heading opens the page it is from. */
function Sheet({
  title,
  note,
  to,
  children,
}: {
  title: string;
  note?: string | undefined;
  to: LinkProps;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className={`${SHEET} overflow-hidden`}>
      <h2>
        <Link
          {...to}
          className="flex h-11 items-center gap-2 px-4 text-sm font-semibold transition-colors hover:bg-hover"
        >
          {title}
          {note !== undefined && (
            <span className="text-xs font-normal text-muted">{note}</span>
          )}
          <ChevronRight
            size={14}
            aria-hidden
            className="ml-auto text-mark-ink"
          />
        </Link>
      </h2>
      {children}
    </section>
  );
}

function Line({
  to,
  title,
  sub,
  fact,
}: {
  to: LinkProps | undefined;
  title: ReactNode;
  sub?: string | undefined;
  fact?: ReactNode;
}) {
  return (
    <li>
      <Link
        {...to}
        className="flex min-h-10 items-center gap-3 px-4 py-1.5 transition-colors hover:bg-hover"
      >
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          {sub !== undefined && sub !== "" && (
            <span className="line-clamp-2 text-xs text-muted">{sub}</span>
          )}
        </span>
        {fact !== undefined && (
          <span className="shrink-0 text-right whitespace-nowrap text-muted tabular-nums">
            {fact}
          </span>
        )}
      </Link>
    </li>
  );
}

const kindPage = (personId: string, kind: PageKind): LinkProps => ({
  to: "/people/$personId/record/$kind",
  params: { personId, kind },
});

const ROWS = 3;

/** A kind's records that matter now, or its newest. Nothing while it is empty. */
function KindSheet({ personId, kind }: { personId: string; kind: PageKind }) {
  const pages = useRecordPages(personId, kind).data?.pages;
  const rows = shownOf(
    pages?.flatMap(({ groups }) => groups.flatMap((group) => group.rows)) ?? [],
  );
  const now = rows.filter(
    (row) =>
      (row.kind === "symptom" && row.status === "ongoing") ||
      (row.kind === "allergy" && row.status === "active") ||
      (row.kind === "medicine_use" && row.status === "current"),
  );
  const shown = (now.length > 0 ? now : rows).slice(0, ROWS);
  if (shown.length === 0) return null;
  return (
    <Sheet
      title={KIND_TITLES[kind]}
      note={
        kind === "symptom" && now.length > 0
          ? `${String(now.length)} ongoing`
          : undefined
      }
      to={kindPage(personId, kind)}
    >
      <ul className="pb-2">
        {shown.map((row) => {
          const { title, sub, fact } = wordsOf(row);
          return (
            <Line
              key={row.id}
              to={linkOf(personId, row)}
              title={title}
              sub={row.kind === "medicine_use" ? row.directions : sub}
              fact={
                row.kind === "visit" && row.date
                  ? shortDate(row.date.date.slice(0, 10))
                  : row.kind === "symptom" && row.onset
                    ? shortDate(row.onset.date)
                    : row.kind === "medicine_use"
                      ? undefined
                      : fact
              }
            />
          );
        })}
      </ul>
    </Sheet>
  );
}

function VitalsSheet({ personId }: { personId: string }) {
  const vitals = useVitals(personId).data?.vitals ?? [];
  if (vitals.length === 0) return null;
  return (
    <Sheet title="Vitals" to={kindPage(personId, "measurement")}>
      <ul className="pb-2">
        {vitals.slice(0, ROWS).map((vital) => {
          const newest = newestOf(vital);
          return (
            <Line
              key={vital.key}
              to={{
                ...kindPage(personId, "measurement"),
                search: { open: vital.key },
              }}
              title={vital.name}
              sub={[newest?.where, newest?.date && shortDate(newest.date)]
                .filter(Boolean)
                .join(", ")}
              fact={
                newest && (
                  <span className="text-sm font-semibold text-ink">
                    {newest.text} <Unit>{newest.unit}</Unit>
                  </span>
                )
              }
            />
          );
        })}
      </ul>
    </Sheet>
  );
}

/** For a person with no threads: the newest of their labs. */
function LabsSheet({ personId }: { personId: string }) {
  const tests = (useLabResults(personId).data?.sections ?? [])
    .flatMap((section) => section.tests)
    .flatMap(({ test, latest }) =>
      isBad(test) || isBad(latest) || latest.kind !== "result"
        ? []
        : [{ test, latest }],
    )
    .toSorted((a, b) =>
      (b.latest.measured?.date ?? "").localeCompare(
        a.latest.measured?.date ?? "",
      ),
    );
  if (tests.length === 0) return null;
  return (
    <Sheet title="Labs" to={kindPage(personId, "lab_result")}>
      <ul className="pb-2">
        {tests.slice(0, ROWS).map(({ test, latest }) => (
          <Line
            key={test.id}
            to={linkOf(personId, test)}
            title={cellsOf(test).title}
            sub={latest.measured && shortDate(latest.measured.date)}
            fact={
              <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                {latest.flag !== undefined && <Tag>{latest.flag}</Tag>}
                <span>
                  {latest.value} <Unit>{latest.unit}</Unit>
                </span>
              </span>
            }
          />
        ))}
      </ul>
    </Sheet>
  );
}

/** "54 years · B+ · 159 cm", from the profile. */
function profileWords(profile: ReturnType<typeof useProfile>["data"]) {
  if (!profile) return undefined;
  const { age, values } = profile;
  const years =
    age == null
      ? undefined
      : age[0] === age[1]
        ? `${String(age[0])} years`
        : `${age.map(String).join("–")} years`;
  return [
    years,
    values.blood_group?.replace("-", "−"),
    values.height && join(String(values.height.value), values.height.unit),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function MyHealthPage({ person }: { person: Person }) {
  const threads = useThreads(person.id);
  const today = useToday(person.id).data;
  const profile = useProfile(person.id).data;
  const shown = threads.data ?? [];
  return (
    <div className="mx-auto max-w-[1160px] px-gutter pb-24">
      <div className="@container">
        <PageHead title="My Health">{profileWords(profile)}</PageHead>
        {threads.error && (
          <Problem error={threads.error} retry={() => void threads.refetch()} />
        )}
        <div className="flex flex-col gap-4">
          {shown.length > 0 && (
            <ul
              aria-label="Health threads"
              className="grid grid-cols-1 gap-4 @[520px]:grid-cols-2 @[880px]:grid-cols-4"
            >
              {shown.map((thread) => (
                <ThreadCard
                  key={thread.thread.id}
                  personId={person.id}
                  thread={thread}
                  today={today}
                />
              ))}
            </ul>
          )}
          <SignalStrip personId={person.id} />
          <div className="grid grid-cols-1 items-start gap-4 @[520px]:grid-cols-2 @[880px]:grid-cols-4">
            {threads.data?.length === 0 && (
              <>
                <LabsSheet personId={person.id} />
                <KindSheet personId={person.id} kind="medicine_use" />
              </>
            )}
            <KindSheet personId={person.id} kind="symptom" />
            <KindSheet personId={person.id} kind="allergy" />
            <VitalsSheet personId={person.id} />
            <KindSheet personId={person.id} kind="visit" />
          </div>
          <NothingYet personId={person.id} />
        </div>
      </div>
    </div>
  );
}

/** A new record: every other part of the page is empty. */
function NothingYet({ personId }: { personId: string }) {
  const overview = useOverview(personId).data;
  const devices = useDeviceOverview(personId).data;
  if (!overview || !devices) return null;
  const some =
    overview.tiles.some(
      (tile) => tile.count > 0 || tile.noneKnown !== undefined,
    ) || devices.metrics.some(({ latest }) => latest !== null);
  return some ? null : (
    <EmptyState action={<AskRufiEmpty personId={personId} />}>
      Nothing here yet.
    </EmptyState>
  );
}
