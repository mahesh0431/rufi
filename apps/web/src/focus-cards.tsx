// The cards on Focus: a widget as the iPhone draws it, in the size it was
// given; and the Mac's own, as tall as what they hold: today's doses, one
// signal, a daily list. A widget newer than this Rufi keeps its place.
import type { DeviceOverviewSchema } from "@rufi/contracts/devices";
import {
  type DeviceMetricKey,
  type HomeBlock,
  homeSize,
  homeStyle,
} from "@rufi/contracts/home";
import type { Today } from "@rufi/contracts/record";
import type { Providers } from "@rufi/widgets";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import type { useDoseLogs } from "./dose-log.ts";
import { blockName, type RichWidget } from "./focus-look.ts";
import {
  ecgRateQualifier,
  formatSignalNumber,
  localDatePart,
  signalCatalogFor,
} from "./signal-catalog.ts";
import { DayChart, MiniDays } from "./signals/cards.tsx";
import {
  avgOf,
  formatActiveMinutes,
  formatDayShort,
  formatWorkoutLabel,
} from "./signals/format.ts";
import { DoseLogged } from "./today.tsx";
import { designFor, WIDGET_SIZES } from "./widgets/designs.ts";
import { doseId } from "./widgets/focus-providers.ts";
import { placeOf, type WidgetPlace } from "./widgets/routes.ts";
import { useSize } from "./widgets/SparkChartSvg.tsx";
import {
  type WidgetHandlers,
  WidgetRenderer,
} from "./widgets/WidgetRenderer.tsx";

type Devices = typeof DeviceOverviewSchema.Type | undefined;
type Signal = Extract<HomeBlock, { kind: "signal" }>;

/** The edge and ground of every card without a picture of its own. */
const CARD = "overflow-hidden rounded-xl border border-line bg-surface";

/** A widget in the space Focus gives it. */
export function FocusWidget({
  block,
  widget,
  providers,
  onDose,
  open,
}: {
  block: HomeBlock;
  widget: RichWidget;
  /** Missing until everything it may show has been read. */
  providers: Providers | undefined;
  onDose: WidgetHandlers["onDose"];
  open: (place: WidgetPlace) => void;
}) {
  const { ref, size: box } = useSize();
  const size = homeSize(block) ?? "wide";
  const style = homeStyle(block) ?? "minimal";
  const design = designFor(widget, size, style);
  if (!design) return <NewerWidget block={block} />;
  // On Focus already: nothing for the widget itself to open.
  const { widgetURL, ...rest } = design;
  const spec =
    widgetURL === undefined || placeOf(widgetURL)?.page === "focus"
      ? rest
      : design;
  return (
    <div
      className={`relative h-full rounded-3xl ${providers ? "" : "bg-surface"} ${style === "minimal" ? "after:pointer-events-none after:absolute after:inset-0 after:rounded-3xl after:border after:border-line" : ""}`}
    >
      <h2 className="sr-only">{design.title}</h2>
      <div ref={ref} className="widget-zoom h-full">
        {providers && box.width > 0 && (
          <WidgetRenderer
            shipped
            spec={spec}
            size={WIDGET_SIZES[size]}
            box={box}
            providers={providers}
            onDose={onDose}
            onNavigate={(url) => {
              const place = placeOf(url);
              if (place) open(place);
            }}
          />
        )}
      </div>
    </div>
  );
}

/** A widget this Rufi can't draw yet keeps its place and its name. */
export function NewerWidget({ block }: { block: HomeBlock }) {
  const name = blockName(block);
  return (
    <section
      aria-label={name}
      className={`${CARD} flex h-full flex-col items-center justify-center px-4 text-center`}
    >
      <h2 className="max-w-full truncate font-semibold">{name}</h2>
      <p className="text-xs text-muted">Update Rufi</p>
    </section>
  );
}

/** A signal's reading for today, or its latest one for a preview. */
export function focusReading(
  data: Devices,
  key: DeviceMetricKey,
  preview = false,
) {
  if (key === "workout") {
    const workout = data?.recentWorkouts.find(
      (w) => preview || localDatePart(w.startedAt) === data.today,
    );
    if (!workout) return;
    return {
      date: localDatePart(workout.startedAt),
      value: `${formatActiveMinutes(workout.activeMin)} · ${formatWorkoutLabel(workout.activity)}`,
      unit: undefined,
    };
  }
  const metric = data?.metrics.find((m) => m.key === key);
  if (!metric) return;
  // The latest bucket may cover only 15 minutes. Prefer the daily value
  // for that date, and never substitute a bucket for today's total.
  const daily = metric.days?.findLast(
    (d) => d.value !== null && (preview || d.date === data?.today),
  );
  const latest = metric.latest;
  if (daily && (!preview || !latest || daily.date >= latest.date)) {
    return { date: daily.date, ...formatSignalNumber(key, daily.value) };
  }
  if (
    latest &&
    (preview || (metric.kind === "reading" && latest.date === data?.today))
  ) {
    const reading = formatSignalNumber(
      key,
      latest.value,
      latest.value2,
      latest.label,
    );
    const qualifier =
      key === "ecg" ? ecgRateQualifier(latest.label) : undefined;
    return {
      date: latest.date,
      ...reading,
      ...(qualifier && { value: qualifier.short, detail: "Inconclusive" }),
    };
  }
}

/** A signal's name, its reading and its last days, as wide as it is given. */
export function FocusSignal({
  data,
  block,
  empty = "No data today",
  preview = false,
}: {
  data: Devices;
  block: Signal;
  empty?: string;
  /** The latest reading, whatever its day, for Add to Focus. */
  preview?: boolean;
}) {
  const key = block.metric;
  const kind = signalCatalogFor(key)?.chartKind ?? "line";
  const name = blockName(block);
  const sample = focusReading(data, key, preview);
  const days = data?.metrics.find((m) => m.key === key)?.days;
  const values = days?.map((day) => day.value) ?? [];
  const known = values.some((one) => one !== null);
  const unit = sample?.unit;
  const value = sample?.value ?? "—";
  const wide = homeSize(block) === "wide";
  const usual = avgOf(values);
  // A workout has no days of its own, so never comes here.
  const text = (one: number) =>
    key === "workout" ? String(one) : formatSignalNumber(key, one).value;
  // Words, such as a workout's, need more room than a number.
  const words = /\p{L}{2}/u.test(value.replace(/\d+[hm]\b/g, ""));
  return (
    <div
      className={`${CARD} flex flex-col px-4 pt-3.5 pb-3.5 ${wide ? "" : "h-[10.625rem]"}`}
    >
      <div className="flex min-w-0 items-baseline justify-between gap-3 text-muted">
        <h2 className="truncate font-medium">{name}</h2>
        {wide && known && usual !== null && (
          <span className="shrink-0 text-xs">7-day average {text(usual)}</span>
        )}
      </div>
      <div
        title={[value, unit].filter(Boolean).join(" ")}
        className="flex min-w-0 items-baseline gap-1"
      >
        <strong
          className={`min-w-0 truncate leading-9 font-bold tracking-tight tabular-nums ${words ? "text-[1.0625rem]" : "text-[1.625rem]"}`}
        >
          {value}
        </strong>
        {unit !== undefined && (
          <span className="max-w-[48%] shrink-0 truncate text-xs text-muted">
            {unit}
          </span>
        )}
      </div>
      {known &&
        days &&
        (wide ? (
          <DayChart
            name={name}
            days={days}
            kind={kind}
            text={text}
            today={data.today}
          />
        ) : (
          <MiniDays
            values={values}
            kind={kind}
            className="mt-2 mb-1.5 min-h-0 flex-1"
          />
        ))}
      {(!wide || !known || sample === undefined) && (
        <div
          className={`truncate text-xs text-muted ${wide ? "mt-1" : "mt-auto"}`}
        >
          {sample?.detail !== undefined && `${sample.detail} · `}
          {sample ? (preview ? formatDayShort(sample.date) : "Today") : empty}
        </div>
      )}
    </div>
  );
}

/** A daily list, as tall as its rows. */
export function ListCard({
  id,
  title,
  note,
  link,
  children,
}: {
  id: string;
  title: string;
  /** A quiet fact beside its name. */
  note?: string | undefined;
  /** The page it is from. */
  link?: LinkProps;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={`${CARD} pb-1.5`}>
      <div className="flex h-12 items-center gap-2 px-4">
        <h2 id={id} className="truncate text-sm font-semibold">
          {title}
        </h2>
        {note !== undefined && <span className="text-muted">{note}</span>}
        {link && (
          <Link
            {...link}
            aria-label={`Open ${title}`}
            className="-mr-1.5 ml-auto grid size-7 place-items-center rounded-lg text-mark-ink transition-colors hover:bg-hover hover:text-ink"
          >
            <ChevronRight size={16} aria-hidden />
          </Link>
        )}
      </div>
      <ul>{children}</ul>
    </section>
  );
}

/** Every dose of today, those still to take first, each with Take and Skip. */
export function DosesCard({
  personId,
  today,
  pending,
  held,
  press,
}: {
  personId: string;
  today: Today;
} & Pick<ReturnType<typeof useDoseLogs>, "pending" | "held" | "press">) {
  const doses = today.doses.map((dose) => ({
    dose,
    id: doseId(dose.medicine.id, `${today.day}T${dose.at}`),
  }));
  // The dose just pressed keeps its place a moment, so no other slips under.
  const settled = ({ dose, id }: (typeof doses)[number]) =>
    Number(dose.logged !== undefined && id !== held);
  const taken = doses.filter(({ dose }) => dose.logged?.state === "taken");
  return (
    <ListCard
      id="todays-doses"
      title="Today’s Doses"
      note={`${String(taken.length)} of ${String(doses.length)} taken`}
      link={{
        to: "/people/$personId/record/$kind",
        params: { personId, kind: "medicine_use" },
      }}
    >
      {doses
        .toSorted((a, b) => settled(a) - settled(b))
        .map(({ dose, id }) => {
          const { at, medicine, logged } = dose;
          const words = [medicine.strength, medicine.amount]
            .filter(Boolean)
            .join(" · ");
          const name = medicine.display_name ?? medicine.name;
          return (
            <li
              key={id}
              className="mx-4 flex min-h-[3.75rem] items-center gap-3 border-t border-line/70 py-2 first:border-t-0"
            >
              <span className="w-11 shrink-0 self-start pt-0.5 text-sm font-semibold tabular-nums">
                {at}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm leading-5 font-semibold">
                  {name}
                </span>
                <span className="block text-muted">{words}</span>
              </span>
              {pending.includes(id) ? (
                <span className="shrink-0 text-muted">Pending</span>
              ) : (
                <DoseLogged
                  logged={logged}
                  // What went wrong is said over the cards.
                  log={undefined}
                  dose={`${[name, words].filter(Boolean).join(" ")}, ${at}`}
                  press={(state) => {
                    press(dose, state);
                  }}
                />
              )}
            </li>
          );
        })}
    </ListCard>
  );
}
