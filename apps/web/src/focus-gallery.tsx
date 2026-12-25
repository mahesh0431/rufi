// Add to Focus: the widgets, each shown as it will look, then the daily
// lists and the person's signals.
import { Dialog } from "@base-ui/react/dialog";
import type { DeviceOverviewSchema } from "@rufi/contracts/devices";
import {
  type DeviceMetricKey,
  type HomeBlock,
  homeSize,
  homeStyle,
} from "@rufi/contracts/home";
import {
  CalendarDays,
  Check,
  Clock,
  Inbox,
  type LucideIcon,
  Plus,
  X,
} from "lucide-react";
import { useState } from "react";
import { FocusSignal } from "./focus-cards.tsx";
import {
  blockName,
  type Look,
  RICH_BLOCKS,
  type RichWidget,
  SIZE_NAMES,
  sizesOf,
  STYLE_NAMES,
  STYLES,
  withLook,
} from "./focus-look.ts";
import { availableFocus, blockKey } from "./focus-order.ts";
import { buttonLook, ICON } from "./ui.tsx";
import { designFor, WIDGET_SIZES } from "./widgets/designs.ts";
import { type FocusData, previewProviders } from "./widgets/focus-providers.ts";
import { WidgetRenderer } from "./widgets/WidgetRenderer.tsx";

const LIST_ICONS: Readonly<
  Record<"needs" | "upcoming" | "recent", LucideIcon>
> = { needs: Inbox, upcoming: CalendarDays, recent: Clock };
function ListIcon({ kind }: { kind: keyof typeof LIST_ICONS }) {
  const Glyph = LIST_ICONS[kind];
  return <Glyph size={ICON} aria-hidden className="text-muted" />;
}
const WIDGETS = Object.keys(RICH_BLOCKS) as RichWidget[];

/** A few choices side by side, small enough to sit under a preview. */
function Segments<T extends string>({
  name,
  label,
  names,
  options,
  value,
  pick,
}: {
  name: string;
  label: string;
  names: Readonly<Record<T, string>>;
  options: readonly T[];
  value: T;
  pick: (value: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-lg bg-side p-0.5 text-xs"
    >
      {options.map((option) => (
        <label
          key={option}
          className="relative rounded-md px-2.5 py-1 font-medium text-muted has-checked:bg-surface has-checked:text-ink has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-accent"
        >
          <input
            type="radio"
            name={name}
            checked={value === option}
            onChange={() => {
              pick(option);
            }}
            className="absolute inset-0 m-0 cursor-pointer opacity-0"
          />
          {names[option]}
        </label>
      ))}
    </div>
  );
}

/** One widget in the look it would be added in, or changed to. */
function WidgetChoice({
  widget,
  saved,
  data,
  disabled,
  put,
}: {
  widget: RichWidget;
  /** Its card, when it is on Focus. */
  saved: HomeBlock | undefined;
  data: FocusData;
  disabled: boolean;
  put: (block: HomeBlock) => void;
}) {
  const block = saved ?? RICH_BLOCKS[widget];
  // Only what was picked here: the rest follows the saved card, which
  // another device may change meanwhile.
  const [picked, setPicked] = useState<Look>({});
  const size = picked.size ?? homeSize(block) ?? "wide";
  const style =
    picked.style ?? (saved ? (homeStyle(saved) ?? "minimal") : "visual");
  const { example, providers } = previewProviders(widget, data);
  const design = designFor(widget, size, style);
  const name = blockName(block);
  const same = saved && homeSize(saved) === size && homeStyle(saved) === style;
  return (
    <section
      aria-label={name}
      className="flex min-w-0 flex-col overflow-hidden rounded-3xl border border-line bg-surface"
    >
      <div
        aria-hidden
        inert
        className="grid flex-1 place-items-center overflow-hidden bg-side py-4"
      >
        {design && (
          <div
            className={`rounded-3xl ${style === "minimal" ? "ring-1 ring-line" : ""}`}
          >
            <WidgetRenderer
              shipped
              spec={design}
              size={WIDGET_SIZES[size]}
              providers={providers}
            />
          </div>
        )}
      </div>
      <div className="px-3.5 pt-2 pb-3.5">
        <div className="flex h-9 items-center justify-between gap-2">
          <h4 className="flex min-w-0 items-baseline gap-2 font-semibold">
            <span className="truncate">{name}</span>
            {example && (
              <span className="text-xs font-normal text-muted">Example</span>
            )}
          </h4>
          {same ? (
            <span className="flex items-center gap-1 text-xs font-medium text-accent-ink">
              <Check size={14} aria-hidden /> On Focus
            </span>
          ) : (
            <button
              type="button"
              disabled={disabled}
              aria-label={`${saved ? "Update" : "Add"} ${name}`}
              className={buttonLook({ look: "plain" })}
              onClick={() => {
                // A new card keeps both choices; a saved one, what changed.
                put(
                  saved
                    ? withLook(saved, picked)
                    : ({ ...block, size, style } as HomeBlock),
                );
              }}
            >
              {saved ? (
                <Check size={ICON} aria-hidden />
              ) : (
                <Plus size={ICON} aria-hidden />
              )}
              {saved ? "Update" : "Add"}
            </button>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <Segments
            name={`${widget}-size`}
            label={`Size, ${name}`}
            names={SIZE_NAMES}
            options={sizesOf(block)}
            value={size}
            pick={(next) => {
              setPicked({ ...picked, size: next });
            }}
          />
          <Segments
            name={`${widget}-style`}
            label={`Style, ${name}`}
            names={STYLE_NAMES}
            options={STYLES}
            value={style}
            pick={(next) => {
              setPicked({ ...picked, style: next });
            }}
          />
        </div>
      </div>
    </section>
  );
}

const HEADING = "mt-7 mb-3 font-semibold";

export function FocusGallery({
  blocks,
  data,
  rows,
  disabled,
  put,
  close,
}: {
  blocks: readonly HomeBlock[];
  data: FocusData;
  /** The first line of each list that has one now. */
  rows: Record<keyof typeof LIST_ICONS, string | undefined>;
  disabled: boolean;
  /** Adds a card, or changes the one with the same key. */
  put: (block: HomeBlock) => void;
  close: () => void;
}) {
  const devices: typeof DeviceOverviewSchema.Type | undefined = data.devices;
  const recorded: DeviceMetricKey[] =
    devices?.metrics.filter((m) => m.latest).map((m) => m.key) ?? [];
  if (devices?.recentWorkouts.length) recorded.push("workout");
  const { lists, signals } = availableFocus(blocks, recorded);
  const plus = (
    <span className="absolute top-3.5 right-3.5 flex size-5 items-center justify-center rounded-full bg-accent-soft text-accent-ink">
      <Plus size={14} aria-hidden />
    </span>
  );
  const option =
    "relative min-w-0 rounded-3xl text-left hover:ring-2 hover:ring-accent disabled:opacity-60";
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
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[88vh] w-[min(94vw,800px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl bg-page shadow-menu outline-none"
        >
          <div className="flex items-center justify-between px-6 pt-5 pb-3">
            <Dialog.Title className="text-base font-bold">
              Add to Focus
            </Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="rounded-full border border-line bg-surface p-1.5 hover:bg-side"
            >
              <X size={16} aria-hidden />
            </Dialog.Close>
          </div>
          <div className="@container overflow-y-auto px-6 pb-6">
            <h3 className="mb-3 font-semibold">Widgets</h3>
            <div className="grid grid-cols-1 gap-3.5 @[700px]:grid-cols-2">
              {WIDGETS.map((widget) => {
                const key = blockKey(RICH_BLOCKS[widget]);
                return (
                  <WidgetChoice
                    key={widget}
                    widget={widget}
                    saved={blocks.find((block) => blockKey(block) === key)}
                    data={data}
                    disabled={disabled}
                    put={put}
                  />
                );
              })}
            </div>
            {lists.length > 0 && (
              <>
                <h3 className={HEADING}>Daily lists</h3>
                <div className="grid gap-3.5 @[38rem]:grid-cols-3">
                  {lists.map((block) => (
                    <button
                      key={block.kind}
                      disabled={disabled}
                      className={`${option} border border-line bg-surface px-3.5 py-3`}
                      onClick={() => {
                        put(block);
                      }}
                    >
                      <span className="flex items-center gap-2 font-semibold">
                        <ListIcon kind={block.kind} />
                        {blockName(block)}
                      </span>
                      {rows[block.kind] !== undefined && (
                        <span className="mt-1.5 block truncate text-xs text-muted">
                          {rows[block.kind]}
                        </span>
                      )}
                      {plus}
                    </button>
                  ))}
                </div>
              </>
            )}
            {signals.length > 0 && (
              <>
                <h3 className={HEADING}>Health signals</h3>
                <div className="grid grid-cols-2 gap-3.5 @[38rem]:grid-cols-4">
                  {signals.map((block) => (
                    <button
                      key={block.metric}
                      disabled={disabled}
                      className={option}
                      onClick={() => {
                        put(block);
                      }}
                    >
                      <FocusSignal data={devices} block={block} preview />
                      {plus}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
