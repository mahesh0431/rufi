import type { Person } from "@rufi/contracts";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Dumbbell,
  Layers,
  Smartphone,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  useDeviceOverview,
  useHealthHistory,
  type DecodedDeviceOverview,
} from "./reads.ts";
import { SettingsLink } from "./settings-link.tsx";
import {
  formatPreviewDisplay,
  localDatePart,
  SIGNAL_GROUP_LIST,
  signalCatalogFor,
  type SignalCatalogEntry,
} from "./signal-catalog.ts";
import { buttonLook, Problem } from "./ui.tsx";
import {
  plural,
  localIsoDate,
  shiftMonth,
  formatDayShort,
  formatInstantShort,
  formatSleep,
  formatWorkoutLabel,
  formatDurationMinutes,
  formatActiveMinutes,
} from "./signals/format.ts";
import { MiniChart, SignalMetricCard } from "./signals/cards.tsx";
import { SourcesDialog } from "./signals/sources.tsx";
import { useSignalPeriod, SignalPeriodPicker } from "./signals/period.tsx";

export { SignalDetailPage } from "./signals/detail.tsx";
export {
  formatActiveMinutes,
  formatDayShort,
  formatWorkoutLabel,
  localIsoDate,
  plural,
  MiniChart,
  SignalMetricCard,
};

export function SignalsPage({ person }: { person: Person }) {
  const [now, setNow] = useState(() => new Date());
  const [sourcesOpen, setSourcesOpen] = useState(false);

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
  const period = useSignalPeriod(history, todayStr);
  const {
    grain,
    setGrain,
    selectedDay,
    metrics,
    nap,
    isPastPeriod,
    jumpToToday,
    subtitle,
  } = period;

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

  const populatedGroups = useMemo(() => {
    const populated: {
      id: string;
      title: string;
      items: {
        entry: SignalCatalogEntry;
        data: DecodedDeviceOverview["metrics"][number];
      }[];
    }[] = [];
    for (const group of SIGNAL_GROUP_LIST) {
      const syncedItems: {
        entry: SignalCatalogEntry;
        data: DecodedDeviceOverview["metrics"][number];
      }[] = [];
      for (const key of group.metrics) {
        const entry = signalCatalogFor(key);
        if (!entry) continue;
        const data = overviewByKey.get(key);
        if (data?.latest) {
          syncedItems.push({ entry, data });
        }
      }
      if (syncedItems.length > 0) {
        populated.push({
          id: group.id,
          title: group.title,
          items: syncedItems,
        });
      }
    }
    return populated;
  }, [overviewByKey]);

  const syncedIso = overview?.lastSyncAt ?? history?.lastSyncAt ?? null;
  const synced = syncedIso ? formatInstantShort(syncedIso) : null;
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
          <SignalPeriodPicker period={period} />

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
