import { Dialog } from "@base-ui/react/dialog";
import type { DeviceOverviewSchema } from "@rufi/contracts/devices";
import type { DeviceMetricKey, HomeBlock } from "@rufi/contracts/home";
import {
  type LucideIcon,
  Activity,
  CalendarDays,
  Clock,
  Droplet,
  Dumbbell,
  Flame,
  Footprints,
  HeartPulse,
  Inbox,
  MessageCircle,
  Moon,
  Pill,
  Plus,
  Scale,
  X,
} from "lucide-react";
import { availableFocus } from "./focus-order.ts";
import { blockName } from "./focus.tsx";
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
  SignalMetricCard,
} from "./signals.tsx";

type Devices = typeof DeviceOverviewSchema.Type | undefined;
type Essential = Exclude<HomeBlock["kind"], "signal" | "widget">;
type Signal = Extract<HomeBlock, { kind: "signal" }>;

const examples = {
  doses: [Pill, "08:00   Vitamin D"],
  needs: [Inbox, "Lab report"],
  upcoming: [CalendarDays, "Dental checkup"],
  recent: [Clock, "Lab results"],
} as const;

const icons: Partial<Record<DeviceMetricKey, LucideIcon>> = {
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

export function FocusWidget({
  block,
  data,
  doses,
  upcoming,
}: {
  block: Extract<HomeBlock, { kind: "widget" }>;
  data: Devices;
  doses: string | undefined;
  upcoming: string | null | undefined;
}) {
  const morning = block.widgetId === "morning-brief";
  const parts: string[] = [];
  if (morning || block.widgetId === "signals") {
    for (const metric of [
      "sleep",
      "steps",
      "resting_heart_rate",
      "hrv_sdnn",
    ] as const) {
      const reading = focusReading(data, metric);
      if (reading)
        parts.push(
          [blockName({ kind: "signal", metric }), reading.value, reading.unit]
            .filter(Boolean)
            .join(" "),
        );
    }
    if (morning && doses) parts.push(doses);
    if (morning && upcoming) parts.push(upcoming);
  } else {
    parts.push("iPhone widget");
  }
  return (
    <section
      aria-label={blockName(block)}
      className="rounded-[14px] border border-line bg-surface px-3.5 py-3"
    >
      <h2 className="font-bold wrap-anywhere">{blockName(block)}</h2>
      <p className="mt-1 text-muted tabular-nums">
        {parts.join(" · ") || "No data today"}
      </p>
    </section>
  );
}

export function FocusSignal({
  data,
  block,
  empty,
  preview = false,
}: {
  data: Devices;
  block: Signal;
  empty?: string;
  preview?: boolean;
}) {
  const key = block.metric;
  const entry = signalCatalogFor(key);
  const sample = focusReading(data, key, preview);
  const days = data?.metrics.find((m) => m.key === key)?.days;
  const Icon = icons[key] ?? Activity;
  return (
    <SignalMetricCard
      wide={block.size === "wide"}
      label={blockName(block)}
      dotClass={entry?.dotClass ?? "bg-chart-3"}
      icon={
        preview ? (
          <Icon size={15} aria-hidden className="shrink-0 text-accent-ink" />
        ) : undefined
      }
      value={sample?.value ?? "—"}
      unit={sample?.unit}
      detail={sample && "detail" in sample ? sample.detail : undefined}
      footer={
        sample
          ? preview
            ? formatDayShort(sample.date)
            : "Today"
          : (empty ?? "No data today")
      }
      chart={
        <MiniChart
          values={days ? days.map((d) => d.value) : []}
          colorVar={entry?.chartVar ?? "var(--chart-3)"}
          kind={entry?.chartKind ?? "line"}
        />
      }
    />
  );
}

export function FocusGallery({
  blocks,
  data,
  rows,
  add,
  close,
  ask,
}: {
  blocks: readonly HomeBlock[];
  data: Devices;
  rows: Record<Essential, string | undefined>;
  add: (block: HomeBlock) => void;
  close: () => void;
  ask: () => void;
}) {
  const recorded: DeviceMetricKey[] =
    data?.metrics.filter((m) => m.latest).map((m) => m.key) ?? [];
  if (data?.recentWorkouts.length) recorded.push("workout");
  const { essentials, signals, widgets } = availableFocus(blocks, recorded);
  const badge = (
    <span className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-accent text-on-accent shadow-sm">
      <Plus size={14} aria-hidden />
    </span>
  );
  const option =
    "relative min-w-0 rounded-[14px] text-left hover:ring-2 hover:ring-accent";
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop
          data-over-chat
          className="fixed inset-0 z-40 bg-ink/25"
        />
        <Dialog.Popup
          data-over-chat
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[86vh] w-[min(92vw,520px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl bg-page shadow-menu outline-none"
        >
          <div className="flex items-center justify-between px-5 pt-4 pb-2">
            <Dialog.Title className="text-base font-bold">
              Add to Focus
            </Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="rounded-full bg-surface p-1.5"
            >
              <X size={16} aria-hidden />
            </Dialog.Close>
          </div>
          <div className="overflow-y-auto px-5 pt-2 pb-5">
            {essentials.length > 0 && (
              <>
                <h3 className="mb-3 font-semibold">Essentials</h3>
                <div className="mb-5 grid gap-3">
                  {essentials.map((block) => {
                    const [Icon, example] = examples[block.kind];
                    return (
                      <button
                        key={block.kind}
                        className={`${option} border border-line bg-surface px-3.5 py-3`}
                        onClick={() => {
                          add(block);
                        }}
                      >
                        <span className="flex items-center gap-2 font-bold">
                          <Icon size={15} aria-hidden />
                          {blockName(block)}
                        </span>
                        <span className="mt-1 block truncate text-xs text-muted">
                          {rows[block.kind] ?? `Example · ${example}`}
                        </span>
                        {badge}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            {widgets.length > 0 && (
              <>
                <h3 className="mb-3 font-semibold">Widgets</h3>
                <div className="mb-5 grid gap-3">
                  {widgets.map((block) => (
                    <button
                      key={block.widgetId}
                      className={`${option} border border-line bg-surface px-3.5 py-3 font-bold`}
                      onClick={() => {
                        add(block);
                      }}
                    >
                      {blockName(block)}
                      {badge}
                    </button>
                  ))}
                </div>
              </>
            )}
            {signals.length > 0 && (
              <>
                <h3 className="mb-3 font-semibold">Your Health Signals</h3>
                <div className="grid grid-cols-2 gap-3">
                  {signals.map((block) => (
                    <button
                      key={block.metric}
                      className={option}
                      onClick={() => {
                        add(block);
                      }}
                    >
                      <FocusSignal data={data} block={block} preview />
                      {badge}
                    </button>
                  ))}
                </div>
              </>
            )}
            <button
              className="mx-auto mt-4 flex items-center gap-2 rounded-full px-3 py-2 text-accent-ink hover:bg-side"
              onClick={ask}
            >
              <MessageCircle size={15} aria-hidden />
              Ask Rufi to pin a lab or medicine
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
