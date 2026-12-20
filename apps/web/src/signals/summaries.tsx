import type {
  DeviceBucket,
  DeviceMetricKey,
  DeviceMonthBucket,
} from "@rufi/contracts/devices";
import { useMemo } from "react";
import type { DecodedDeviceDetail } from "../reads.ts";
import {
  formatSignalNumber,
  localClockTime,
  localUtcOffset,
  summarizeYearMonths,
  type SignalCatalogEntry,
} from "../signal-catalog.ts";
import {
  MONTHS_SHORT,
  plural,
  shiftDays,
  formatDayShort,
  formatMonthLong,
  formatSleep,
  formatActiveMinutes,
  avgOf,
} from "./format.ts";
import { build15mDaySlots, DetailSeriesChart } from "./charts.tsx";

/** Interactive summary detail: chart (bars or broken line) + stats + dated table. */
export function SummaryDetailBody({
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

type DecodedSleepNight = Extract<
  DecodedDeviceDetail,
  { kind: "sleep" }
>["items"][number];

/** Sleep detail: main sleep chart + per-night episodes (main + naps + stages). */
export function SleepDetailBody({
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

/** 12-month calendar year overview: monthly Jan–Dec chart, Average / Min / Max cards, and monthly breakdown. */
export function YearDetailBody({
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
