// Signals hub (`/people/$personId/signals`) and metric detail views
// (`/people/$personId/signals/$metric`): all 24 synced metrics in 6 calm groups,
// Workouts feed, multi-device Sources directory & filters, 15-minute intraday
// buckets, sleep episodes/stages, paginated individual readings, and Ask Rufi.
import { Dialog } from "@base-ui/react/dialog";
import type { Person } from "@rufi/contracts";
import type {
  DeviceBucket,
  DeviceCoverage,
  DeviceMetricKey,
  DeviceMonthBucket,
  DeviceReading,
  DeviceWorkout,
  HealthHistoryDay,
} from "@rufi/contracts/devices";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Layers,
  MessageCircle,
  Smartphone,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ASKS } from "./ask.tsx";
import { askRufi, openPanel } from "./panel.ts";
import {
  useDeviceDetail,
  useDeviceOverview,
  useDeviceReadingPages,
  useHealthHistory,
  type DecodedDeviceDetail,
  type DecodedDeviceOverview,
} from "./reads.ts";
import { SettingsLink } from "./settings-link.tsx";
import {
  formatPreviewDisplay,
  formatReadingContext,
  formatSignalNumber,
  formatSystemLabel,
  isAtLatestSignalPeriod,
  localClockTime,
  localDatePart,
  localUtcOffset,
  SIGNAL_GROUP_LIST,
  signalCatalogFor,
  signalPeriodQuery,
  stepSignalPeriodAnchor,
  summarizeYearMonths,
  type SignalCatalogEntry,
  type SignalDetailPeriod,
} from "./signal-catalog.ts";
import { buttonLook, IconButton, Problem } from "./ui.tsx";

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

export const plural = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`;

/** Local calendar date 'YYYY-MM-DD' without UTC shift. */
export function localIsoDate(date: Date): string {
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Noon local Date for 'YYYY-MM-DD' so DST never shifts the day. */
function parseLocalIso(iso: string): Date {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

export function shiftDays(iso: string, delta: number): string {
  const d = parseLocalIso(iso);
  d.setDate(d.getDate() + delta);
  return localIsoDate(d);
}

function shiftMonth(ym: string, delta: number): string {
  const [y = 2026, m = 1] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1, 12, 0, 0);
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}`;
}

export function formatDayShort(iso: string): string {
  const d = parseLocalIso(iso);
  return `${WEEKDAYS_SHORT[d.getDay()] ?? ""}, ${String(d.getDate())} ${MONTHS_SHORT[d.getMonth()] ?? ""}`;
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

function formatInstantShort(iso: string | null | undefined): string {
  if (!iso) return "Not synced";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function formatSleep(minutes: number | null): string {
  if (minutes === null) return "—";
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return `${String(h)}h ${pad2(m)}m`;
}

export function formatWorkoutLabel(activity: string): string {
  return activity
    .split("_")
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ""))
    .join(" ");
}

function formatDurationMinutes(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${String(mins)}m`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${String(h)}h` : `${String(h)}h ${String(rem)}m`;
}

function formatActiveMinutes(minutes: number): string {
  return formatDurationMinutes(minutes * 60);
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
export function MiniChart({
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

export function SignalMetricCard({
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
    <div className="flex h-full flex-col gap-1.5 rounded-[14px] border border-line bg-surface px-3 py-2.5">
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

/** Accessible Sources directory drawer listing every synced connection & producer. */
function SourcesDialog({
  personId,
  overview,
  open,
  onOpenChange,
}: {
  personId: string;
  overview: DecodedDeviceOverview | undefined;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const navigate = useNavigate();
  const sources = overview?.sources ?? [];

  const openFilteredMetric = (
    metricKey: string,
    filter: { source?: string; producer?: string },
  ) => {
    onOpenChange(false);
    void navigate({
      to: "/people/$personId/signals/$metric",
      params: { personId, metric: metricKey },
      search: filter,
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop
          data-over-chat
          className="fixed inset-0 z-40 bg-ink/20 backdrop-blur-[4px]"
        />
        <Dialog.Popup
          data-over-chat
          className="fixed top-0 right-0 z-50 flex h-full w-[min(92vw,440px)] flex-col border-l border-line bg-page shadow-menu outline-none"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
            <div>
              <Dialog.Title className="text-[0.9375rem] font-bold text-ink">
                Sources
              </Dialog.Title>
              <p className="text-xs text-muted">
                Connected devices and apps contributing to Signals
              </p>
            </div>
            <IconButton
              label="Close sources"
              icon={X}
              onClick={() => {
                onOpenChange(false);
              }}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {sources.length === 0 ? (
              <div className="rounded-xl border border-line bg-surface px-4 py-5 text-xs text-muted">
                <p className="font-semibold text-ink">No synced sources yet</p>
                <p className="mt-1">
                  Pair a device in Settings to sync health metrics and workouts
                  into Signals.
                </p>
              </div>
            ) : (
              <ul className="flex flex-col gap-3">
                {sources.map((src) => (
                  <li
                    key={src.id}
                    className="rounded-xl border border-line bg-surface p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-[0.875rem] font-bold text-ink">
                          {src.name}
                        </h3>
                        <p className="text-xs text-muted">
                          {formatSystemLabel(src.system)}
                          {src.reportingZone ? ` · ${src.reportingZone}` : ""}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-md bg-side px-2 py-0.5 text-[0.6875rem] font-medium text-muted tabular-nums">
                        {plural(src.metrics.length, "signal", "signals")}
                      </span>
                    </div>

                    <dl className="mt-2.5 grid grid-cols-2 gap-2 rounded-lg bg-side/60 px-2.5 py-2 text-[0.71875rem]">
                      <div>
                        <dt className="text-muted">Last sync</dt>
                        <dd className="font-medium text-ink">
                          {formatInstantShort(src.lastSyncAt)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted">Latest data</dt>
                        <dd className="font-medium text-ink">
                          {src.latestReadingAt
                            ? formatInstantShort(src.latestReadingAt)
                            : "—"}
                        </dd>
                      </div>
                    </dl>

                    {src.metrics.length > 0 && (
                      <div className="mt-3">
                        <p className="mb-1.5 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                          Signals from this connection
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {src.metrics.map((mKey) => {
                            const entry = signalCatalogFor(mKey);
                            return (
                              <button
                                key={mKey}
                                type="button"
                                onClick={() => {
                                  openFilteredMetric(mKey, { source: src.id });
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-line bg-page px-2 py-0.5 text-[0.71875rem] font-medium text-ink transition-colors hover:bg-side"
                              >
                                <span
                                  aria-hidden
                                  className={`size-1.5 rounded-full ${entry?.dotClass ?? "bg-accent"}`}
                                />
                                {entry?.shortLabel ?? mKey}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {src.producers.length > 0 && (
                      <div className="mt-3 border-t border-line pt-2.5">
                        <p className="mb-1.5 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                          Devices & apps recorded
                        </p>
                        <ul className="flex flex-col gap-2">
                          {src.producers.map((prod) => (
                            <li
                              key={prod.id}
                              className="rounded-lg border border-line/70 bg-page px-2.5 py-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-xs font-semibold text-ink">
                                  {prod.name}
                                </span>
                                {prod.latestAt && (
                                  <span className="shrink-0 text-[0.6875rem] text-muted">
                                    {formatInstantShort(prod.latestAt)}
                                  </span>
                                )}
                              </div>
                              {prod.metrics.length > 0 && (
                                <div className="mt-1.5 flex flex-wrap gap-1">
                                  {prod.metrics.map((mKey) => {
                                    const entry = signalCatalogFor(mKey);
                                    return (
                                      <button
                                        key={mKey}
                                        type="button"
                                        onClick={() => {
                                          openFilteredMetric(mKey, {
                                            source: src.id,
                                            producer: prod.id,
                                          });
                                        }}
                                        className="rounded bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-accent-ink hover:underline"
                                      >
                                        {entry?.shortLabel ?? mKey}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-line bg-surface px-4 py-3">
            <span className="text-xs text-muted">
              Manage sync & retention in Settings
            </span>
            <span
              onClickCapture={() => {
                onOpenChange(false);
              }}
            >
              <SettingsLink
                group="iphone"
                className={buttonLook({ look: "plain" })}
              >
                Sync settings
              </SettingsLink>
            </span>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function SignalsPage({ person }: { person: Person }) {
  const [now, setNow] = useState(() => new Date());
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [showUnrecorded, setShowUnrecorded] = useState(false);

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
  const historyFrom = useMemo(
    () => `${shiftMonth(localToday.slice(0, 7), -5)}-01`,
    [localToday],
  );
  const health = useHealthHistory(person.id, historyFrom);
  const deviceOverview = useDeviceOverview(person.id);
  const history = health.data;
  const overview = deviceOverview.data;
  const todayStr = overview?.today ?? history?.to ?? localToday;
  const currentMonth = todayStr.slice(0, 7);

  const [grain, setGrain] = useState<Grain>("day");
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [weekOffset, setWeekOffset] = useState(0);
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

  const dayStripDates = useMemo(() => {
    const end =
      selectedDay <= shiftDays(todayStr, -13)
        ? shiftDays(selectedDay, 6)
        : todayStr;
    const clampedEnd = end > todayStr ? todayStr : end;
    return Array.from({ length: 14 }, (_, i) => shiftDays(clampedEnd, i - 13));
  }, [selectedDay, todayStr]);

  const weekOptions = useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => {
        const offset = 11 - idx;
        const end = shiftDays(todayStr, -offset * 7);
        const start = shiftDays(end, -6);
        return { offset, start, end };
      }),
    [todayStr],
  );

  const monthOptions = useMemo(
    () =>
      Array.from({ length: 6 }, (_, idx) => shiftMonth(currentMonth, idx - 5)),
    [currentMonth],
  );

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
        workouts: (current?.workouts ?? []).map((w) => ({
          ...w,
          date: selectedDay,
        })),
      };
    }

    if (grain === "week") {
      const weekDates = Array.from({ length: 7 }, (_, i) =>
        shiftDays(activeWeek.start, i),
      );
      const rows = weekDates.map((d) => ({ date: d, day: dayMap.get(d) }));
      const workouts = rows
        .flatMap(({ date, day }) =>
          (day?.workouts ?? []).map((w) => ({ ...w, date })),
        )
        .toSorted((a, b) => b.startMs - a.startMs);
      return {
        sleep: avgOf(rows.map((r) => r.day?.sleepAsleepMin ?? null)),
        rhr: avgOf(rows.map((r) => r.day?.restingHrBpm ?? null)),
        steps: avgOf(rows.map((r) => r.day?.steps ?? null)),
        energy: avgOf(rows.map((r) => r.day?.activeEnergyKcal ?? null)),
        sleepSeries: rows.map((r) => r.day?.sleepAsleepMin ?? null),
        rhrSeries: rows.map((r) => r.day?.restingHrBpm ?? null),
        stepsSeries: rows.map((r) => r.day?.steps ?? null),
        energySeries: rows.map((r) => r.day?.activeEnergyKcal ?? null),
        sub: "7-day avg",
        energySub:
          workouts.length > 0
            ? plural(workouts.length, "workout", "workouts")
            : "7-day avg",
        workouts,
      };
    }

    const rows = monthDays
      .filter((d) => d <= todayStr)
      .map((d) => ({ date: d, day: dayMap.get(d) }));
    const bucketSize = Math.max(1, Math.ceil(rows.length / 7));
    const bucketAvg = (
      pick: (d: HealthHistoryDay | undefined) => number | null,
    ) =>
      Array.from({ length: 7 }, (_, idx) => {
        const slice = rows.slice(idx * bucketSize, (idx + 1) * bucketSize);
        return avgOf(slice.map((r) => pick(r.day)));
      });
    const workouts = rows
      .flatMap(({ date, day }) =>
        (day?.workouts ?? []).map((w) => ({ ...w, date })),
      )
      .toSorted((a, b) => b.startMs - a.startMs);
    return {
      sleep: avgOf(rows.map((r) => r.day?.sleepAsleepMin ?? null)),
      rhr: avgOf(rows.map((r) => r.day?.restingHrBpm ?? null)),
      steps: avgOf(rows.map((r) => r.day?.steps ?? null)),
      energy: avgOf(rows.map((r) => r.day?.activeEnergyKcal ?? null)),
      sleepSeries: bucketAvg((d) => d?.sleepAsleepMin ?? null),
      rhrSeries: bucketAvg((d) => d?.restingHrBpm ?? null),
      stepsSeries: bucketAvg((d) => d?.steps ?? null),
      energySeries: bucketAvg((d) => d?.activeEnergyKcal ?? null),
      sub: "Month avg",
      energySub:
        workouts.length > 0
          ? plural(workouts.length, "workout", "workouts")
          : "Month avg",
      workouts,
    };
  }, [grain, selectedDay, todayStr, dayMap, activeWeek, monthDays]);

  const sourceNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const src of overview?.sources ?? []) map.set(src.id, src.name);
    return map;
  }, [overview]);

  const overviewByKey = useMemo(() => {
    const map = new Map<string, DecodedDeviceOverview["metrics"][number]>();
    for (const item of overview?.metrics ?? []) map.set(item.key, item);
    return map;
  }, [overview]);

  const { populatedGroups, unrecordedGroups, unrecordedCount } = useMemo(() => {
    const populated: {
      id: string;
      title: string;
      items: {
        entry: SignalCatalogEntry;
        data: DecodedDeviceOverview["metrics"][number];
      }[];
    }[] = [];
    const unrecorded: {
      id: string;
      title: string;
      items: SignalCatalogEntry[];
    }[] = [];
    let emptyCount = 0;

    for (const group of SIGNAL_GROUP_LIST) {
      const syncedItems: {
        entry: SignalCatalogEntry;
        data: DecodedDeviceOverview["metrics"][number];
      }[] = [];
      const emptyItems: SignalCatalogEntry[] = [];
      for (const key of group.metrics) {
        const entry = signalCatalogFor(key);
        if (!entry) continue;
        const data = overviewByKey.get(key);
        if (data?.latest) {
          syncedItems.push({ entry, data });
        } else {
          emptyItems.push(entry);
          emptyCount += 1;
        }
      }
      if (syncedItems.length > 0) {
        populated.push({
          id: group.id,
          title: group.title,
          items: syncedItems,
        });
      }
      if (emptyItems.length > 0) {
        unrecorded.push({
          id: group.id,
          title: group.title,
          items: emptyItems,
        });
      }
    }
    return {
      populatedGroups: populated,
      unrecordedGroups: unrecorded,
      unrecordedCount: emptyCount,
    };
  }, [overviewByKey]);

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

  const syncedIso = overview?.lastSyncAt ?? history?.lastSyncAt ?? null;
  const synced = syncedIso ? formatInstantShort(syncedIso) : null;
  const nap = grain === "day" ? dayMap.get(selectedDay)?.sleepNapMin : null;
  const sourceCount = overview?.sources.length ?? 0;
  const hasCoreHistory =
    history !== undefined && (history.hasSource || history.days.length > 0);
  const hasAnySignalData =
    populatedGroups.length > 0 || (overview?.recentWorkouts.length ?? 0) > 0;
  const showConnectHealth =
    history !== undefined &&
    !history.hasSource &&
    history.days.length === 0 &&
    sourceCount === 0 &&
    !hasAnySignalData;

  return (
    <div className="@container mx-auto max-w-[920px] px-6 pt-6 pb-10">
      <div className="mb-3.5 flex flex-wrap items-end justify-between gap-2.5 @max-[1040px]/pane:pr-11">
        <div>
          <Link
            to="/people/$personId/health"
            params={{ personId: person.id }}
            className="mb-1 inline-flex items-center gap-1 text-xs font-medium text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft size={13} aria-hidden />
            My Health
          </Link>
          <h1 className="text-[1.375rem] leading-tight font-bold tracking-[-0.02em]">
            Signals
          </h1>
          <p className="mt-0.5 text-xs text-muted">
            {subtitle}
            {synced && ` · Last synced ${synced}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSourcesOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-ink transition-colors hover:bg-side"
          >
            <Layers size={13} className="text-muted" aria-hidden />
            Sources
            {sourceCount > 0 && (
              <span className="rounded bg-side px-1.5 py-0.25 text-[0.6875rem] text-muted tabular-nums">
                {sourceCount}
              </span>
            )}
          </button>

          {hasCoreHistory && (
            <>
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
            </>
          )}
        </div>
      </div>

      {health.error && (
        <div className="mb-4">
          <Problem error={health.error} retry={() => void health.refetch()} />
        </div>
      )}
      {deviceOverview.error && !health.error && (
        <div className="mb-4">
          <Problem
            error={deviceOverview.error}
            retry={() => void deviceOverview.refetch()}
          />
        </div>
      )}

      {hasCoreHistory && (
        <>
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
                    <span className="sr-only">
                      {" "}
                      {MONTHS_SHORT[d.getMonth()]}
                    </span>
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

          <section
            aria-label="Health metrics"
            className="mb-4 grid grid-cols-2 gap-2.5 @[620px]:grid-cols-4"
          >
            <Link
              to="/people/$personId/signals/$metric"
              params={{ personId: person.id, metric: "sleep" }}
              search={{ date: selectedDay }}
              className="block rounded-[14px] transition-opacity hover:opacity-90"
            >
              <SignalMetricCard
                label="Main sleep"
                dotClass="bg-chart-1"
                value={formatSleep(metrics.sleep)}
                footer={
                  nap && nap > 0
                    ? `+ ${String(Math.round(nap))}m nap`
                    : metrics.sub
                }
                chart={
                  <MiniChart
                    values={metrics.sleepSeries}
                    colorVar="var(--chart-1)"
                    kind="bars"
                  />
                }
              />
            </Link>
            <Link
              to="/people/$personId/signals/$metric"
              params={{ personId: person.id, metric: "resting_heart_rate" }}
              search={{ date: selectedDay }}
              className="block rounded-[14px] transition-opacity hover:opacity-90"
            >
              <SignalMetricCard
                label="Resting HR"
                dotClass="bg-chart-3"
                value={
                  metrics.rhr === null ? "—" : String(Math.round(metrics.rhr))
                }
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
            </Link>
            <Link
              to="/people/$personId/signals/$metric"
              params={{ personId: person.id, metric: "steps" }}
              search={{ date: selectedDay }}
              className="block rounded-[14px] transition-opacity hover:opacity-90"
            >
              <SignalMetricCard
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
            </Link>
            <Link
              to="/people/$personId/signals/$metric"
              params={{ personId: person.id, metric: "active_energy" }}
              search={{ date: selectedDay }}
              className="block rounded-[14px] transition-opacity hover:opacity-90"
            >
              <SignalMetricCard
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
            </Link>
          </section>

          {metrics.workouts.length > 0 && (
            <section
              aria-labelledby="signals-workouts"
              className="mb-5 rounded-[14px] border border-line bg-surface px-4 py-3"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2
                  id="signals-workouts"
                  className="text-[0.8125rem] font-bold"
                >
                  Workouts
                </h2>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted tabular-nums">
                    {plural(metrics.workouts.length, "session", "sessions")}
                  </span>
                  <Link
                    to="/people/$personId/signals/$metric"
                    params={{ personId: person.id, metric: "workout" }}
                    className="inline-flex items-center gap-0.5 text-xs font-semibold text-accent-ink hover:underline"
                  >
                    All workouts
                    <ArrowUpRight size={13} aria-hidden />
                  </Link>
                </div>
              </div>
              <ul>
                {metrics.workouts.slice(0, 12).map((workout) => {
                  const details = [
                    grain !== "day" ? formatDayShort(workout.date) : null,
                    workout.energyKcal !== null && workout.energyKcal >= 1
                      ? `${String(Math.round(workout.energyKcal))} kcal`
                      : null,
                    workout.distanceM !== null && workout.distanceM >= 100
                      ? `${(workout.distanceM / 1000).toFixed(1)} km`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <li
                      key={workout.id}
                      className="flex items-center justify-between gap-3 border-t border-line py-2 first:border-t-0 first:pt-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink">
                          {workout.rawActivity ??
                            formatWorkoutLabel(workout.activity)}
                        </p>
                        {details !== "" && (
                          <p className="text-xs text-muted">{details}</p>
                        )}
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-ink tabular-nums">
                        {formatDurationMinutes(workout.durationS)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}

      {/* All 6 calm signal groups (24 metrics) + Workouts summary */}
      {overview &&
        (populatedGroups.length > 0 || overview.recentWorkouts.length > 0) && (
          <div className="flex flex-col gap-5">
            {populatedGroups.map((group) => (
              <section
                key={group.id}
                aria-labelledby={`signal-group-${group.id}`}
              >
                <h2
                  id={`signal-group-${group.id}`}
                  className="mb-2 px-0.5 text-[0.6875rem] font-semibold tracking-[0.05em] text-muted uppercase"
                >
                  {group.title}
                </h2>
                <ul className="grid grid-cols-1 gap-2.5 @[480px]:grid-cols-2 @[720px]:grid-cols-3">
                  {group.items.map(({ entry, data }) => {
                    const formatted = formatPreviewDisplay(
                      data.key,
                      data.latest,
                    );
                    const dateLabel = data.latest
                      ? data.latest.date === overview.today
                        ? "Today"
                        : formatDayShort(data.latest.date)
                      : "No data";
                    const origin =
                      data.latest?.producer ??
                      (data.latest?.sourceId
                        ? sourceNames.get(data.latest.sourceId)
                        : undefined);
                    const daysSeries = data.days?.map((d) => d.value);
                    return (
                      <li key={data.key}>
                        <Link
                          to="/people/$personId/signals/$metric"
                          params={{ personId: person.id, metric: data.key }}
                          className="flex h-full flex-col gap-1.5 rounded-[14px] border border-line bg-surface px-3.5 py-3 transition-colors hover:bg-side"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-ink">
                              <span
                                aria-hidden
                                className={`size-2 shrink-0 rounded-[3px] ${entry.dotClass}`}
                              />
                              <span className="truncate">{entry.label}</span>
                            </span>
                            <ChevronRight
                              size={14}
                              className="shrink-0 text-muted"
                              aria-hidden
                            />
                          </div>

                          <div className="text-[1.125rem] leading-tight font-bold tracking-[-0.02em] text-ink tabular-nums">
                            {formatted.value}
                            {formatted.unit !== undefined && (
                              <span className="ml-1 text-[0.6875rem] font-semibold text-muted">
                                {formatted.unit}
                              </span>
                            )}
                          </div>

                          {daysSeries && (
                            <MiniChart
                              values={daysSeries}
                              colorVar={entry.chartVar}
                              kind={entry.chartKind}
                            />
                          )}

                          <div className="mt-auto flex items-center justify-between gap-2 pt-0.5 text-[0.6875rem] text-muted">
                            <span className="truncate">{dateLabel}</span>
                            {origin && (
                              <span className="max-w-[55%] truncate rounded bg-side px-1.5 py-0.25 font-medium text-muted">
                                {origin}
                              </span>
                            )}
                          </div>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}

            {metrics.workouts.length === 0 &&
              overview.recentWorkouts.length > 0 && (
                <section aria-labelledby="signals-recent-workouts">
                  <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
                    <h2
                      id="signals-recent-workouts"
                      className="text-[0.6875rem] font-semibold tracking-[0.05em] text-muted uppercase"
                    >
                      Workouts
                    </h2>
                    <Link
                      to="/people/$personId/signals/$metric"
                      params={{ personId: person.id, metric: "workout" }}
                      className="inline-flex items-center gap-0.5 text-xs font-semibold text-accent-ink hover:underline"
                    >
                      All workouts
                      <ArrowUpRight size={13} aria-hidden />
                    </Link>
                  </div>
                  <Link
                    to="/people/$personId/signals/$metric"
                    params={{ personId: person.id, metric: "workout" }}
                    className="block rounded-[14px] border border-line bg-surface px-4 py-3 transition-colors hover:bg-side"
                  >
                    <ul className="flex flex-col gap-2">
                      {overview.recentWorkouts.map((wk) => (
                        <li
                          key={wk.id}
                          className="flex items-center justify-between gap-3"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <Dumbbell
                              size={14}
                              className="shrink-0 text-muted"
                              aria-hidden
                            />
                            <span className="truncate text-xs font-semibold text-ink">
                              {formatWorkoutLabel(wk.activity)}
                            </span>
                            <span className="truncate text-xs text-muted">
                              {formatDayShort(localDatePart(wk.startedAt))}
                              {wk.producer ? ` · ${wk.producer}` : ""}
                            </span>
                          </span>
                          <span className="shrink-0 text-xs font-semibold text-ink tabular-nums">
                            {formatActiveMinutes(wk.activeMin)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Link>
                </section>
              )}
          </div>
        )}

      {/* Collapsible unrecorded signals section (zero clutter) */}
      {overview &&
        unrecordedCount > 0 &&
        (hasCoreHistory || hasAnySignalData) && (
          <section className="mt-5" aria-label="More signals">
            <button
              type="button"
              aria-expanded={showUnrecorded}
              onClick={() => {
                setShowUnrecorded((open) => !open);
              }}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-left text-xs font-semibold text-muted transition-colors hover:bg-side hover:text-ink"
            >
              <span>
                More signals ({plural(unrecordedCount, "signal", "signals")}{" "}
                with no data yet)
              </span>
              <ChevronDown
                size={14}
                aria-hidden
                className={`shrink-0 transition-transform ${showUnrecorded ? "rotate-180" : ""}`}
              />
            </button>

            {showUnrecorded && (
              <div className="mt-2.5 flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
                {unrecordedGroups.map((group) => (
                  <div key={group.id}>
                    <h3 className="mb-1.5 text-[0.6875rem] font-semibold tracking-[0.05em] text-muted uppercase">
                      {group.title}
                    </h3>
                    <ul className="grid grid-cols-1 gap-1.5 @[480px]:grid-cols-2 @[720px]:grid-cols-3">
                      {group.items.map((entry) => (
                        <li key={entry.key}>
                          <Link
                            to="/people/$personId/signals/$metric"
                            params={{ personId: person.id, metric: entry.key }}
                            className="flex items-center justify-between gap-2 rounded-lg border border-line/70 bg-page px-3 py-2 text-xs text-muted transition-colors hover:bg-side hover:text-ink"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                aria-hidden
                                className={`size-1.5 shrink-0 rounded-full ${entry.dotClass} opacity-60`}
                              />
                              <span className="truncate font-medium">
                                {entry.label}
                              </span>
                            </span>
                            <ChevronRight size={13} aria-hidden />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {overview.recentWorkouts.length === 0 && (
                  <div>
                    <h3 className="mb-1.5 text-[0.6875rem] font-semibold tracking-[0.05em] text-muted uppercase">
                      Workouts
                    </h3>
                    <Link
                      to="/people/$personId/signals/$metric"
                      params={{ personId: person.id, metric: "workout" }}
                      className="inline-flex items-center gap-2 rounded-lg border border-line/70 bg-page px-3 py-2 text-xs font-medium text-muted transition-colors hover:bg-side hover:text-ink"
                    >
                      <Dumbbell size={13} aria-hidden />
                      Workouts
                      <ChevronRight size={13} aria-hidden />
                    </Link>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

      {showConnectHealth && (
        <section
          aria-label="Apple Health"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-line bg-surface px-4 py-3.5"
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
                Sync sleep, heart rate, blood pressure, steps, and workouts into
                Signals.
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

      <SourcesDialog
        personId={person.id}
        overview={overview}
        open={sourcesOpen}
        onOpenChange={setSourcesOpen}
      />
    </div>
  );
}

// MARK: - Signal Detail Page (`/people/$personId/signals/$metric`)

export function SignalDetailPage({
  person,
  metric,
  source,
  producer,
  initialDate,
}: {
  person: Person;
  metric: string;
  source?: string;
  producer?: string;
  initialDate?: string;
}) {
  const entry = signalCatalogFor(metric);
  const navigate = useNavigate();
  const [sourcesOpen, setSourcesOpen] = useState(false);

  const overviewQuery = useDeviceOverview(person.id);
  const overview = overviewQuery.data;
  const [fallbackToday] = useState(() => localIsoDate(new Date()));
  const todayStr = overview?.today ?? fallbackToday;

  const isSeries = entry?.kind === "summary" || entry?.kind === "sleep";
  const isEventList = entry?.kind === "reading" || entry?.kind === "workout";

  const [period, setPeriod] = useState<SignalDetailPeriod>(() =>
    isEventList && initialDate === undefined ? "year" : "week",
  );
  const [chosenAnchor, setChosenAnchor] = useState<string | null>(
    initialDate ?? null,
  );

  // Track the reporting zone's today until the user explicitly chooses another date.
  const effectiveAnchor =
    chosenAnchor !== null
      ? chosenAnchor <= todayStr
        ? chosenAnchor
        : todayStr
      : todayStr;

  const periodSpec = useMemo(
    () =>
      signalPeriodQuery(period, effectiveAnchor, entry?.supports15m ?? false),
    [period, effectiveAnchor, entry?.supports15m],
  );

  const atLatestPeriod = isAtLatestSignalPeriod(
    period,
    effectiveAnchor,
    todayStr,
  );

  const seriesQuery = useDeviceDetail(
    person.id,
    metric,
    {
      ...(periodSpec.kind === "year"
        ? { year: String(periodSpec.year) }
        : {
            from: periodSpec.from,
            to: periodSpec.to,
            ...(entry?.kind === "summary" ? { grain: periodSpec.grain } : {}),
          }),
      ...(source !== undefined ? { sourceId: source } : {}),
      ...(entry?.kind !== "summary" && producer !== undefined
        ? { producer }
        : {}),
    },
    entry !== undefined && isSeries,
  );

  const pagesQuery = useDeviceReadingPages(
    person.id,
    metric,
    {
      ...(periodSpec.kind === "year"
        ? { year: String(periodSpec.year) }
        : { from: periodSpec.from, to: periodSpec.to }),
      ...(source !== undefined ? { sourceId: source } : {}),
      ...(producer !== undefined ? { producer } : {}),
    },
    entry !== undefined && isEventList,
  );

  const sourceNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of overview?.sources ?? []) map.set(s.id, s.name);
    for (const c of seriesQuery.data?.coverage ?? [])
      map.set(c.sourceId, c.name);
    for (const c of pagesQuery.data?.pages[0]?.coverage ?? []) {
      map.set(c.sourceId, c.name);
    }
    return map;
  }, [overview, seriesQuery.data, pagesQuery.data]);

  const producerNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of overview?.sources ?? []) {
      for (const p of s.producers) map.set(p.id, p.name);
    }
    return map;
  }, [overview]);

  const filterChoices = useMemo(() => {
    if (!entry) {
      return {
        mode: "none" as const,
        items: [] as { id: string; label: string }[],
      };
    }
    const sources = overview?.sources ?? [];
    const scopedSources =
      source !== undefined ? sources.filter((s) => s.id === source) : sources;
    if (entry.kind !== "summary") {
      const producerMap = new Map<string, string>();
      for (const s of scopedSources) {
        for (const p of s.producers) {
          if (p.metrics.includes(entry.key)) {
            producerMap.set(p.id, p.name);
          }
        }
      }
      if (producer !== undefined && !producerMap.has(producer)) {
        producerMap.set(producer, producerNames.get(producer) ?? producer);
      }
      if (producerMap.size > 1 || producer !== undefined) {
        return {
          mode: "producer" as const,
          items: Array.from(producerMap, ([id, label]) => ({
            id,
            label,
          })).toSorted((a, b) => a.label.localeCompare(b.label)),
        };
      }
    }
    const matchingSources = sources.filter((s) =>
      s.metrics.includes(entry.key),
    );
    const sourceItems = matchingSources.map((s) => ({
      id: s.id,
      label: s.name,
    }));
    if (
      source !== undefined &&
      !sourceItems.some((item) => item.id === source)
    ) {
      sourceItems.push({
        id: source,
        label: sourceNames.get(source) ?? source,
      });
    }
    if (sourceItems.length > 1 || source !== undefined) {
      return {
        mode: "source" as const,
        items: sourceItems,
      };
    }
    return {
      mode: "none" as const,
      items: [] as { id: string; label: string }[],
    };
  }, [entry, overview, producer, producerNames, source, sourceNames]);

  if (!entry) {
    return (
      <div className="mx-auto max-w-[920px] px-6 py-8">
        <Link
          to="/people/$personId/signals"
          params={{ personId: person.id }}
          className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink"
        >
          <ArrowLeft size={13} aria-hidden />
          Signals
        </Link>
        <p className="text-sm text-muted">There is no signal here.</p>
      </div>
    );
  }

  const updateFilter = (next: { source?: string; producer?: string }) => {
    void navigate({
      to: "/people/$personId/signals/$metric",
      params: { personId: person.id, metric: entry.key },
      search: next,
      replace: true,
    });
  };

  const stepPeriod = (direction: -1 | 1) => {
    setChosenAnchor(
      stepSignalPeriodAnchor(period, effectiveAnchor, todayStr, direction),
    );
  };

  const detailCoverage: readonly DeviceCoverage[] =
    seriesQuery.data?.coverage ?? pagesQuery.data?.pages[0]?.coverage ?? [];
  const reportingZone =
    seriesQuery.data?.reportingZone ??
    pagesQuery.data?.pages[0]?.reportingZone ??
    overview?.reportingZone;

  const showSourcesButton =
    (overview?.sources.length ?? 0) > 1 ||
    detailCoverage.length > 1 ||
    source !== undefined ||
    producer !== undefined;
  const showCoverageCard =
    detailCoverage.length > 1 ||
    detailCoverage.some(
      (cov) => cov.status === "empty_guarded" || cov.allowedFrom !== null,
    );

  const periodCaption =
    period === "year"
      ? String(
          periodSpec.kind === "year"
            ? periodSpec.year
            : effectiveAnchor.slice(0, 4),
        )
      : period === "month"
        ? formatMonthLong(effectiveAnchor.slice(0, 7))
        : period === "day"
          ? formatDayShort(effectiveAnchor)
          : formatRangeShort(periodSpec.from, periodSpec.to);

  const askAboutSignal = () => {
    const rangeWords =
      period === "year"
        ? `in ${periodCaption}`
        : period === "month"
          ? `in ${periodCaption}`
          : period === "day"
            ? `on ${effectiveAnchor}`
            : `from ${periodSpec.from} to ${periodSpec.to}`;
    const zoneWords = reportingZone ? ` (${reportingZone})` : "";
    const producerLabel =
      producer !== undefined ? (producerNames.get(producer) ?? producer) : null;
    const sourceLabel =
      source !== undefined ? (sourceNames.get(source) ?? source) : null;
    const filterWords =
      producerLabel !== null &&
      sourceLabel !== null &&
      sourceLabel !== producerLabel
        ? ` from ${producerLabel} via ${sourceLabel}`
        : producerLabel !== null
          ? ` from ${producerLabel}`
          : sourceLabel !== null
            ? ` from ${sourceLabel}`
            : "";
    const prompt = `Tell me about my ${entry.label.toLowerCase()} ${rangeWords}${filterWords}${zoneWords}.`;
    if (askRufi(person.id, [], prompt)) {
      openPanel();
    }
  };

  const activeError = isSeries ? seriesQuery.error : pagesQuery.error;
  const yearMonths: readonly DeviceMonthBucket[] | undefined =
    period === "year"
      ? (seriesQuery.data?.monthly ?? pagesQuery.data?.pages[0]?.monthly)
      : undefined;

  return (
    <div className="@container mx-auto max-w-[920px] px-6 pt-6 pb-10">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 @max-[1040px]/pane:pr-11">
        <div>
          <Link
            to="/people/$personId/signals"
            params={{ personId: person.id }}
            className="mb-1 inline-flex items-center gap-1 text-xs font-medium text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft size={13} aria-hidden />
            Signals
          </Link>
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className={`size-2.5 shrink-0 rounded-[4px] ${entry.dotClass}`}
            />
            <h1 className="text-[1.375rem] leading-tight font-bold tracking-[-0.02em]">
              {entry.label}
            </h1>
          </div>
          <p className="mt-0.5 text-xs text-muted">
            {entry.groupTitle}
            {reportingZone ? ` · ${reportingZone}` : ""}
            {entry.supports15m ? " · 15-minute & daily detail" : ""}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {showSourcesButton && (
            <button
              type="button"
              onClick={() => {
                setSourcesOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:bg-side"
            >
              <Layers size={13} className="text-muted" aria-hidden />
              Sources
            </button>
          )}
          <button
            type="button"
            {...ASKS}
            onClick={askAboutSignal}
            className={buttonLook({ look: "main" })}
          >
            <MessageCircle size={13} aria-hidden />
            Ask Rufi
          </button>
        </div>
      </div>

      {/* Source / Producer filter pills (only shown when >1 source/producer or filter is active) */}
      {(filterChoices.mode !== "none" ||
        source !== undefined ||
        producer !== undefined) && (
        <div
          role="group"
          aria-label="Filter by source"
          className="mb-4 flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            aria-pressed={source === undefined && producer === undefined}
            onClick={() => {
              updateFilter({});
            }}
            className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${
              source === undefined && producer === undefined
                ? "border-accent bg-accent text-on-accent"
                : "border-line bg-surface text-muted hover:bg-side hover:text-ink"
            }`}
          >
            All sources
          </button>
          {source !== undefined && filterChoices.mode !== "source" && (
            <button
              type="button"
              aria-pressed={true}
              onClick={() => {
                updateFilter(producer !== undefined ? { producer } : {});
              }}
              className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent px-2.5 py-1 text-xs font-semibold text-on-accent transition-colors"
            >
              <span>{sourceNames.get(source) ?? source}</span>
              <X size={11} aria-hidden />
            </button>
          )}
          {filterChoices.items.map((item) => {
            const active =
              filterChoices.mode === "producer"
                ? producer === item.id
                : source === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (filterChoices.mode === "producer") {
                    updateFilter({
                      ...(source !== undefined ? { source } : {}),
                      ...(active ? {} : { producer: item.id }),
                    });
                  } else {
                    updateFilter(active ? {} : { source: item.id });
                  }
                }}
                className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${
                  active
                    ? "border-accent bg-accent text-on-accent"
                    : "border-line bg-surface text-muted hover:bg-side hover:text-ink"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Day | Week | Month | Year period navigation across all 24 signals + Workouts */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Previous period"
            onClick={() => {
              stepPeriod(-1);
            }}
            className="flex size-8 items-center justify-center rounded-lg border border-line bg-surface text-ink hover:bg-side"
          >
            <ChevronLeft size={15} aria-hidden />
          </button>
          <span className="min-w-[140px] text-center text-xs font-semibold text-ink tabular-nums">
            {periodCaption}
          </span>
          <button
            type="button"
            aria-label="Next period"
            disabled={atLatestPeriod}
            onClick={() => {
              stepPeriod(1);
            }}
            className="flex size-8 items-center justify-center rounded-lg border border-line bg-surface text-ink hover:bg-side disabled:opacity-40"
          >
            <ChevronRight size={15} aria-hidden />
          </button>
          {!atLatestPeriod && (
            <button
              type="button"
              onClick={() => {
                setChosenAnchor(null);
              }}
              className="ml-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-accent-ink hover:bg-side"
            >
              {period === "year"
                ? "This year"
                : period === "month"
                  ? "This month"
                  : "Today"}
            </button>
          )}
        </div>

        <div
          role="group"
          aria-label="Detail range"
          className="inline-flex gap-0.5 rounded-[10px] bg-side p-0.5"
        >
          {(
            [
              ["day", "Day"],
              ["week", "Week"],
              ["month", "Month"],
              ["year", "Year"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={period === key}
              onClick={() => {
                setPeriod(key);
              }}
              className={`rounded-[8px] px-2.5 py-1 text-xs font-semibold transition-colors ${
                period === key
                  ? "bg-surface text-ink shadow-sm"
                  : "text-muted hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {activeError && (
        <div className="mb-4">
          <Problem
            error={activeError}
            retry={() => {
              if (isSeries) void seriesQuery.refetch();
              else void pagesQuery.refetch();
            }}
          />
        </div>
      )}

      {isSeries && seriesQuery.isPending && (
        <p className="py-10 text-center text-xs text-muted">Loading…</p>
      )}
      {isEventList && pagesQuery.isPending && (
        <p className="py-10 text-center text-xs text-muted">Loading…</p>
      )}

      {period === "year" && yearMonths !== undefined && (
        <YearDetailBody
          entry={entry}
          year={
            periodSpec.kind === "year"
              ? periodSpec.year
              : Number(todayStr.slice(0, 4))
          }
          months={yearMonths}
        />
      )}

      {period !== "year" && seriesQuery.data?.kind === "summary" && (
        <SummaryDetailBody
          entry={entry}
          metricKey={seriesQuery.data.metric}
          grain={seriesQuery.data.grain}
          reportingZone={seriesQuery.data.reportingZone}
          from={periodSpec.from}
          to={periodSpec.to}
          items={seriesQuery.data.items}
          sourceNames={sourceNames}
        />
      )}

      {period !== "year" && seriesQuery.data?.kind === "sleep" && (
        <SleepDetailBody
          from={periodSpec.from}
          to={periodSpec.to}
          items={seriesQuery.data.items}
          sourceNames={sourceNames}
        />
      )}

      {entry.kind === "reading" && pagesQuery.data && (
        <div className={period === "year" ? "mt-4" : ""}>
          <ReadingsDetailBody
            metricKey={entry.key as DeviceMetricKey}
            items={pagesQuery.data.pages.flatMap((p) =>
              p.kind === "reading" ? p.items : [],
            )}
            sourceNames={sourceNames}
            hasMore={pagesQuery.hasNextPage}
            loadingMore={pagesQuery.isFetchingNextPage}
            onLoadMore={() => {
              void pagesQuery.fetchNextPage();
            }}
          />
        </div>
      )}

      {entry.kind === "workout" && pagesQuery.data && (
        <div className={period === "year" ? "mt-4" : ""}>
          <WorkoutsDetailBody
            items={pagesQuery.data.pages.flatMap((p) =>
              p.kind === "workout" ? p.items : [],
            )}
            sourceNames={sourceNames}
            hasMore={pagesQuery.hasNextPage}
            loadingMore={pagesQuery.isFetchingNextPage}
            onLoadMore={() => {
              void pagesQuery.fetchNextPage();
            }}
          />
        </div>
      )}

      {showCoverageCard && (
        <section
          aria-label="Sync coverage"
          className="mt-6 rounded-[14px] border border-line bg-surface px-4 py-3 text-xs"
        >
          <h2 className="mb-2 text-[0.6875rem] font-semibold tracking-[0.05em] text-muted uppercase">
            Source coverage
          </h2>
          <ul className="flex flex-col gap-2">
            {detailCoverage.map((cov) => (
              <li
                key={cov.sourceId}
                className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-2 first:border-t-0 first:pt-0"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-ink">{cov.name}</span>
                  <span className="ml-1.5 text-muted">
                    {formatSystemLabel(cov.system)}
                  </span>
                  {cov.status === "empty_guarded" && (
                    <span className="ml-2 rounded bg-side px-1.5 py-0.5 text-[0.6875rem] text-muted">
                      Earlier history kept after empty read
                    </span>
                  )}
                </div>
                <div className="text-[0.71875rem] text-muted">
                  {cov.syncedAt
                    ? `Synced ${formatInstantShort(cov.syncedAt)}`
                    : "Not synced for this signal"}
                  {cov.historyFrom ? ` · Back to ${cov.historyFrom}` : ""}
                  {cov.allowedFrom ? ` · Access from ${cov.allowedFrom}` : ""}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <SourcesDialog
        personId={person.id}
        overview={overview}
        open={sourcesOpen}
        onOpenChange={setSourcesOpen}
      />
    </div>
  );
}

/** Resolves UTC epoch ms for local midnight (`YYYY-MM-DDT00:00:00`) in an IANA zone. */
function localMidnightUtcMs(isoDate: string, zone: string): number | null {
  const [y = 0, m = 1, d = 1] = isoDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return null;
  }
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const wallUtc = Date.UTC(y, m - 1, d, 0, 0, 0);
    let guess = wallUtc;
    for (let i = 0; i < 3; i++) {
      const parts = fmt.formatToParts(new Date(guess));
      const num = (t: string) =>
        Number(parts.find((p) => p.type === t)?.value ?? 0);
      const localAsUtc = Date.UTC(
        num("year"),
        num("month") - 1,
        num("day"),
        num("hour") % 24,
        num("minute"),
        num("second"),
      );
      const diff = localAsUtc - wallUtc;
      if (diff === 0) break;
      guess -= diff;
    }
    return guess;
  } catch {
    return null;
  }
}

function build15mDaySlots(
  isoDate: string,
  zone: string,
  items: readonly DeviceBucket[],
): { key: string; label: string; value: number | null }[] {
  const dayStart = localMidnightUtcMs(isoDate, zone);
  const dayEnd = localMidnightUtcMs(shiftDays(isoDate, 1), zone);
  const stepMs = 15 * 60_000;
  if (
    dayStart === null ||
    dayEnd === null ||
    dayEnd <= dayStart ||
    (dayEnd - dayStart) / stepMs > 110
  ) {
    return items.map((b) => ({
      key: b.startedAt,
      label: localClockTime(b.startedAt),
      value: b.sum ?? b.mean,
    }));
  }
  const slotCount = Math.round((dayEnd - dayStart) / stepMs);
  const bySlot = new Map<number, DeviceBucket>();
  for (const b of items) {
    const ms = Date.parse(b.startedAt);
    if (!Number.isFinite(ms)) continue;
    const idx = Math.round((ms - dayStart) / stepMs);
    if (idx >= 0 && idx < slotCount) bySlot.set(idx, b);
  }
  const timeFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  const seenLabels = new Set<string>();
  const slots: { key: string; label: string; value: number | null }[] = [];
  for (let i = 0; i < slotCount; i++) {
    const ms = dayStart + i * stepMs;
    const bucket = bySlot.get(i);
    const rawClock = bucket
      ? localClockTime(bucket.startedAt)
      : timeFmt.format(new Date(ms));
    const offset = bucket ? localUtcOffset(bucket.startedAt) : "";
    const label = seenLabels.has(rawClock)
      ? offset !== ""
        ? `${rawClock} ${offset}`
        : `${rawClock} (2)`
      : rawClock;
    seenLabels.add(rawClock);
    slots.push({
      key: bucket?.startedAt ?? String(ms),
      label,
      value: bucket ? (bucket.sum ?? bucket.mean) : null,
    });
  }
  return slots;
}

/** Interactive summary detail: chart (bars or broken line) + stats + dated table. */
function SummaryDetailBody({
  entry,
  metricKey,
  grain,
  reportingZone,
  from,
  to,
  items,
  sourceNames,
}: {
  entry: SignalCatalogEntry;
  metricKey: DeviceMetricKey;
  grain: "15m" | "day";
  reportingZone: string;
  from: string;
  to: string;
  items: readonly DeviceBucket[];
  sourceNames: ReadonlyMap<string, string>;
}) {
  const numericValues = items
    .map((b) => b.sum ?? b.mean)
    .filter((v): v is number => v !== null);
  const isSum = entry.chartKind === "bars";
  const total =
    isSum && numericValues.length > 0
      ? numericValues.reduce((s, v) => s + v, 0)
      : null;
  const mean = avgOf(numericValues);
  const low = items.reduce<number | null>((acc, b) => {
    const v = b.min ?? b.mean ?? b.sum;
    return v === null ? acc : acc === null ? v : Math.min(acc, v);
  }, null);
  const high = items.reduce<number | null>((acc, b) => {
    const v = b.max ?? b.mean ?? b.sum;
    return v === null ? acc : acc === null ? v : Math.max(acc, v);
  }, null);

  // Build calendar-aligned series for day grain or elapsed-time 15m grid (handles sparse data & DST)
  const chartSlots = useMemo(() => {
    if (grain === "15m") {
      return build15mDaySlots(from, reportingZone, items);
    }
    const byDate = new Map(items.map((b) => [b.date, b]));
    const slots: { key: string; label: string; value: number | null }[] = [];
    let cursor = from;
    while (cursor <= to && slots.length < 400) {
      const bucket = byDate.get(cursor);
      slots.push({
        key: cursor,
        label: cursor.slice(8),
        value: bucket ? (bucket.sum ?? bucket.mean) : null,
      });
      cursor = shiftDays(cursor, 1);
    }
    return slots;
  }, [grain, from, to, reportingZone, items]);

  const repeated15mClocks = useMemo(() => {
    const counts = new Map<string, number>();
    if (grain !== "15m") return counts;
    for (const b of items) {
      const clock = localClockTime(b.startedAt);
      counts.set(clock, (counts.get(clock) ?? 0) + 1);
    }
    return counts;
  }, [grain, items]);

  if (items.length === 0) {
    return (
      <div className="rounded-[14px] border border-line bg-surface px-5 py-8 text-center text-xs text-muted">
        No {entry.label.toLowerCase()} readings for this period.
      </div>
    );
  }

  const headline = formatSignalNumber(
    metricKey,
    grain === "15m" && isSum ? total : mean,
  );
  const totalFmt = total !== null ? formatSignalNumber(metricKey, total) : null;
  const lowFmt = low !== null ? formatSignalNumber(metricKey, low) : null;
  const highFmt = high !== null ? formatSignalNumber(metricKey, high) : null;

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-[14px] border border-line bg-surface p-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
              {grain === "15m"
                ? isSum
                  ? "Day total (15-minute buckets)"
                  : "Interval average (15-minute buckets)"
                : isSum
                  ? "Daily average"
                  : "Period average"}
            </p>
            <p className="text-[1.5rem] leading-tight font-bold tracking-[-0.02em] text-ink tabular-nums">
              {headline.value}
              {headline.unit !== undefined && (
                <span className="ml-1.5 text-xs font-semibold text-muted">
                  {headline.unit}
                </span>
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-3 text-xs text-muted tabular-nums">
            {totalFmt && grain === "day" && (
              <span>
                Total:{" "}
                <strong className="font-semibold text-ink">
                  {totalFmt.value}
                  {totalFmt.unit ? ` ${totalFmt.unit}` : ""}
                </strong>
              </span>
            )}
            {lowFmt && highFmt && !isSum && (
              <span>
                Range:{" "}
                <strong className="font-semibold text-ink">
                  {lowFmt.value}–{highFmt.value}
                  {highFmt.unit ? ` ${highFmt.unit}` : ""}
                </strong>
              </span>
            )}
            <span>
              {grain === "15m"
                ? plural(items.length, "interval", "intervals")
                : `${String(items.length)} of ${String(chartSlots.length)} days`}
            </span>
          </div>
        </div>

        <DetailSeriesChart
          slots={chartSlots}
          colorVar={entry.chartVar}
          kind={entry.chartKind}
          ariaLabel={`${entry.label} chart`}
        />
      </section>

      <section
        aria-label={grain === "15m" ? "15-minute intervals" : "Daily values"}
        className="rounded-[14px] border border-line bg-surface px-4 py-3"
      >
        <h2 className="mb-2 text-[0.8125rem] font-bold text-ink">
          {grain === "15m" ? "15-minute intervals" : "Daily breakdown"}
        </h2>
        <ul>
          {items.toReversed().map((bucket) => {
            const val = formatSignalNumber(
              metricKey,
              bucket.sum ?? bucket.mean,
            );
            const rangeText =
              bucket.min !== null &&
              bucket.max !== null &&
              Math.round(bucket.min) !== Math.round(bucket.max)
                ? `${formatSignalNumber(metricKey, bucket.min).value}–${formatSignalNumber(metricKey, bucket.max).value}`
                : null;
            const sourceLabel = sourceNames.get(bucket.sourceId);
            return (
              <li
                key={`${bucket.startedAt}:${bucket.sourceId}`}
                className="flex items-center justify-between gap-3 border-t border-line py-2 text-xs first:border-t-0 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-ink tabular-nums">
                    {grain === "15m"
                      ? (() => {
                          const startClock = localClockTime(bucket.startedAt);
                          const rangeText = `${startClock} – ${localClockTime(bucket.endedAt)}`;
                          const isRepeated =
                            (repeated15mClocks.get(startClock) ?? 0) > 1;
                          const off = isRepeated
                            ? localUtcOffset(bucket.startedAt)
                            : "";
                          return off !== "" ? `${rangeText} ${off}` : rangeText;
                        })()
                      : formatDayShort(bucket.date)}
                  </p>
                  <p className="text-[0.71875rem] text-muted">
                    {[
                      sourceLabel,
                      rangeText ? `Range ${rangeText}` : null,
                      bucket.sampleCount !== null && bucket.sampleCount > 0
                        ? plural(bucket.sampleCount, "sample", "samples")
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <span className="shrink-0 font-bold text-ink tabular-nums">
                  {val.value}
                  {val.unit ? (
                    <span className="ml-1 font-medium text-muted">
                      {val.unit}
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

/** Larger accessible SVG series chart for SignalDetailPage (bars or broken line). */
function DetailSeriesChart({
  slots,
  colorVar,
  kind,
  ariaLabel,
}: {
  slots: readonly { key: string; label: string; value: number | null }[];
  colorVar: string;
  kind: "bars" | "line";
  ariaLabel: string;
}) {
  const w = 640;
  const h = 140;
  const padX = 12;
  const padTop = 12;
  const padBottom = 24;
  const plotH = h - padTop - padBottom;
  const plotW = w - padX * 2;
  const present = slots
    .map((s) => s.value)
    .filter((v): v is number => v !== null);
  if (present.length === 0) return null;

  const maxVal = Math.max(...present);
  const minVal = kind === "bars" ? 0 : Math.min(...present);
  const span = maxVal - minVal || 1;
  const count = Math.max(1, slots.length);
  const stepLabelEvery = count <= 12 ? 1 : Math.max(1, Math.ceil(count / 7));

  if (kind === "line") {
    const path: string[] = [];
    const points: { x: number; y: number; key: string }[] = [];
    const denom = Math.max(1, count - 1);
    slots.forEach((slot, idx) => {
      if (slot.value === null) return;
      const x = padX + (count === 1 ? plotW / 2 : (idx / denom) * plotW);
      const y =
        padTop + plotH - ((slot.value - minVal) / span) * (plotH - 8) - 4;
      points.push({ x, y, key: slot.key });
      const prevNull = slots[idx - 1]?.value == null;
      path.push(`${prevNull ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    });

    return (
      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${String(w)} ${String(h)}`}
        className="h-[150px] w-full"
      >
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={w - padX}
          y2={padTop + plotH}
          stroke="var(--line)"
          strokeWidth="1"
        />
        <path
          d={path.join(" ")}
          fill="none"
          stroke={colorVar}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {points.map((pt) => (
          <circle key={pt.key} cx={pt.x} cy={pt.y} r="3.5" fill={colorVar} />
        ))}
        {slots.map((slot, idx) => {
          if (idx % stepLabelEvery !== 0 && idx !== count - 1) return null;
          const x = padX + (count === 1 ? plotW / 2 : (idx / denom) * plotW);
          return (
            <text
              key={slot.key}
              x={x}
              y={h - 6}
              textAnchor="middle"
              fill="var(--muted)"
              fontSize="10"
            >
              {slot.label}
            </text>
          );
        })}
      </svg>
    );
  }

  const gap = count > 24 ? 2 : 5;
  const bw = Math.max(3, (plotW - gap * (count - 1)) / count);
  return (
    <svg
      role="img"
      aria-label={ariaLabel}
      viewBox={`0 0 ${String(w)} ${String(h)}`}
      className="h-[150px] w-full"
    >
      <line
        x1={padX}
        y1={padTop + plotH}
        x2={w - padX}
        y2={padTop + plotH}
        stroke="var(--line)"
        strokeWidth="1"
      />
      {slots.map((slot, idx) => {
        const x = padX + idx * (bw + gap);
        const cx = x + bw / 2;
        const showLabel = idx % stepLabelEvery === 0 || idx === count - 1;
        return (
          <g key={slot.key}>
            {slot.value !== null ? (
              <rect
                x={x.toFixed(1)}
                y={(
                  padTop +
                  plotH -
                  Math.max(4, (slot.value / (maxVal || 1)) * (plotH - 4))
                ).toFixed(1)}
                width={bw.toFixed(1)}
                height={Math.max(
                  4,
                  (slot.value / (maxVal || 1)) * (plotH - 4),
                ).toFixed(1)}
                rx={Math.min(4, bw / 2)}
                fill={colorVar}
                opacity={0.85}
              />
            ) : (
              <rect
                x={x.toFixed(1)}
                y={(padTop + plotH - 3).toFixed(1)}
                width={bw.toFixed(1)}
                height={3}
                rx={1.5}
                fill="var(--line)"
                opacity={0.7}
              />
            )}
            {showLabel && (
              <text
                x={cx}
                y={h - 6}
                textAnchor="middle"
                fill="var(--muted)"
                fontSize="10"
              >
                {slot.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

type DecodedSleepNight = Extract<
  DecodedDeviceDetail,
  { kind: "sleep" }
>["items"][number];

/** Sleep detail: main sleep chart + per-night episodes (main + naps + stages). */
function SleepDetailBody({
  from,
  to,
  items,
  sourceNames,
}: {
  from: string;
  to: string;
  items: readonly DecodedSleepNight[];
  sourceNames: ReadonlyMap<string, string>;
}) {
  const slots = useMemo(() => {
    const byDate = new Map(items.map((n) => [n.date, n]));
    const result: { key: string; label: string; value: number | null }[] = [];
    let cursor = from;
    while (cursor <= to && result.length < 400) {
      const night = byDate.get(cursor);
      result.push({
        key: cursor,
        label: cursor.slice(8),
        value: night ? night.mainMin : null,
      });
      cursor = shiftDays(cursor, 1);
    }
    return result;
  }, [from, to, items]);

  if (items.length === 0) {
    return (
      <div className="rounded-[14px] border border-line bg-surface px-5 py-8 text-center text-xs text-muted">
        No sleep sessions for this period.
      </div>
    );
  }

  const avgMain = avgOf(items.map((n) => n.mainMin));

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-[14px] border border-line bg-surface p-4">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <div>
            <p className="text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
              Average main sleep
            </p>
            <p className="text-[1.5rem] leading-tight font-bold tracking-[-0.02em] text-ink tabular-nums">
              {formatSleep(avgMain)}
            </p>
          </div>
          <span className="text-xs text-muted tabular-nums">
            {items.length} of {slots.length} nights
          </span>
        </div>
        <DetailSeriesChart
          slots={slots}
          colorVar="var(--chart-1)"
          kind="bars"
          ariaLabel="Main sleep chart"
        />
      </section>

      <ul className="flex flex-col gap-2.5">
        {items.toReversed().map((night) => (
          <li
            key={night.date}
            className="rounded-[14px] border border-line bg-surface p-4"
          >
            <div className="mb-2.5 flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">
                {formatDayShort(night.date)}
              </h2>
              <span className="text-sm font-bold text-ink tabular-nums">
                {formatSleep(night.mainMin)}
                {night.napMin > 0 && (
                  <span className="ml-1.5 text-xs font-medium text-muted">
                    + {String(Math.round(night.napMin))}m nap
                  </span>
                )}
              </span>
            </div>
            <ul className="flex flex-col gap-2">
              {night.episodes.map((ep, idx) => {
                const stages = [
                  ep.deepMin !== null && ep.deepMin > 0
                    ? `Deep ${formatSleep(ep.deepMin)}`
                    : null,
                  ep.coreMin !== null && ep.coreMin > 0
                    ? `Core ${formatSleep(ep.coreMin)}`
                    : null,
                  ep.remMin !== null && ep.remMin > 0
                    ? `REM ${formatSleep(ep.remMin)}`
                    : null,
                  ep.awakeMin > 0 ? `Awake ${formatSleep(ep.awakeMin)}` : null,
                ].filter(Boolean);
                const conn = ep.sourceId
                  ? sourceNames.get(ep.sourceId)
                  : undefined;
                return (
                  <li
                    key={`${ep.startedAt}:${String(idx)}`}
                    className="rounded-lg bg-side/50 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-ink">
                        {ep.kind === "main" ? "Main sleep" : "Nap"} ·{" "}
                        <span className="font-medium text-muted tabular-nums">
                          {localClockTime(ep.startedAt)} –{" "}
                          {localClockTime(ep.endedAt)}
                        </span>
                      </span>
                      <span className="font-semibold text-ink tabular-nums">
                        {formatSleep(ep.asleepMin)}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[0.71875rem] text-muted">
                      <span>
                        {stages.length > 0
                          ? stages.join(" · ")
                          : "No sleep stages reported"}
                      </span>
                      <span>
                        {[ep.producer, conn].filter(Boolean).join(" via ")}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Paginated individual readings (BP, weight, body fat, glucose, ECG, alerts, AFib). */
function ReadingsDetailBody({
  metricKey,
  items,
  sourceNames,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  metricKey: DeviceMetricKey;
  items: readonly DeviceReading[];
  sourceNames: ReadonlyMap<string, string>;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  if (items.length === 0) {
    return (
      <div className="rounded-[14px] border border-line bg-surface px-5 py-8 text-center text-xs text-muted">
        No readings recorded yet.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <section
        aria-label="Readings"
        className="rounded-[14px] border border-line bg-surface px-4 py-3"
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-[0.8125rem] font-bold text-ink">Readings</h2>
          <span className="text-xs text-muted tabular-nums">
            {plural(items.length, "reading", "readings")}
            {hasMore ? "+" : ""}
          </span>
        </div>
        <ul>
          {items.map((item) => {
            const formatted = formatSignalNumber(
              metricKey,
              item.value,
              item.value2,
              item.label,
            );
            const tags = formatReadingContext(metricKey, item);
            const conn = sourceNames.get(item.sourceId);
            const origin = [
              item.producer,
              item.device && item.device !== item.producer ? item.device : null,
              conn && conn !== item.producer ? `via ${conn}` : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-2.5 first:border-t-0 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="text-[0.9375rem] font-bold text-ink tabular-nums">
                      {formatted.value}
                      {formatted.unit !== undefined && (
                        <span className="ml-1 text-xs font-semibold text-muted">
                          {formatted.unit}
                        </span>
                      )}
                    </span>
                    {tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  <p className="mt-0.5 text-xs text-muted">{origin}</p>
                </div>
                <div className="shrink-0 text-right text-xs tabular-nums">
                  <p className="font-semibold text-ink">
                    {formatDayShort(localDatePart(item.startedAt))}
                  </p>
                  <p className="text-[0.71875rem] text-muted">
                    {localClockTime(item.startedAt)}
                    {localUtcOffset(item.startedAt) !== ""
                      ? ` ${localUtcOffset(item.startedAt)}`
                      : ""}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {hasMore && (
        <div className="flex justify-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className={buttonLook({ look: "plain" })}
          >
            {loadingMore ? "Loading…" : "Load older readings"}
          </button>
        </div>
      )}
    </div>
  );
}

/** Paginated Workouts detail list showing activity, duration, distance, energy, HR, and source. */
function WorkoutsDetailBody({
  items,
  sourceNames,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  items: readonly DeviceWorkout[];
  sourceNames: ReadonlyMap<string, string>;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  if (items.length === 0) {
    return (
      <div className="rounded-[14px] border border-line bg-surface px-5 py-8 text-center text-xs text-muted">
        No workouts recorded yet.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <section
        aria-label="Workout sessions"
        className="rounded-[14px] border border-line bg-surface px-4 py-3"
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-[0.8125rem] font-bold text-ink">Sessions</h2>
          <span className="text-xs text-muted tabular-nums">
            {plural(items.length, "session", "sessions")}
            {hasMore ? "+" : ""}
          </span>
        </div>
        <ul>
          {items.map((wk) => {
            const stats = [
              wk.distanceM !== null && wk.distanceM >= 100
                ? `${(wk.distanceM / 1000).toFixed(2)} km`
                : null,
              wk.energyKcal !== null && wk.energyKcal >= 1
                ? `${String(Math.round(wk.energyKcal))} kcal`
                : null,
              wk.hrAvgBpm !== null
                ? `Avg ${String(Math.round(wk.hrAvgBpm))} bpm`
                : null,
              wk.hrMaxBpm !== null
                ? `Max ${String(Math.round(wk.hrMaxBpm))} bpm`
                : null,
            ].filter(Boolean);
            const conn = sourceNames.get(wk.sourceId);
            const origin = [
              wk.producer,
              wk.device && wk.device !== wk.producer ? wk.device : null,
              conn && conn !== wk.producer ? `via ${conn}` : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <li
                key={wk.id}
                className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-ink">
                      {formatWorkoutLabel(wk.activity)}
                    </span>
                    {wk.indoor === true && (
                      <span className="rounded bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted">
                        Indoor
                      </span>
                    )}
                  </div>
                  {stats.length > 0 && (
                    <p className="mt-0.5 text-xs font-medium text-ink/85 tabular-nums">
                      {stats.join(" · ")}
                    </p>
                  )}
                  <p className="mt-0.5 text-[0.71875rem] text-muted">
                    {origin}
                  </p>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <p className="text-sm font-bold text-ink">
                    {formatActiveMinutes(wk.activeMin)}
                  </p>
                  <p className="text-[0.71875rem] text-muted">
                    {formatDayShort(localDatePart(wk.startedAt))} ·{" "}
                    {localClockTime(wk.startedAt)}–{localClockTime(wk.endedAt)}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {hasMore && (
        <div className="flex justify-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className={buttonLook({ look: "plain" })}
          >
            {loadingMore ? "Loading…" : "Load older workouts"}
          </button>
        </div>
      )}
    </div>
  );
}

/** 12-month calendar year overview: monthly Jan–Dec chart, Average / Min / Max cards, and monthly breakdown. */
function YearDetailBody({
  entry,
  year,
  months,
}: {
  entry: SignalCatalogEntry;
  year: number;
  months: readonly DeviceMonthBucket[];
}) {
  const stats = useMemo(() => summarizeYearMonths(months), [months]);
  const isWorkout = entry.kind === "workout";
  const isEventOnly =
    entry.kind === "reading" && stats.average === null && stats.totalCount > 0;

  const formatMetricVal = (
    val: number | null,
    val2?: number | null,
  ): string => {
    if (val === null) return "—";
    if (isWorkout) return formatActiveMinutes(val);
    const fmt = formatSignalNumber(entry.key as DeviceMetricKey, val, val2);
    return fmt.unit ? `${fmt.value} ${fmt.unit}` : fmt.value;
  };

  const chartSlots = useMemo(
    () =>
      months.map((bucket, idx) => {
        let value: number | null;
        if (isWorkout) {
          value = bucket.count > 0 ? bucket.sum : null;
        } else if (isEventOnly) {
          value = bucket.count > 0 ? bucket.count : null;
        } else {
          value = bucket.count > 0 ? bucket.mean : null;
        }
        return {
          key: bucket.month,
          label: MONTHS_SHORT[idx] ?? bucket.month.slice(5),
          value,
        };
      }),
    [months, isWorkout, isEventOnly],
  );

  if (stats.totalCount === 0) {
    return (
      <div className="rounded-[14px] border border-line bg-surface px-5 py-8 text-center text-xs text-muted">
        No {entry.label.toLowerCase()} readings in {String(year)}.
      </div>
    );
  }

  const headlineLabel = isWorkout
    ? "Total active time"
    : isEventOnly
      ? "Total events"
      : entry.kind === "reading"
        ? "Yearly average"
        : entry.kind === "sleep"
          ? "Average main sleep"
          : entry.chartKind === "bars"
            ? "Daily average"
            : "Yearly average";

  const headlineText = isWorkout
    ? formatActiveMinutes(stats.totalSum ?? 0)
    : isEventOnly
      ? plural(stats.totalCount, "event", "events")
      : formatMetricVal(stats.average, stats.average2);

  const summaryCards: { label: string; value: string }[] = isEventOnly
    ? [
        { label: "Total", value: String(stats.totalCount) },
        {
          label: "Active months",
          value: `${String(stats.recordedMonths)} of 12`,
        },
        {
          label: "Peak month",
          value: String(Math.max(...months.map((m) => m.count))),
        },
      ]
    : [
        {
          label: "Average",
          value: formatMetricVal(stats.average, stats.average2),
        },
        { label: "Min", value: formatMetricVal(stats.min) },
        { label: "Max", value: formatMetricVal(stats.max) },
      ];

  const recordedMonths = months.filter((m) => m.count > 0).toReversed();

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-[14px] border border-line bg-surface p-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
              {headlineLabel} · {String(year)}
            </p>
            <p className="text-[1.5rem] leading-tight font-bold tracking-[-0.02em] text-ink tabular-nums">
              {headlineText}
            </p>
          </div>
          <span className="text-xs text-muted tabular-nums">
            {isWorkout
              ? plural(stats.totalCount, "session", "sessions")
              : entry.kind === "reading"
                ? plural(stats.totalCount, "reading", "readings")
                : entry.kind === "sleep"
                  ? plural(stats.totalCount, "night", "nights")
                  : plural(stats.totalCount, "day", "days")}
            {" · "}
            {plural(stats.recordedMonths, "month", "months")}
          </span>
        </div>

        <DetailSeriesChart
          slots={chartSlots}
          colorVar={entry.chartVar}
          kind={isWorkout || isEventOnly ? "bars" : entry.chartKind}
          ariaLabel={`${entry.label} ${String(year)} monthly chart`}
        />
      </section>

      <section aria-label="Year summary" className="grid grid-cols-3 gap-2.5">
        {summaryCards.map((card) => (
          <div
            key={card.label}
            className="rounded-[14px] border border-line bg-surface px-3.5 py-2.5"
          >
            <p className="text-[0.6875rem] font-semibold text-muted">
              {card.label}
            </p>
            <p className="mt-0.5 text-sm font-bold text-ink tabular-nums">
              {card.value}
            </p>
          </div>
        ))}
      </section>

      {recordedMonths.length > 0 && (
        <section
          aria-label="Monthly breakdown"
          className="rounded-[14px] border border-line bg-surface px-4 py-3"
        >
          <h2 className="mb-2 text-[0.8125rem] font-bold text-ink">
            Monthly breakdown
          </h2>
          <ul>
            {recordedMonths.map((bucket) => {
              const totalFmt =
                entry.chartKind === "bars" &&
                entry.kind === "summary" &&
                bucket.sum !== null
                  ? formatMetricVal(bucket.sum)
                  : null;
              const unitLabel = isWorkout
                ? plural(bucket.count, "session", "sessions")
                : entry.kind === "reading"
                  ? plural(bucket.count, "reading", "readings")
                  : entry.kind === "sleep"
                    ? plural(bucket.count, "night", "nights")
                    : plural(bucket.count, "day", "days");
              const primaryValue = isWorkout
                ? formatActiveMinutes(bucket.sum ?? 0)
                : isEventOnly || bucket.mean === null
                  ? plural(bucket.count, "event", "events")
                  : formatMetricVal(bucket.mean, bucket.mean2);
              const meta = [
                unitLabel,
                isWorkout && bucket.mean !== null
                  ? `Avg ${formatActiveMinutes(bucket.mean)}`
                  : null,
                totalFmt ? `Total ${totalFmt}` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <li
                  key={bucket.month}
                  className="flex items-center justify-between gap-3 border-t border-line py-2 text-xs first:border-t-0 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">
                      {formatMonthLong(bucket.month)}
                    </p>
                    <p className="text-[0.71875rem] text-muted tabular-nums">
                      {meta}
                    </p>
                  </div>
                  <span className="shrink-0 font-bold text-ink tabular-nums">
                    {primaryValue}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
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
