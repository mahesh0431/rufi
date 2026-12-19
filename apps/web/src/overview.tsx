// Focus follows the person’s layout. A signal only shows the reporting day’s data.
import { moveFocus } from "./focus-order.ts";
import { blockName, FocusGrid } from "./focus.tsx";
import type { Person } from "@rufi/contracts";
import type { DeviceOverviewSchema } from "@rufi/contracts/devices";
import type { RecentChange } from "@rufi/contracts/record";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, FileUp, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { AskRufi } from "./ask.tsx";
import { dayLine, printedTime } from "./dates.ts";
import { whenDue } from "./follow-ups.tsx";
import { askRufi, chatPage, openPanel } from "./panel.ts";
import { useHome, useDeviceOverview, useOverview, useToday } from "./reads.ts";
import {
  formatDayShort,
  formatSleep,
  localIsoDate,
  MiniChart,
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

  const navigate = useNavigate();
  const { home, blocks, edit, conflict } = useHome(person.id);
  const [editing, setEditing] = useState(false);
  const askToChange = (draft: string) => {
    setEditing(false);
    if (askRufi(person.id, [], draft)) void navigate(chatPage(person.id));
  };
  const devices = useDeviceOverview(person.id);
  const overview = useOverview(person.id);
  const todayDoses = useToday(person.id);
  const data = overview.data;
  const todayStr = devices.data?.today ?? localIsoDate(now);
  const synced = devices.data?.lastSyncAt
    ? new Date(devices.data.lastSyncAt).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;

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
  const hasClinicalRecords =
    (data?.tiles.some(
      (tile) => tile.count > 0 || tile.noneKnown !== undefined,
    ) ??
      false) ||
    (data?.openFollowUps ?? 0) > 0 ||
    (dosesDay?.upcoming ?? false);

  const state = home.data;
  const cards = {
    doses: showDoses && (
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
              <DoseLogged personId={person.id} day={dosesDay.day} dose={dose} />
            </li>
          ))}
        </ul>
      </section>
    ),
    needs: hasNeedsYou && (
      <section
        aria-labelledby="needs-you"
        className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
      >
        <h2 id="needs-you" className="mb-2 text-[0.8125rem] font-bold">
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
                <span className="font-semibold">{followUp.title}</span>{" "}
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
    ),
    upcoming: hasComingUp && (
      <section
        aria-labelledby="coming-up"
        className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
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
                <span className="font-semibold">{followUp.title}</span>{" "}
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
    ),
    recent: hasRecent && data && (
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
    ),
  };
  const visible = blocks.filter((block) =>
    block.kind === "signal"
      ? block.when !== "available" ||
        pulse(devices.data, block.metric).available
      : cards[block.kind],
  );
  return (
    <div className="@container mx-auto max-w-[920px] px-6 pt-6 pb-10">
      <div className="mb-4 flex items-center justify-between gap-2 @max-[1040px]/pane:pr-11">
        <div>
          <h1 className="text-[1.375rem] leading-tight font-bold tracking-[-0.02em]">
            Focus
          </h1>
          <p className="mt-0.5 text-xs text-muted">
            {formatDayShort(todayStr)}
            {synced && ` · Last synced ${synced}`}
          </p>
        </div>
        {editing && (
          <button
            className={buttonLook({ look: "quiet" })}
            onClick={() => {
              setEditing(false);
            }}
          >
            Done
          </button>
        )}
      </div>
      {edit.error && (
        <p role="status" className="mb-3 text-muted">
          {conflict ? "Focus updated elsewhere" : "Couldn’t update Focus"}
        </p>
      )}
      {home.error && (
        <Problem error={home.error} retry={() => void home.refetch()} />
      )}
      {overview.error && (
        <Problem error={overview.error} retry={() => void overview.refetch()} />
      )}
      {state &&
        (visible.length === 0 &&
        (!state.isDefault || synced || hasClinicalRecords) ? (
          data &&
          !todayDoses.isPending &&
          !devices.isPending && (
            <p className="text-muted">Nothing waiting today</p>
          )
        ) : visible.length === 0 ? (
          data &&
          !todayDoses.isPending &&
          !devices.isPending && (
            <section
              aria-label="Get started"
              className="rounded-[14px] border border-line bg-surface px-5 py-5"
            >
              <h2 className="text-[0.9375rem] font-semibold text-ink">
                Nothing waiting today
              </h2>
              <p className="mt-1 max-w-md text-xs text-muted">
                Tell Rufi something or add a document to start your health
                record.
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
          )
        ) : (
          <FocusGrid
            visible={visible}
            editing={editing}
            disabled={edit.isPending}
            reorder={() => {
              setEditing(true);
            }}
            ask={(block) => {
              askToChange(`Change ${blockName(block)} on my Focus`);
            }}
            move={(from, to) => {
              const ordered = moveFocus(blocks, visible, from, to);
              if (ordered)
                edit.mutate({
                  baseRevision: state.revision,
                  layout: { ...state.layout, blocks: ordered },
                });
            }}
          >
            {(block) => {
              const tile =
                block.kind === "signal"
                  ? pulse(devices.data, block.metric)
                  : null;
              return block.kind === "signal" && tile ? (
                <Link
                  to="/people/$personId/signals"
                  params={{ personId: person.id }}
                  className="block h-full rounded-[14px] hover:opacity-90"
                >
                  <SignalMetricCard
                    label={blockName(block)}
                    dotClass={tile.dot}
                    value={tile.value}
                    unit={tile.unit}
                    footer={
                      tile.available
                        ? "Today"
                        : devices.error
                          ? "Unavailable"
                          : devices.isPending
                            ? "Loading…"
                            : "No data today"
                    }
                    chart={
                      tile.days && (
                        <MiniChart
                          values={tile.days}
                          colorVar={tile.color}
                          kind={tile.bars ? "bars" : "line"}
                        />
                      )
                    }
                  />
                </Link>
              ) : (
                block.kind !== "signal" && cards[block.kind]
              );
            }}
          </FocusGrid>
        ))}
      {state && (
        <div className="mt-5 flex justify-center">
          <button
            className="rounded-full bg-surface px-4 py-1.5 text-xs font-medium text-muted hover:bg-side hover:text-ink"
            onClick={() => {
              if (editing) askToChange("Customize my Focus");
              else setEditing(true);
            }}
          >
            {editing ? "Ask Rufi to add or change" : "Edit"}
          </button>
        </div>
      )}
    </div>
  );
}

function pulse(
  data: typeof DeviceOverviewSchema.Type | undefined,
  key: string,
) {
  const metric = data?.metrics.find((m) => m.key === key);
  // A summary's latest sample can cover just 15 minutes. Only the daily
  // series represents today. Individual readings have no daily series.
  const latest =
    metric?.kind === "reading" && metric.latest?.date === data?.today
      ? metric.latest
      : null;
  const value =
    metric?.days?.find((d) => d.date === data?.today)?.value ??
    latest?.value ??
    null;
  const number = (n: number) =>
    n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const unit = metric?.unit;
  const units: Record<string, string> = {
    "/min": key === "respiratory_rate" ? "breaths/min" : "bpm",
    "mm[Hg]": "mmHg",
    Cel: "°C",
  };
  const bars = [
    "sleep",
    "steps",
    "active_energy",
    "exercise_minutes",
    "flights_climbed",
    "distance_walking_running",
  ].includes(key);
  const [dot, color] =
    key === "sleep"
      ? (["bg-chart-1", "var(--chart-1)"] as const)
      : key === "steps"
        ? (["bg-chart-2", "var(--chart-2)"] as const)
        : key === "active_energy"
          ? (["bg-chart-5", "var(--chart-5)"] as const)
          : (["bg-chart-3", "var(--chart-3)"] as const);
  return {
    available: value !== null || !!latest,
    value:
      value === null
        ? (latest?.label ?? (latest ? "Recorded" : "—"))
        : key === "sleep"
          ? formatSleep(value)
          : number(value) +
            (latest?.value2 != null ? "/" + number(latest.value2) : ""),
    unit:
      value !== null && key !== "sleep" && unit && !unit.startsWith("{")
        ? (units[unit] ?? unit)
        : undefined,
    days:
      data &&
      metric?.days &&
      Array.from({ length: 7 }, (_, index) => {
        const date = shiftDays(data.today, index - 6);
        return metric.days?.find((day) => day.date === date)?.value ?? null;
      }),
    bars,
    dot,
    color,
  };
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
function savedAt(iso: string, now: Date): string {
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
