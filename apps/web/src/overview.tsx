// Focus at `/`: anchored strictly to today and coming up.
// Five calm daily blocks: Today's doses, Needs you, Coming up, Today's pulse
// (synced summary tiles navigating to Signals), and Recent saves.
// Historical Day/Week/Month controls live in Signals; the record index lives in My Health.
import type { Person } from "@rufi/contracts";
import type { HealthHistoryDay } from "@rufi/contracts/devices";
import type { RecentChange } from "@rufi/contracts/record";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, FileUp, MessageCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AskRufi } from "./ask.tsx";
import { dayLine, printedTime } from "./dates.ts";
import { whenDue } from "./follow-ups.tsx";
import { askRufi, openPanel } from "./panel.ts";
import { useHealthHistory, useOverview, useToday } from "./reads.ts";
import {
  formatDayShort,
  formatSleep,
  formatWorkoutLabel,
  localIsoDate,
  MiniChart,
  plural,
  shiftDays,
  SignalMetricCard,
} from "./signals.tsx";
import { DoseLogged } from "./today.tsx";
import { Receipt } from "./transcript.tsx";
import { buttonLook, ICON, Problem } from "./ui.tsx";

export function OverviewPage({ person }: { person: Person }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => {
      setNow(new Date());
    };
    const timer = setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const localToday = localIsoDate(now);
  const pulseFrom = useMemo(() => shiftDays(localToday, -8), [localToday]);
  const overview = useOverview(person.id);
  const health = useHealthHistory(person.id, pulseFrom);
  const todayDoses = useToday(person.id);

  const data = overview.data;
  const history = health.data;
  const todayStr = history?.to ?? localToday;

  const dayMap = useMemo(() => {
    const map = new Map<string, HealthHistoryDay>();
    for (const day of history?.days ?? []) map.set(day.date, day);
    return map;
  }, [history]);

  const pulse = useMemo(() => {
    const current = dayMap.get(todayStr);
    const trail = Array.from({ length: 7 }, (_, i) =>
      dayMap.get(shiftDays(todayStr, i - 6)),
    );
    const nap = current?.sleepNapMin ?? null;
    const workoutNote =
      current && current.workoutCount > 0
        ? [
            plural(current.workoutCount, "workout", "workouts"),
            current.topWorkout && formatWorkoutLabel(current.topWorkout),
          ]
            .filter(Boolean)
            .join(" · ")
        : "Today";
    return {
      sleep: current?.sleepAsleepMin ?? null,
      nap,
      rhr: current?.restingHrBpm ?? null,
      steps: current?.steps ?? null,
      energy: current?.activeEnergyKcal ?? null,
      sleepSeries: trail.map((d) => d?.sleepAsleepMin ?? null),
      rhrSeries: trail.map((d) => d?.restingHrBpm ?? null),
      stepsSeries: trail.map((d) => d?.steps ?? null),
      energySeries: trail.map((d) => d?.activeEnergyKcal ?? null),
      workoutNote,
    };
  }, [dayMap, todayStr]);

  const synced = history?.lastSyncAt
    ? new Date(history.lastSyncAt).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;
  const hasPulse =
    history !== undefined &&
    (history.hasSource ||
      history.days.some(
        (d) =>
          d.sleepAsleepMin !== null ||
          d.restingHrBpm !== null ||
          d.steps !== null ||
          d.activeEnergyKcal !== null ||
          d.workoutCount > 0,
      ));

  const dosesDay = todayDoses.data;
  const doses = dosesDay?.doses ?? [];
  const showDoses = dosesDay !== undefined && doses.length > 0;
  const takenCount = doses.filter((d) => d.logged?.state === "taken").length;

  const pendingDocuments = data?.needsYou.documents ?? [];
  const allFollowUps = data?.needsYou.followUps ?? [];
  const dueFollowUps = allFollowUps.filter(
    (item) => item.state !== "coming_up",
  );
  const upcomingFollowUps = allFollowUps.filter(
    (item) => item.state === "coming_up",
  );
  const hasNeedsYou = pendingDocuments.length > 0 || dueFollowUps.length > 0;
  const hasComingUp = upcomingFollowUps.length > 0;
  const hasRecent = (data?.recent.length ?? 0) > 0;

  const isEmpty =
    data !== undefined &&
    !todayDoses.isPending &&
    !health.isPending &&
    !showDoses &&
    !hasNeedsYou &&
    !hasComingUp &&
    !hasPulse &&
    !hasRecent;

  return (
    <div className="@container mx-auto max-w-[920px] px-6 pt-6 pb-10">
      <div className="mb-4">
        <h1 className="text-[1.375rem] leading-tight font-bold tracking-[-0.02em]">
          Focus
        </h1>
        <p className="mt-0.5 text-xs text-muted">
          {formatDayShort(todayStr)}
          {synced && ` · Last synced ${synced}`}
        </p>
      </div>

      {data === undefined ? (
        overview.error && (
          <Problem
            error={overview.error}
            retry={() => void overview.refetch()}
          />
        )
      ) : isEmpty ? (
        <section
          aria-label="Get started"
          className="rounded-[14px] border border-line bg-surface px-5 py-5"
        >
          <h2 className="text-[0.9375rem] font-semibold text-ink">
            Nothing waiting today
          </h2>
          <p className="mt-1 max-w-md text-xs text-muted">
            Tell Rufi something or add a document to start your health record.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                openPanel();
              }}
              className={buttonLook({ look: "main" })}
            >
              <MessageCircle size={ICON} aria-hidden />
              Tell Rufi something
            </button>
            <Link
              to="/people/$personId/documents"
              params={{ personId: person.id }}
              className={buttonLook({ look: "plain" })}
            >
              <FileUp size={ICON} aria-hidden />
              Add a document
            </Link>
            <Link
              to="/people/$personId/health"
              params={{ personId: person.id }}
              className={buttonLook({ look: "quiet" })}
            >
              Open My Health
            </Link>
          </div>
        </section>
      ) : (
        <div className="flex flex-col gap-3.5">
          {/* 1. Today's doses */}
          {showDoses && (
            <section
              aria-labelledby="todays-doses"
              className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 id="todays-doses" className="text-[0.8125rem] font-bold">
                  Today's doses
                </h2>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[0.6875rem] font-semibold text-accent-ink tabular-nums">
                    {takenCount} / {doses.length}
                  </span>
                  <Link
                    to="/people/$personId/record/$kind"
                    params={{ personId: person.id, kind: "medicine_use" }}
                    className="text-xs font-medium text-muted transition-colors hover:text-ink"
                  >
                    Medicines
                  </Link>
                </div>
              </div>
              <ul>
                {doses.map((dose) => (
                  <li
                    key={`${dosesDay.day}T${dose.at}:${dose.medicine.id}`}
                    className={`flex flex-wrap items-center justify-between gap-2 border-t border-line py-2 first:border-t-0 first:pt-0 last:pb-0 ${
                      dose.past ? "text-muted" : ""
                    }`}
                  >
                    <span className="min-w-0">
                      <strong className="mr-1.5 font-semibold tabular-nums">
                        {dose.at}
                      </strong>
                      <span className="font-medium text-ink">
                        {[dose.medicine.name, dose.medicine.strength]
                          .filter(Boolean)
                          .join(" ")}
                      </span>
                    </span>
                    <DoseLogged
                      personId={person.id}
                      day={dosesDay.day}
                      dose={dose}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* 2. Needs you + 3. Coming up */}
          {(hasNeedsYou || hasComingUp) && (
            <div className="grid grid-cols-1 gap-3.5 @[660px]:grid-cols-2">
              {hasNeedsYou && (
                <section
                  aria-labelledby="needs-you"
                  className={`rounded-[14px] border border-line bg-surface px-3.5 py-3 ${
                    !hasComingUp ? "@[660px]:col-span-2" : ""
                  }`}
                >
                  <h2
                    id="needs-you"
                    className="mb-2 text-[0.8125rem] font-bold"
                  >
                    Needs you
                  </h2>
                  <ul>
                    {pendingDocuments.map((document) => (
                      <li
                        key={document.id}
                        className="flex items-center gap-2 border-t border-line py-2 first:border-t-0 first:pt-0 last:pb-0"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="font-semibold">{document.name}</span>{" "}
                          <span className="text-xs text-muted">
                            ·{" "}
                            {document.state === "unread_pages"
                              ? "couldn't be read · try a clearer scan"
                              : [
                                  `${String(document.results)} ${document.results === 1 ? "result" : "results"} read, not saved`,
                                  document.toCheck > 0 &&
                                    `${String(document.toCheck)} to check`,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                          </span>
                        </span>
                        <AskRufi
                          aria-label={`Ask Rufi about this document: ${document.name}`}
                          onClick={() => {
                            askRufi(person.id, [
                              {
                                pointer: { type: "document", id: document.id },
                                label: document.name,
                                detail: "",
                              },
                            ]);
                          }}
                        />
                        <Link
                          to="/people/$personId/documents/$documentId"
                          params={{
                            personId: person.id,
                            documentId: document.id,
                          }}
                          aria-label={`Open ${document.name}`}
                          className={buttonLook({ look: "quiet" })}
                        >
                          <ArrowUpRight size={ICON} aria-hidden />
                          Open
                        </Link>
                      </li>
                    ))}
                    {dueFollowUps.map(({ state, followUp }) => (
                      <li
                        key={followUp.id}
                        className="flex items-center gap-2 border-t border-line py-2 first:border-t-0 first:pt-0 last:pb-0"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="font-semibold">
                            {followUp.title}
                          </span>{" "}
                          <span className="text-xs text-muted">
                            ·{" "}
                            {lower(
                              whenDue(
                                state,
                                followUp.due,
                                new Date(overview.dataUpdatedAt),
                              ).replace(" · ", ", "),
                            )}
                          </span>
                        </span>
                        <AskRufi
                          aria-label={`Ask Rufi about this follow-up: ${followUp.title}`}
                          onClick={() => {
                            askRufi(person.id, [
                              {
                                pointer: {
                                  type: "record",
                                  kind: "follow_up",
                                  id: followUp.id,
                                },
                                label: followUp.title,
                                detail: "",
                              },
                            ]);
                          }}
                        />
                        <Link
                          to="/people/$personId/follow-ups"
                          params={{ personId: person.id }}
                          search={{ open: followUp.id }}
                          aria-label={`Open ${followUp.title}`}
                          className={buttonLook({ look: "quiet" })}
                        >
                          <ArrowUpRight size={ICON} aria-hidden />
                          Open
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {hasComingUp && (
                <section
                  aria-labelledby="coming-up"
                  className={`rounded-[14px] border border-line bg-surface px-3.5 py-3 ${
                    !hasNeedsYou ? "@[660px]:col-span-2" : ""
                  }`}
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h2 id="coming-up" className="text-[0.8125rem] font-bold">
                      Coming up
                    </h2>
                    <Link
                      to="/people/$personId/follow-ups"
                      params={{ personId: person.id }}
                      className="text-xs font-medium text-muted transition-colors hover:text-ink"
                    >
                      All follow-ups
                    </Link>
                  </div>
                  <ul>
                    {upcomingFollowUps.map(({ state, followUp }) => (
                      <li
                        key={followUp.id}
                        className="flex items-center gap-2 border-t border-line py-2 first:border-t-0 first:pt-0 last:pb-0"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="font-semibold">
                            {followUp.title}
                          </span>{" "}
                          <span className="text-xs text-muted">
                            ·{" "}
                            {lower(
                              whenDue(
                                state,
                                followUp.due,
                                new Date(overview.dataUpdatedAt),
                              ).replace(" · ", ", "),
                            )}
                          </span>
                        </span>
                        <AskRufi
                          aria-label={`Ask Rufi about this follow-up: ${followUp.title}`}
                          onClick={() => {
                            askRufi(person.id, [
                              {
                                pointer: {
                                  type: "record",
                                  kind: "follow_up",
                                  id: followUp.id,
                                },
                                label: followUp.title,
                                detail: "",
                              },
                            ]);
                          }}
                        />
                        <Link
                          to="/people/$personId/follow-ups"
                          params={{ personId: person.id }}
                          search={{ open: followUp.id }}
                          aria-label={`Open ${followUp.title}`}
                          className={buttonLook({ look: "quiet" })}
                        >
                          <ArrowUpRight size={ICON} aria-hidden />
                          Open
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}

          {/* 4. Today's pulse — compact synced tiles navigating into Signals */}
          {hasPulse && (
            <section aria-labelledby="todays-pulse">
              <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
                <h2 id="todays-pulse" className="text-[0.8125rem] font-bold">
                  Today's pulse
                </h2>
                <Link
                  to="/people/$personId/signals"
                  params={{ personId: person.id }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink hover:underline"
                >
                  Signals
                  <ArrowUpRight size={12} aria-hidden />
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-2.5 @[620px]:grid-cols-4">
                <Link
                  to="/people/$personId/signals"
                  params={{ personId: person.id }}
                  className="block rounded-[14px] transition-opacity hover:opacity-90"
                >
                  <SignalMetricCard
                    label="Main sleep"
                    dotClass="bg-chart-1"
                    value={formatSleep(pulse.sleep)}
                    footer={
                      pulse.nap !== null && pulse.nap > 0
                        ? `+ ${String(Math.round(pulse.nap))}m nap`
                        : "Today"
                    }
                    chart={
                      <MiniChart
                        values={pulse.sleepSeries}
                        colorVar="var(--chart-1)"
                        kind="bars"
                      />
                    }
                  />
                </Link>
                <Link
                  to="/people/$personId/signals"
                  params={{ personId: person.id }}
                  className="block rounded-[14px] transition-opacity hover:opacity-90"
                >
                  <SignalMetricCard
                    label="Steps"
                    dotClass="bg-chart-2"
                    value={
                      pulse.steps === null
                        ? "—"
                        : Math.round(pulse.steps).toLocaleString("en-US")
                    }
                    footer="Today"
                    chart={
                      <MiniChart
                        values={pulse.stepsSeries}
                        colorVar="var(--chart-2)"
                        kind="bars"
                      />
                    }
                  />
                </Link>
                <Link
                  to="/people/$personId/signals"
                  params={{ personId: person.id }}
                  className="block rounded-[14px] transition-opacity hover:opacity-90"
                >
                  <SignalMetricCard
                    label="Resting HR"
                    dotClass="bg-chart-3"
                    value={
                      pulse.rhr === null ? "—" : String(Math.round(pulse.rhr))
                    }
                    unit={pulse.rhr === null ? undefined : "bpm"}
                    footer="Today"
                    chart={
                      <MiniChart
                        values={pulse.rhrSeries}
                        colorVar="var(--chart-3)"
                        kind="line"
                      />
                    }
                  />
                </Link>
                <Link
                  to="/people/$personId/signals"
                  params={{ personId: person.id }}
                  className="block rounded-[14px] transition-opacity hover:opacity-90"
                >
                  <SignalMetricCard
                    label="Active Energy"
                    dotClass="bg-chart-5"
                    value={
                      pulse.energy === null
                        ? "—"
                        : Math.round(pulse.energy).toLocaleString("en-US")
                    }
                    unit={pulse.energy === null ? undefined : "kcal"}
                    footer={pulse.workoutNote}
                    chart={
                      <MiniChart
                        values={pulse.energySeries}
                        colorVar="var(--chart-5)"
                        kind="bars"
                      />
                    }
                  />
                </Link>
              </div>
            </section>
          )}

          {/* 5. Recent saves */}
          {hasRecent && (
            <section
              aria-labelledby="recent-saves"
              className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
            >
              <h2 id="recent-saves" className="mb-2 text-[0.8125rem] font-bold">
                Recent saves
              </h2>
              <ul>
                {data.recent.map((change) => (
                  <RecentView key={change.id} change={change} now={now} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

/** Words that follow a dot: "Due this month" → "due this month". */
const lower = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

/**
 * A receipt's first line as plain words: where a save from a document
 * came from ("Saved from …"), or its first change and how many more.
 */
function summaryOf(receipt: string): string {
  const plain = (line: string) =>
    line
      .replace(/^- /, "")
      .replace(/\\(.)|\*/g, (_, kept?: string) => kept ?? "");
  const lines = receipt
    .split("\n")
    .filter((line) => line.trim() !== "" && plain(line) !== "Saved");
  const [first, ...rest] = lines;
  if (first === undefined) return "Saved";
  if (!first.startsWith("- ") || rest.length === 0) return plain(first);
  return `${plain(first)} · and ${String(rest.length)} more`;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** When a save was: "Today 01:45", "Yesterday 18:02", else "18:31 on 3 Sep 2026". */
export function savedAt(iso: string, now: Date): string {
  const day = dayLine(iso, now);
  if (day !== "Today" && day !== "Yesterday") {
    return printedTime(iso).replace(/^at /, "");
  }
  const at = new Date(iso);
  return `${day} ${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

/** One recent save: its summary and when, opening the receipt in full. */
function RecentView({ change, now }: { change: RecentChange; now: Date }) {
  return (
    <li className="border-t border-line py-2 first:border-t-0 first:pt-0 last:pb-0">
      <details>
        <summary className="flex cursor-pointer gap-2 text-xs">
          <span className="w-28 shrink-0 text-muted">
            {savedAt(change.at, now)}
          </span>
          <span className="min-w-0 flex-1 truncate text-ink">
            {summaryOf(change.receipt)}
          </span>
        </summary>
        <div className="mt-2 rounded-lg border border-line bg-side px-3 py-2">
          <Receipt text={change.receipt} />
        </div>
      </details>
    </li>
  );
}
