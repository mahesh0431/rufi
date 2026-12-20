import type { HealthHistoryDay, HealthHistory } from "@rufi/contracts/devices";
import { useMemo, useState } from "react";
import {
  MONTHS_SHORT,
  WEEKDAYS_SHORT,
  pad2,
  plural,
  parseLocalIso,
  shiftDays,
  shiftMonth,
  formatDayShort,
  formatRangeShort,
  formatMonthLong,
  formatWorkoutLabel,
  avgOf,
} from "./format.ts";

type Grain = "day" | "week" | "month";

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

export function useSignalPeriod(
  history: HealthHistory | undefined,
  todayStr: string,
) {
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

  const nap = grain === "day" ? dayMap.get(selectedDay)?.sleepNapMin : null;

  return {
    grain,
    setGrain,
    todayStr,
    dayMap,
    selectedDay,
    setSelectedDay,
    dayStripDates,
    weekOffset,
    setWeekOffset,
    weekOptions,
    selectedMonth,
    setSelectedMonth,
    monthOptions,
    isPastPeriod,
    jumpToToday,
    subtitle,
    metrics,
    nap,
  };
}

export function SignalPeriodPicker({
  period,
}: {
  period: ReturnType<typeof useSignalPeriod>;
}) {
  const {
    grain,
    setGrain,
    todayStr,
    dayMap,
    selectedDay,
    setSelectedDay,
    dayStripDates,
    weekOffset,
    setWeekOffset,
    weekOptions,
    selectedMonth,
    setSelectedMonth,
    monthOptions,
  } = period;
  return (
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
    </>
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
