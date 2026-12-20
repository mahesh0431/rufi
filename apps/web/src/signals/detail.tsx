import type { Person } from "@rufi/contracts";
import type {
  DeviceCoverage,
  DeviceMetricKey,
  DeviceMonthBucket,
} from "@rufi/contracts/devices";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { ASKS } from "../ask.tsx";
import { askRufi, openPanel } from "../panel.ts";
import {
  useDeviceDetail,
  useDeviceOverview,
  useDeviceReadingPages,
} from "../reads.ts";
import {
  formatSystemLabel,
  isAtLatestSignalPeriod,
  signalCatalogFor,
  signalPeriodQuery,
  stepSignalPeriodAnchor,
  type SignalDetailPeriod,
} from "../signal-catalog.ts";
import { buttonLook, Problem } from "../ui.tsx";
import {
  localIsoDate,
  formatDayShort,
  formatRangeShort,
  formatMonthLong,
  formatInstantShort,
} from "./format.ts";
import {
  SummaryDetailBody,
  SleepDetailBody,
  YearDetailBody,
} from "./summaries.tsx";
import { ReadingsDetailBody, WorkoutsDetailBody } from "./events.tsx";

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
    </div>
  );
}
