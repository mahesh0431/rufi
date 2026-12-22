// The cards on Focus, each filling its place in the grid: a widget as the
// iPhone draws it, one signal, a daily list, or a widget newer than this Rufi.
import type { DeviceOverviewSchema } from "@rufi/contracts/devices";
import {
  type DeviceMetricKey,
  type HomeBlock,
  homeSize,
  homeStyle,
} from "@rufi/contracts/home";
import type { Providers } from "@rufi/widgets";
import {
  Activity,
  Droplet,
  Dumbbell,
  Flame,
  Footprints,
  HeartPulse,
  type LucideIcon,
  Moon,
  Scale,
} from "lucide-react";
import type { ReactNode } from "react";
import { blockName, type RichWidget } from "./focus-look.ts";
import {
  ecgRateQualifier,
  formatSignalNumber,
  localDatePart,
  signalCatalogFor,
} from "./signal-catalog.ts";
import {
  formatActiveMinutes,
  formatDayShort,
  formatWorkoutLabel,
  MiniChart,
} from "./signals.tsx";
import { designFor, WIDGET_SIZES } from "./widgets/designs.ts";
import { placeOf, type WidgetPlace } from "./widgets/routes.ts";
import { useSize } from "./widgets/SparkChartSvg.tsx";
import {
  type WidgetHandlers,
  WidgetRenderer,
} from "./widgets/WidgetRenderer.tsx";

type Devices = typeof DeviceOverviewSchema.Type | undefined;
type Signal = Extract<HomeBlock, { kind: "signal" }>;

/** The edge and ground of every card without a picture of its own. */
const CARD = "h-full overflow-hidden rounded-3xl border border-line bg-surface";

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
      className={`${CARD} flex flex-col items-center justify-center px-4 text-center`}
    >
      <h2 className="max-w-full truncate font-semibold">{name}</h2>
      <p className="text-xs text-muted">Update Rufi</p>
    </section>
  );
}

const ICONS: Partial<Record<DeviceMetricKey, LucideIcon>> = {
  sleep: Moon,
  steps: Footprints,
  workout: Dumbbell,
  weight: Scale,
  active_energy: Flame,
  resting_heart_rate: HeartPulse,
  heart_rate: HeartPulse,
  blood_pressure: Droplet,
  spo2: Droplet,
};

/** A small icon on a wash of its own colour, before a card's name. */
export function IconChip({
  icon: Icon,
  colour,
}: {
  icon: LucideIcon;
  colour: string;
}) {
  return (
    <span
      aria-hidden
      className="grid size-6 shrink-0 place-items-center rounded-lg"
      style={{
        color: colour,
        background: `color-mix(in srgb, ${colour} 14%, transparent)`,
      }}
    >
      <Icon size={14} strokeWidth={2.2} />
    </span>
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
  const entry = signalCatalogFor(key);
  const colour = entry?.chartVar ?? "var(--chart-3)";
  const sample = focusReading(data, key, preview);
  const days = data?.metrics.find((m) => m.key === key)?.days;
  const unit = sample?.unit;
  const value = sample?.value ?? "—";
  const wide = homeSize(block) === "wide";
  // Words, such as a workout's, need more room than a number.
  const words = /\p{L}{2}/u.test(value);
  return (
    <div
      className={`${CARD} grid px-3.5 py-3 ${wide ? "grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] gap-x-5" : ""}`}
    >
      <div className="flex min-h-0 min-w-0 flex-col">
        <div className="flex min-w-0 items-center gap-2 font-semibold">
          <IconChip icon={ICONS[key] ?? Activity} colour={colour} />
          <span className="truncate">{blockName(block)}</span>
        </div>
        <div
          title={[value, unit].filter(Boolean).join(" ")}
          className={`mt-1.5 flex min-w-0 items-baseline gap-1 font-rounded leading-tight font-bold tabular-nums ${words ? "text-[1.0625rem]" : "text-[1.5rem]"}`}
        >
          <span className="min-w-0 truncate">{value}</span>
          {unit !== undefined && (
            <span className="max-w-[48%] shrink-0 truncate text-xs font-semibold text-muted">
              {unit}
            </span>
          )}
        </div>
        {!wide && days && (
          <MiniChart
            values={days.map((day) => day.value)}
            colorVar={colour}
            kind={entry?.chartKind ?? "line"}
            className="mt-2 mb-1.5 min-h-0 flex-1"
          />
        )}
        <div className="mt-auto truncate text-[0.6875rem] text-muted">
          {sample?.detail !== undefined && `${sample.detail} · `}
          {sample ? (preview ? formatDayShort(sample.date) : "Today") : empty}
        </div>
      </div>
      {wide && days && (
        <MiniChart
          values={days.map((day) => day.value)}
          colorVar={colour}
          kind={entry?.chartKind ?? "line"}
          className="h-full min-h-0 py-1"
        />
      )}
    </div>
  );
}

/** How many rows a list shows in one row of the grid; more take two. */
const ROWS = 3;

/** A daily list: as tall as its rows need, then it scrolls. */
export function ListCard({
  id,
  icon,
  title,
  link,
  rows,
  children,
}: {
  id: string;
  icon: LucideIcon;
  title: string;
  link?: ReactNode;
  rows: number;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      data-tall={rows > ROWS || undefined}
      className={`${CARD} flex flex-col`}
    >
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-0.5">
        <IconChip icon={icon} colour="var(--accent)" />
        <h2 id={id} className="mr-auto truncate font-semibold">
          {title}
        </h2>
        {link}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-1.5">
        {children}
      </ul>
    </section>
  );
}
