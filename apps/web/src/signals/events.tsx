import type {
  DeviceMetricKey,
  DeviceReading,
  DeviceWorkout,
} from "@rufi/contracts/devices";
import {
  formatReadingContext,
  formatSignalNumber,
  localClockTime,
  localDatePart,
  localUtcOffset,
} from "../signal-catalog.ts";
import { buttonLook } from "../ui.tsx";
import {
  plural,
  formatDayShort,
  formatWorkoutLabel,
  formatActiveMinutes,
} from "./format.ts";

/** Paginated individual readings (BP, weight, body fat, glucose, ECG, alerts, AFib). */
export function ReadingsDetailBody({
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
export function WorkoutsDetailBody({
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
