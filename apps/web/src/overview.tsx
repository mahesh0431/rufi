// Living Today dashboard at `/`: Day · Week · Month view with scrollable date
// strip + interactive Month Calendar, 4-across Apple Health Bento Grid with
// miniature sparklines/bars (or an honest "Connect Apple Health on iPhone"
// card when nothing is synced yet), Today's Doses with live Taken/Skipped/Undo,
// Needs you, Latest Lab highlight with Ask Rufi, populated Health record tiles,
// and Recent changes with expandable receipts.
import type { Person } from "@rufi/contracts";
import type { HealthHistoryDay } from "@rufi/contracts/devices";
import type { RecentChange, Tile } from "@rufi/contracts/record";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Smartphone } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AskRufi, ASKS } from "./ask.tsx";
import { dayLine, printedDate, printedTime } from "./dates.ts";
import { whenDue } from "./follow-ups.tsx";
import { askRufi } from "./panel.ts";
import { KIND_TITLES } from "./record-kinds.ts";
import { useHealthHistory, useOverview, useToday } from "./reads.ts";
import { SettingsLink } from "./settings-link.tsx";
import { DoseLogged } from "./today.tsx";
import { Receipt } from "./transcript.tsx";
import { buttonLook, ICON, Problem } from "./ui.tsx";

type Grain = "day" | "week" | "month";

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const WEEKDAYS_SHORT = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Local calendar date 'YYYY-MM-DD' without UTC shift. */
function localIsoDate(date: Date): string {
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Noon local Date for 'YYYY-MM-DD' so DST never shifts the day. */
function parseLocalIso(iso: string): Date {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function shiftDays(iso: string, delta: number): string {
  const d = parseLocalIso(iso);
  d.setDate(d.getDate() + delta);
  return localIsoDate(d);
}

function shiftMonth(ym: string, delta: number): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1, 12, 0, 0);
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}`;
}

function formatDayShort(iso: string): string {
  const d = parseLocalIso(iso);
  return `${WEEKDAYS_SHORT[d.getDay()] ?? ""} ${String(d.getDate())} ${MONTHS_SHORT[d.getMonth()] ?? ""}`;
}

function formatRangeShort(startIso: string, endIso: string): string {
  const s = parseLocalIso(startIso);
  const e = parseLocalIso(endIso);
  const sMonth = MONTHS_SHORT[s.getMonth()] ?? "";
  const eMonth = MONTHS_SHORT[e.getMonth()] ?? "";
  if (s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()) {
    return `${sMonth} ${String(s.getDate())} – ${String(e.getDate())}`;
  }
  return `${sMonth} ${String(s.getDate())} – ${eMonth} ${String(e.getDate())}`;
}

function formatMonthLong(ym: string): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  return `${MONTHS_LONG[m - 1] ?? ""} ${String(y)}`;
}

function formatSleep(minutes: number | null): string {
  if (minutes === null) return "—";
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return `${String(h)}h ${pad2(m)}m`;
}

function formatWorkoutLabel(activity: string): string {
  return activity
    .split("_")
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

function avgOf(values: readonly (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return present.reduce((sum, v) => sum + v, 0) / present.length;
}

function hasAnyHealthData(day: HealthHistoryDay | undefined): boolean {
  if (!day) return false;
  return (
    day.sleepAsleepMin !== null ||
    day.restingHrBpm !== null ||
    day.steps !== null ||
    day.activeEnergyKcal !== null ||
    day.workoutCount > 0
  );
}

/** Miniature 7-bar or sparkline SVG in Rufi's chart token palette. */
function MiniChart({
  values,
  colorVar,
  kind,
}: {
  values: readonly (number | null)[];
  colorVar: string;
  kind: "bars" | "line";
}) {
  const w = 100;
  const h = 24;
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) {
    return (
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${String(w)} ${String(h)}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <line
          x1="2"
          y1={h - 4}
          x2={w - 2}
          y2={h - 4}
          stroke="var(--line)"
          strokeWidth="1.5"
          strokeDasharray="3 3"
        />
      </svg>
    );
  }

  if (kind === "line") {
    const path: string[] = [];
    const dots: { x: number; y: number }[] = [];
    const max = Math.max(...present) + 1.5;
    const min = Math.min(...present) - 1.5;
    const span = max - min || 1;
    const denom = Math.max(1, values.length - 1);
    values.forEach((v, idx) => {
      if (v === null) return;
      const x = (idx / denom) * (w - 8) + 4;
      const y = h - 4 - ((v - min) / span) * (h - 8);
      const first = values[idx - 1] == null;
      if (first && values[idx + 1] == null) dots.push({ x, y });
      else path.push(`${first ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    });
    return (
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${String(w)} ${String(h)}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {dots.map(({ x, y }) => (
          <circle key={x} cx={x} cy={y} r="3" fill={colorVar} />
        ))}
        <path
          d={path.join(" ")}
          fill="none"
          stroke={colorVar}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  const max = Math.max(...present) * 1.08 || 1;
  const min = Math.min(...present) * 0.55;
  const span = max - min || 1;
  const count = Math.max(1, values.length);
  const gap = 3;
  const bw = (w - gap * (count - 1)) / count;
  const lastPresentIdx = values.findLastIndex((v) => v !== null);

  return (
    <svg
      width="100%"
      height={h}
      viewBox={`0 0 ${String(w)} ${String(h)}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {values.map((v, idx) => {
        const x = idx * (bw + gap);
        if (v === null) {
          return (
            <rect
              key={idx}
              x={x.toFixed(1)}
              y={h - 3}
              width={bw.toFixed(1)}
              height={3}
              rx={1.5}
              fill="var(--line)"
              opacity={0.7}
            />
          );
        }
        const bh = Math.max(4, ((v - min) / span) * (h - 2));
        return (
          <rect
            key={idx}
            x={x.toFixed(1)}
            y={(h - bh).toFixed(1)}
            width={bw.toFixed(1)}
            height={bh.toFixed(1)}
            rx={2.5}
            fill={colorVar}
            opacity={idx === lastPresentIdx ? 0.95 : 0.38}
          />
        );
      })}
    </svg>
  );
}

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
  // Cover from the 1st of the oldest selectable month (6 months including this month),
  // omitting `to` so the server resolves today in the pinned Apple Health reporting zone.
  const historyFrom = useMemo(
    () => `${shiftMonth(localToday.slice(0, 7), -5)}-01`,
    [localToday],
  );
  const overview = useOverview(person.id);
  const health = useHealthHistory(person.id, historyFrom);
  const todayDoses = useToday(person.id);

  const data = overview.data;
  const history = health.data;
  const todayStr = history?.to ?? localToday;
  const currentMonth = todayStr.slice(0, 7);

  const [grain, setGrain] = useState<Grain>("day");
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [weekOffset, setWeekOffset] = useState(0); // 0 = current 7-day window ending today
  const [pickedMonth, setPickedMonth] = useState<string | null>(null);

  const selectedDay =
    pickedDay !== null && pickedDay <= todayStr ? pickedDay : todayStr;
  const selectedMonth =
    pickedMonth !== null && pickedMonth <= currentMonth
      ? pickedMonth
      : currentMonth;
  const setSelectedDay = (iso: string) => {
    setPickedDay(iso === todayStr ? null : iso);
  };
  const setSelectedMonth = (ym: string) => {
    setPickedMonth(ym === currentMonth ? null : ym);
  };

  const dayMap = useMemo(() => {
    const map = new Map<string, HealthHistoryDay>();
    for (const day of history?.days ?? []) map.set(day.date, day);
    return map;
  }, [history]);

  // Day strip: 14 days centered around selectedDay (capped at todayStr).
  const dayStripDates = useMemo(() => {
    const end =
      selectedDay <= shiftDays(todayStr, -13)
        ? shiftDays(selectedDay, 6)
        : todayStr;
    const clampedEnd = end > todayStr ? todayStr : end;
    return Array.from({ length: 14 }, (_, i) => shiftDays(clampedEnd, i - 13));
  }, [selectedDay, todayStr]);

  // Week strip: 12 rolling 7-day windows ending at todayStr.
  const weekOptions = useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => {
        const offset = 11 - idx; // oldest left -> current right
        const end = shiftDays(todayStr, -offset * 7);
        const start = shiftDays(end, -6);
        return { offset, start, end };
      }),
    [todayStr],
  );

  // Month strip: 6 months ending at currentMonth.
  const monthOptions = useMemo(
    () =>
      Array.from({ length: 6 }, (_, idx) => shiftMonth(currentMonth, idx - 5)),
    [currentMonth],
  );

  // Selected period dates for Bento metrics & sparklines.
  const activeWeek = useMemo(
    () =>
      weekOptions.find((w) => w.offset === weekOffset) ?? {
        offset: 0,
        start: shiftDays(todayStr, -6),
        end: todayStr,
      },
    [weekOptions, weekOffset, todayStr],
  );

  const monthDays = useMemo(() => {
    const [y = 2026, m = 1] = selectedMonth.split("-").map(Number);
    const total = new Date(y, m, 0).getDate();
    return Array.from(
      { length: total },
      (_, i) => `${selectedMonth}-${pad2(i + 1)}`,
    );
  }, [selectedMonth]);

  const metrics = useMemo(() => {
    if (grain === "day") {
      const current = dayMap.get(selectedDay);
      const trailDates = Array.from({ length: 7 }, (_, i) =>
        shiftDays(selectedDay, i - 6),
      );
      const trail = trailDates.map((d) => dayMap.get(d));
      const label =
        selectedDay === todayStr ? "Today" : formatDayShort(selectedDay);
      const workoutNote =
        current && current.workoutCount > 0
          ? [
              plural(current.workoutCount, "workout", "workouts"),
              current.topWorkout && formatWorkoutLabel(current.topWorkout),
            ]
              .filter(Boolean)
              .join(" · ")
          : label;
      return {
        sleep: current?.sleepAsleepMin ?? null,
        rhr: current?.restingHrBpm ?? null,
        steps: current?.steps ?? null,
        energy: current?.activeEnergyKcal ?? null,
        sleepSeries: trail.map((d) => d?.sleepAsleepMin ?? null),
        rhrSeries: trail.map((d) => d?.restingHrBpm ?? null),
        stepsSeries: trail.map((d) => d?.steps ?? null),
        energySeries: trail.map((d) => d?.activeEnergyKcal ?? null),
        sub: label,
        energySub: workoutNote,
      };
    }

    if (grain === "week") {
      const weekDates = Array.from({ length: 7 }, (_, i) =>
        shiftDays(activeWeek.start, i),
      );
      const rows = weekDates.map((d) => dayMap.get(d));
      const workoutTotal = rows.reduce(
        (sum, d) => sum + (d?.workoutCount ?? 0),
        0,
      );
      return {
        sleep: avgOf(rows.map((d) => d?.sleepAsleepMin ?? null)),
        rhr: avgOf(rows.map((d) => d?.restingHrBpm ?? null)),
        steps: avgOf(rows.map((d) => d?.steps ?? null)),
        energy: avgOf(rows.map((d) => d?.activeEnergyKcal ?? null)),
        sleepSeries: rows.map((d) => d?.sleepAsleepMin ?? null),
        rhrSeries: rows.map((d) => d?.restingHrBpm ?? null),
        stepsSeries: rows.map((d) => d?.steps ?? null),
        energySeries: rows.map((d) => d?.activeEnergyKcal ?? null),
        sub: "7-day avg",
        energySub:
          workoutTotal > 0
            ? plural(workoutTotal, "workout", "workouts")
            : "7-day avg",
      };
    }

    // Month grain: average over days in month, downsample into 7 buckets for sparkline.
    const rows = monthDays
      .filter((d) => d <= todayStr)
      .map((d) => dayMap.get(d));
    const bucketSize = Math.max(1, Math.ceil(rows.length / 7));
    const bucketAvg = (
      pick: (d: HealthHistoryDay | undefined) => number | null,
    ) =>
      Array.from({ length: 7 }, (_, idx) => {
        const slice = rows.slice(idx * bucketSize, (idx + 1) * bucketSize);
        return avgOf(slice.map(pick));
      });
    const workoutTotal = rows.reduce(
      (sum, d) => sum + (d?.workoutCount ?? 0),
      0,
    );
    return {
      sleep: avgOf(rows.map((d) => d?.sleepAsleepMin ?? null)),
      rhr: avgOf(rows.map((d) => d?.restingHrBpm ?? null)),
      steps: avgOf(rows.map((d) => d?.steps ?? null)),
      energy: avgOf(rows.map((d) => d?.activeEnergyKcal ?? null)),
      sleepSeries: bucketAvg((d) => d?.sleepAsleepMin ?? null),
      rhrSeries: bucketAvg((d) => d?.restingHrBpm ?? null),
      stepsSeries: bucketAvg((d) => d?.steps ?? null),
      energySeries: bucketAvg((d) => d?.activeEnergyKcal ?? null),
      sub: "Month avg",
      energySub:
        workoutTotal > 0
          ? plural(workoutTotal, "workout", "workouts")
          : "Month avg",
    };
  }, [grain, selectedDay, todayStr, dayMap, activeWeek, monthDays]);

  const isPastPeriod =
    (grain === "day" && selectedDay !== todayStr) ||
    (grain === "week" && weekOffset !== 0) ||
    (grain === "month" && selectedMonth !== currentMonth);

  const jumpToToday = () => {
    setSelectedDay(todayStr);
    setWeekOffset(0);
    setSelectedMonth(currentMonth);
    setGrain("day");
  };

  const subtitle =
    grain === "day"
      ? formatDayShort(selectedDay)
      : grain === "week"
        ? `Week · ${formatRangeShort(activeWeek.start, activeWeek.end)}`
        : formatMonthLong(selectedMonth);

  const synced = history?.lastSyncAt
    ? new Date(history.lastSyncAt).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;
  const nap = grain === "day" ? dayMap.get(selectedDay)?.sleepNapMin : null;
  const hasAppleHealth =
    history !== undefined && (history.hasSource || history.days.length > 0);
  const showConnectHealth =
    history !== undefined && !history.hasSource && history.days.length === 0;

  const shownTiles = data?.tiles.filter(hasTile) ?? [];
  const labTile = data?.tiles.find(
    (tile) => tile.kind === "lab_result" && tile.count > 0,
  );
  const dosesDay = todayDoses.data;
  const doses = dosesDay?.doses ?? [];
  const showDoses =
    grain === "day" &&
    selectedDay === todayStr &&
    dosesDay !== undefined &&
    doses.length > 0;
  const takenCount = doses.filter((d) => d.logged?.state === "taken").length;

  const hasNeedsYou =
    data !== undefined &&
    (data.needsYou.documents.length > 0 || data.needsYou.followUps.length > 0);

  return (
    <div className="@container mx-auto max-w-[920px] px-6 pt-6 pb-10">
      {/* Header: Today + date/sync subtitle + Today jump + Day/Week/Month switcher */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h1 className="text-[1.375rem] leading-tight font-bold tracking-[-0.02em]">
            Today
          </h1>
          <p className="mt-0.5 text-xs text-muted">
            {subtitle}
            {synced && ` · Last synced ${synced}`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isPastPeriod && (
            <button
              type="button"
              onClick={jumpToToday}
              className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-accent-ink transition-colors hover:bg-side"
            >
              Today
            </button>
          )}
          <div
            role="group"
            aria-label="Time range"
            className="inline-flex gap-0.5 rounded-[10px] bg-side p-0.5"
          >
            {(
              [
                ["day", "Day"],
                ["week", "Week"],
                ["month", "Month"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={grain === key}
                onClick={() => {
                  setGrain(key);
                }}
                className={`rounded-[8px] px-2.5 py-1 text-xs font-semibold transition-colors ${
                  grain === key
                    ? "bg-surface text-ink shadow-sm"
                    : "text-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Horizontally scrollable Day / Week / Month strip */}
      {grain === "day" && (
        <div
          aria-label="Select day"
          className="mb-4 flex gap-1.5 overflow-x-auto pb-0.5"
        >
          {dayStripDates.map((iso) => {
            const d = parseLocalIso(iso);
            const active = iso === selectedDay;
            const hasData = hasAnyHealthData(dayMap.get(iso));
            return (
              <button
                key={iso}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setSelectedDay(iso);
                }}
                className={`flex min-w-[46px] flex-1 flex-col items-center gap-0.5 rounded-[11px] border px-1.5 py-1.5 ${
                  active
                    ? "border-accent bg-accent text-on-accent"
                    : "border-line bg-surface text-ink hover:bg-side"
                }`}
              >
                <span
                  className={`text-[0.625rem] font-semibold uppercase ${
                    active ? "text-on-accent" : "text-muted"
                  }`}
                >
                  {WEEKDAYS_SHORT[d.getDay()]}
                </span>
                <span className="sr-only"> </span>
                <span className="text-[0.8125rem] font-bold tabular-nums">
                  {d.getDate()}
                </span>
                <span className="sr-only"> {MONTHS_SHORT[d.getMonth()]}</span>
                <span
                  aria-hidden
                  className={`size-1 rounded-full ${
                    hasData
                      ? active
                        ? "bg-on-accent"
                        : "bg-accent"
                      : "opacity-0"
                  }`}
                />
              </button>
            );
          })}
        </div>
      )}

      {grain === "week" && (
        <div
          aria-label="Select week"
          className="mb-4 flex gap-1.5 overflow-x-auto pb-0.5"
        >
          {weekOptions.map((wk) => {
            const active = wk.offset === weekOffset;
            return (
              <button
                key={wk.offset}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setWeekOffset(wk.offset);
                }}
                className={`shrink-0 rounded-[10px] border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? "border-accent bg-accent text-on-accent"
                    : "border-line bg-surface text-muted hover:bg-side hover:text-ink"
                }`}
              >
                {formatRangeShort(wk.start, wk.end)}
              </button>
            );
          })}
        </div>
      )}

      {grain === "month" && (
        <div className="mb-4 flex flex-col gap-3">
          <div
            aria-label="Select month"
            className="flex gap-1.5 overflow-x-auto pb-0.5"
          >
            {monthOptions.map((ym) => {
              const [, m = 1] = ym.split("-").map(Number);
              const active = ym === selectedMonth;
              return (
                <button
                  key={ym}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedMonth(ym);
                  }}
                  className={`shrink-0 rounded-[10px] border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? "border-accent bg-accent text-on-accent"
                      : "border-line bg-surface text-muted hover:bg-side hover:text-ink"
                  }`}
                >
                  {MONTHS_SHORT[m - 1]}
                </button>
              );
            })}
          </div>
          <MonthCalendar
            month={selectedMonth}
            todayStr={todayStr}
            dayMap={dayMap}
            onPickDay={(iso) => {
              setSelectedDay(iso);
              setGrain("day");
            }}
          />
        </div>
      )}

      {/* Apple Health 4-across Bento Grid OR honest Connect card */}
      {hasAppleHealth && (
        <section
          aria-label="Health metrics"
          className="mb-4 grid grid-cols-2 gap-2.5 @[620px]:grid-cols-4"
        >
          <BentoCard
            label="Main sleep"
            dotClass="bg-chart-1"
            value={formatSleep(metrics.sleep)}
            footer={
              nap && nap > 0 ? `+ ${String(Math.round(nap))}m nap` : metrics.sub
            }
            chart={
              <MiniChart
                values={metrics.sleepSeries}
                colorVar="var(--chart-1)"
                kind="bars"
              />
            }
          />
          <BentoCard
            label="Resting HR"
            dotClass="bg-chart-3"
            value={metrics.rhr === null ? "—" : String(Math.round(metrics.rhr))}
            unit={metrics.rhr === null ? undefined : "bpm"}
            footer={metrics.sub}
            chart={
              <MiniChart
                values={metrics.rhrSeries}
                colorVar="var(--chart-3)"
                kind="line"
              />
            }
          />
          <BentoCard
            label="Steps"
            dotClass="bg-chart-2"
            value={
              metrics.steps === null
                ? "—"
                : Math.round(metrics.steps).toLocaleString("en-US")
            }
            footer={metrics.sub}
            chart={
              <MiniChart
                values={metrics.stepsSeries}
                colorVar="var(--chart-2)"
                kind="bars"
              />
            }
          />
          <BentoCard
            label="Active Energy"
            dotClass="bg-chart-5"
            value={
              metrics.energy === null
                ? "—"
                : Math.round(metrics.energy).toLocaleString("en-US")
            }
            unit={metrics.energy === null ? undefined : "kcal"}
            footer={metrics.energySub}
            chart={
              <MiniChart
                values={metrics.energySeries}
                colorVar="var(--chart-5)"
                kind="bars"
              />
            }
          />
        </section>
      )}

      {showConnectHealth && (
        <section
          aria-label="Apple Health"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-line bg-surface px-4 py-3"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-ink">
              <Smartphone size={18} aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 className="text-[0.8125rem] font-semibold">
                Connect Apple Health on iPhone
              </h2>
              <p className="text-xs text-muted">
                Sync sleep, resting heart rate, steps, and workouts into Today.
              </p>
            </div>
          </div>
          <SettingsLink
            group="iphone"
            className={buttonLook({ look: "plain" })}
          >
            Set up iPhone
          </SettingsLink>
        </section>
      )}

      {data === undefined ? (
        overview.error && (
          <Problem
            error={overview.error}
            retry={() => void overview.refetch()}
          />
        )
      ) : (
        <div className="grid grid-cols-1 gap-3 @[660px]:grid-cols-[1.25fr_1fr]">
          {/* Left column: Today's Doses, Needs you, Health record summary */}
          <div className="flex min-w-0 flex-col gap-3">
            {showDoses && (
              <section
                aria-labelledby="todays-doses"
                className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2 id="todays-doses" className="text-[0.8125rem] font-bold">
                    Today's Doses
                  </h2>
                  <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[0.6875rem] font-semibold text-accent-ink tabular-nums">
                    {takenCount} / {doses.length}
                  </span>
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

            {hasNeedsYou && (
              <section
                aria-labelledby="needs-you"
                className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
              >
                <h2 id="needs-you" className="mb-2 text-[0.8125rem] font-bold">
                  Needs you
                </h2>
                <ul>
                  {data.needsYou.documents.map((document) => (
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
                  {data.needsYou.followUps.map(({ state, followUp }) => (
                    <li
                      key={followUp.id}
                      className="flex items-center gap-2 border-t border-line py-2 first:border-t-0 first:pt-0 last:pb-0"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="font-semibold">{followUp.title}</span>{" "}
                        <span className="text-xs text-muted">
                          · {state === "coming_up" && "coming up, "}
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

            {shownTiles.length > 0 && (
              <section aria-labelledby="health-record">
                <h2
                  id="health-record"
                  className="mb-2 px-0.5 text-[0.8125rem] font-bold"
                >
                  Health record
                </h2>
                <ul className="grid grid-cols-1 gap-2 @[440px]:grid-cols-2">
                  {shownTiles.map((tile) => (
                    <li key={tile.kind}>
                      <TileView personId={person.id} tile={tile} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          {/* Right column: Latest Lab highlight + Recent changes */}
          <div className="flex min-w-0 flex-col gap-3">
            {labTile && (
              <section
                aria-labelledby="latest-lab"
                className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2 id="latest-lab" className="text-[0.8125rem] font-bold">
                    Latest Lab
                  </h2>
                  <button
                    type="button"
                    {...ASKS}
                    onClick={() => {
                      askRufi(
                        person.id,
                        [],
                        labTile.latest?.label
                          ? `Summarize my latest lab results (${labTile.latest.label}).`
                          : "Summarize my latest lab results.",
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 text-[0.6875rem] font-semibold text-accent-ink transition-colors hover:bg-accent hover:text-on-accent"
                  >
                    <span>Ask Rufi</span>
                    <ArrowUpRight size={11} aria-hidden />
                  </button>
                </div>
                <Link
                  to="/people/$personId/record/$kind"
                  params={{ personId: person.id, kind: "lab_result" }}
                  className="block rounded-lg transition-colors hover:opacity-80"
                >
                  <p className="text-[0.875rem] font-bold text-ink">
                    {labTile.latest?.label ?? "Lab results"}
                  </p>
                  <p className="mt-0.5 text-xs text-muted">
                    {[
                      labTile.latest?.date && printedDate(labTile.latest.date),
                      labTile.latest?.results !== undefined &&
                        plural(labTile.latest.results, "result", "results"),
                      labTile.latest?.flagged
                        ? plural(
                            labTile.latest.flagged,
                            "lab note",
                            "lab notes",
                          )
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </Link>
              </section>
            )}

            {data.recent.length > 0 && (
              <section
                aria-labelledby="recent"
                className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
              >
                <h2 id="recent" className="mb-2 text-[0.8125rem] font-bold">
                  Recent changes
                </h2>
                <ul>
                  {data.recent.map((change) => (
                    <RecentView key={change.id} change={change} now={now} />
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function BentoCard({
  label,
  dotClass,
  value,
  unit,
  footer,
  chart,
}: {
  label: string;
  dotClass: string;
  value: string;
  unit?: string;
  footer: string;
  chart: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[14px] border border-line bg-surface px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[0.71875rem] font-semibold text-muted">
        <span
          aria-hidden
          className={`size-2 shrink-0 rounded-[3px] ${dotClass}`}
        />
        <span className="truncate">{label}</span>
      </div>
      <div className="text-[1.1875rem] leading-tight font-bold tracking-[-0.02em] tabular-nums">
        {value}
        {unit !== undefined && (
          <span className="ml-1 text-[0.6875rem] font-semibold text-muted">
            {unit}
          </span>
        )}
      </div>
      {chart}
      <div className="truncate text-[0.6875rem] text-muted">{footer}</div>
    </div>
  );
}

/** Interactive Month Calendar grid: clicking any day jumps straight into Day mode on that date. */
function MonthCalendar({
  month,
  todayStr,
  dayMap,
  onPickDay,
}: {
  month: string;
  todayStr: string;
  dayMap: ReadonlyMap<string, HealthHistoryDay>;
  onPickDay: (iso: string) => void;
}) {
  const [year = 2026, monthNum = 1] = month.split("-").map(Number);
  const firstDow = new Date(year, monthNum - 1, 1, 12, 0, 0).getDay();
  const daysInMonth = new Date(year, monthNum, 0, 12, 0, 0).getDate();
  const blanks = Array.from({ length: firstDow }, (_, i) => i);
  const days = Array.from({ length: daysInMonth }, (_, i) => {
    const dayNum = i + 1;
    const iso = `${month}-${pad2(dayNum)}`;
    return { dayNum, iso };
  });

  return (
    <div
      aria-label={`${formatMonthLong(month)} calendar`}
      className="rounded-[14px] border border-line bg-surface p-3"
    >
      <div className="mb-1.5 grid grid-cols-7 text-center text-[0.65rem] font-semibold text-muted uppercase">
        {WEEKDAYS_SHORT.map((dow) => (
          <span key={dow} className="py-1">
            {dow}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {blanks.map((b) => (
          <span key={`b-${String(b)}`} aria-hidden />
        ))}
        {days.map(({ dayNum, iso }) => {
          const isFuture = iso > todayStr;
          const isToday = iso === todayStr;
          const hasData = hasAnyHealthData(dayMap.get(iso));
          return (
            <button
              key={iso}
              type="button"
              disabled={isFuture}
              onClick={() => {
                onPickDay(iso);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-xs font-semibold tabular-nums ${
                isFuture
                  ? "cursor-default text-muted/40"
                  : isToday
                    ? "bg-accent-soft text-accent-ink ring-1 ring-accent hover:bg-accent hover:text-on-accent"
                    : "text-ink hover:bg-side"
              }`}
            >
              <span className="sr-only">
                {WEEKDAYS_SHORT[parseLocalIso(iso).getDay()]}{" "}
              </span>
              <span>{dayNum}</span>
              <span className="sr-only"> {MONTHS_SHORT[monthNum - 1]}</span>
              <span
                aria-hidden
                className={`size-1 rounded-full ${
                  hasData ? "bg-accent" : "opacity-0"
                }`}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Words that follow a dot: "Due this month" → "due this month". */
const lower = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

const plural = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;

/**
 * A page gets its tile when it has something in it. "None known" for
 * allergies is something: it was said and saved.
 */
const hasTile = (tile: Tile) => tile.count > 0 || tile.noneKnown !== undefined;

/** What a tile says under its title, from what the core counted. */
function tileLines(tile: Tile): string[] {
  if (tile.noneKnown !== undefined) {
    return [
      `None known${tile.noneKnown === "" ? "" : ` (as of ${printedDate(tile.noneKnown)})`}`,
      ...(tile.count > 0 ? [`${String(tile.count)} inactive`] : []),
    ];
  }
  const names = tile.names.join(", ");
  const latest = tile.latest;
  switch (tile.kind) {
    case "measurement":
      return latest
        ? [
            [`Latest: ${latest.label}`, latest.date && printedDate(latest.date)]
              .filter(Boolean)
              .join(" · "),
          ]
        : [];
    case "lab_result":
      return latest
        ? [
            [
              `Latest: ${latest.label}`,
              latest.date && printedDate(latest.date),
              latest.results !== undefined &&
                plural(latest.results, "result", "results"),
            ]
              .filter(Boolean)
              .join(" · "),
            ...(latest.flagged
              ? [`${String(latest.flagged)} with a lab note`]
              : []),
          ]
        : [];
    case "medicine_use": {
      const now = tile.now ?? 0;
      return [
        `${String(now)} taking now${names === "" ? "" : `: ${names}`}`,
        ...(tile.count > now ? [`${String(tile.count - now)} in history`] : []),
      ];
    }
    case "condition":
      return [
        `${String(tile.now ?? 0)} ongoing${names === "" ? "" : `: ${names}`}`,
      ];
    case "allergy":
      return [
        `${String(tile.now ?? 0)} active${names === "" ? "" : `: ${names}`}`,
      ];
    case "visit":
    case "symptom":
    case "care_event":
      return latest
        ? [
            [`Latest: ${latest.label}`, latest.date && printedDate(latest.date)]
              .filter(Boolean)
              .join(" · "),
          ]
        : [];
  }
}

function TileView({ personId, tile }: { personId: string; tile: Tile }) {
  const empty = tile.count === 0;
  return (
    <Link
      to="/people/$personId/record/$kind"
      params={{ personId, kind: tile.kind }}
      className="block h-full rounded-[13px] border border-line bg-surface px-3 py-2.5 transition-colors hover:bg-side"
    >
      <span
        className={`flex justify-between ${empty ? "text-muted" : "font-semibold"}`}
      >
        {KIND_TITLES[tile.kind]}
        {!empty && <span className="tabular-nums">{tile.count}</span>}
      </span>
      {tileLines(tile).map((line) => (
        <span key={line} className="mt-0.5 block text-xs text-muted">
          {line}
        </span>
      ))}
    </Link>
  );
}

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

/** When a save was: "Today 01:45", "Yesterday 18:02", else "18:31 on 3 Sep 2026". */
export function savedAt(iso: string, now: Date): string {
  const day = dayLine(iso, now);
  if (day !== "Today" && day !== "Yesterday") {
    return printedTime(iso).replace(/^at /, "");
  }
  const at = new Date(iso);
  return `${day} ${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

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
