import { ContextMenu } from "@base-ui/react/context-menu";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Maximize2, Minimize2, X } from "lucide-react";
import type { ReactNode } from "react";
import { blockKey } from "./focus-order.ts";
import {
  homeSize,
  homeStyle,
  type HomeBlock,
  type HomeLayoutProposal,
} from "@rufi/contracts/home";
import { useHome } from "./reads.ts";
import { buttonLook } from "./ui.tsx";

const names: Record<
  Exclude<ReturnType<typeof blockKey>, `widget:${string}`>,
  string
> = {
  doses: "Today's doses",
  needs: "Needs you",
  upcoming: "Coming up",
  recent: "Recent saves",
  sleep: "Main sleep",
  steps: "Steps",
  workout: "Workouts",
  resting_heart_rate: "Resting HR",
  active_energy: "Active energy",
  heart_rate: "Heart rate",
  walking_heart_rate_average: "Walking heart rate",
  hrv_sdnn: "Heart rate variability",
  spo2: "Blood oxygen",
  respiratory_rate: "Respiratory rate",
  vo2_max: "VO₂ max",
  wrist_temperature: "Wrist temperature",
  distance_walking_running: "Walking + running distance",
  exercise_minutes: "Exercise minutes",
  flights_climbed: "Flights climbed",
  blood_pressure: "Blood pressure",
  weight: "Weight",
  body_fat: "Body fat",
  blood_glucose: "Blood glucose",
  afib_burden: "AFib burden",
  high_heart_rate_alert: "High heart rate alert",
  low_heart_rate_alert: "Low heart rate alert",
  irregular_rhythm_alert: "Irregular rhythm alert",
  hypertension_alert: "Hypertension alert",
  ecg: "ECG",
};
export const blockName = (block: HomeBlock) =>
  block.kind === "widget"
    ? block.widgetId === "morning-brief"
      ? "Morning Brief"
      : block.widgetId === "signals"
        ? "Health Signals"
        : block.widgetId
    : names[block.kind === "signal" ? block.metric : block.kind];
const compact = (block: HomeBlock) => homeSize(block) === "compact";

type CardActions = {
  editing: boolean;
  disabled: boolean;
  reorder: () => void;
  remove: (block: HomeBlock) => void;
  resize: (block: Extract<HomeBlock, { kind: "signal" }>) => void;
  ask: (block: HomeBlock) => void;
};

export function FocusGrid({
  visible,
  added,
  move,
  children,
  ...actions
}: CardActions & {
  visible: readonly HomeBlock[];
  added?: ReturnType<typeof blockKey>;
  move: (from: string, to: string) => void;
  children: (block: HomeBlock) => ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (over && !actions.disabled) move(String(active.id), String(over.id));
      }}
    >
      <SortableContext items={visible.map(blockKey)}>
        <div className="grid grid-cols-1 gap-3.5 @[440px]:grid-cols-2">
          {visible.map((block) => (
            <FocusCard
              key={blockKey(block)}
              block={block}
              highlighted={blockKey(block) === added}
              {...actions}
            >
              {children(block)}
            </FocusCard>
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}

const menuItem =
  "cursor-default rounded-lg px-2 py-1.5 outline-none select-none data-[highlighted]:bg-side";

const editBadge =
  "absolute -top-1.5 flex size-6 items-center justify-center rounded-full border border-line bg-surface text-ink shadow-sm transition-colors hover:bg-side";

function revealCard(card: HTMLDivElement | null) {
  if (!card) return;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  card.scrollIntoView({
    behavior: reducedMotion ? "auto" : "smooth",
    block: "nearest",
  });
}

function FocusCard({
  block,
  highlighted,
  editing,
  disabled,
  reorder,
  remove,
  resize,
  ask,
  children,
}: CardActions & {
  block: HomeBlock;
  highlighted: boolean;
  children: ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: blockKey(block),
    disabled: !editing || disabled,
    transition: { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" },
  });
  const resizeLabel = compact(block) ? "Make wide" : "Make compact";
  const ResizeIcon = compact(block) ? Maximize2 : Minimize2;
  const span = compact(block) ? "" : "col-span-full";
  if (editing) {
    return (
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        data-dragging={isDragging}
        className={`focus-edit-card relative min-w-0 rounded-[14px] transition-shadow duration-200 motion-reduce:transition-none! ${span} ${isDragging ? "z-10" : ""}`}
      >
        <div
          ref={highlighted ? revealCard : undefined}
          className={`relative h-full scroll-mt-16 scroll-mb-20 rounded-[14px] transition-[scale,box-shadow] duration-150 motion-reduce:transition-none ${isDragging ? "shadow-menu motion-safe:scale-[1.02]" : "shadow-sm"} ${highlighted ? "ring-2 ring-accent/60" : ""}`}
        >
          <div inert className="h-full">
            {children}
          </div>
          <button
            ref={setActivatorNodeRef}
            aria-label={`Move ${blockName(block)}`}
            {...attributes}
            {...listeners}
            disabled={disabled}
            className="absolute inset-0 cursor-grab touch-none rounded-[14px] active:cursor-grabbing"
          />
          <button
            aria-label={`Remove ${blockName(block)}`}
            disabled={disabled}
            onClick={() => {
              remove(block);
            }}
            className={`${editBadge} -left-1.5`}
          >
            <X size={14} aria-hidden />
          </button>
          {block.kind === "signal" && (
            <button
              aria-label={`${resizeLabel}, ${blockName(block)}`}
              disabled={disabled}
              onClick={() => {
                resize(block);
              }}
              className={`${editBadge} -right-1.5`}
            >
              <ResizeIcon size={14} aria-hidden />
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger className={`min-w-0 ${span}`}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-30">
          <ContextMenu.Popup className="rounded-xl bg-surface p-1.5 shadow-menu outline-none">
            <ContextMenu.Item
              className={menuItem}
              onClick={() => {
                ask(block);
              }}
            >
              Ask Rufi to change this
            </ContextMenu.Item>
            <ContextMenu.Item className={menuItem} onClick={reorder}>
              Edit Focus
            </ContextMenu.Item>
            {block.kind === "signal" && (
              <ContextMenu.Item
                className={menuItem}
                disabled={disabled}
                onClick={() => {
                  resize(block);
                }}
              >
                {resizeLabel}
              </ContextMenu.Item>
            )}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

const badge =
  "rounded-full bg-side px-2 py-0.5 text-[0.6875rem] font-medium text-muted";
export function FocusPreview({
  personId,
  proposal,
}: {
  personId: string;
  proposal: HomeLayoutProposal;
}) {
  const { home, edit, conflict } = useHome(personId);
  const { state, layout, diffSummary: diff, id, appliedRevision } = proposal;
  const stale =
    state === "pending" &&
    (conflict ||
      (home.data !== undefined &&
        home.data.revision !== proposal.baseRevision));
  const changes = [
    ["Added", diff.added],
    ["Removed", diff.removed],
    ["Moved", diff.moved],
    ["Resized", diff.resized],
    ["Visibility", diff.visibilityChanged],
    ["Look", diff.styleChanged ?? []],
  ] as const;
  return (
    <section
      data-entry={id}
      aria-label="Focus layout preview"
      className="rounded-2xl border border-line bg-surface px-4 py-3"
    >
      <h3 className="font-semibold">Focus layout preview</h3>
      <ol className="my-2 divide-y divide-line">
        {[...layout.blocks, ...diff.removed].map((block) => (
          <li
            key={blockKey(block)}
            className="flex flex-wrap items-center gap-1.5 py-2"
          >
            <span className="mr-auto">{blockName(block)}</span>
            {(block.kind === "widget" ||
              block.kind === "doses" ||
              (block.kind === "signal" && block.metric === "sleep")) && (
              <span className={badge}>
                {homeStyle(block) === "visual" ? "Visual" : "Minimal"}
              </span>
            )}
            {block.kind === "signal" && block.when === "available" && (
              <span className={badge}>If available</span>
            )}
            {homeSize(block) && (
              <span className={badge}>
                {compact(block)
                  ? "Small"
                  : homeSize(block) === "large"
                    ? "Large"
                    : "Medium"}
              </span>
            )}
            {changes.map(
              ([title, items]) =>
                items.some((item) => blockKey(item) === blockKey(block)) && (
                  <span
                    key={title}
                    className="rounded-full bg-accent-soft px-2 py-0.5 text-[0.6875rem] font-semibold text-accent-ink"
                  >
                    {title}
                  </span>
                ),
            )}
          </li>
        ))}
      </ol>
      <div className="flex items-center gap-2" role="status">
        {stale ? (
          "Focus changed — ask Rufi again"
        ) : state === "pending" ? (
          <>
            <button
              className={buttonLook({ look: "main" })}
              disabled={edit.isPending}
              onClick={() => {
                edit.mutate({ proposal: id, action: "apply" });
              }}
            >
              Apply
            </button>
            <button
              className={buttonLook({ look: "quiet" })}
              disabled={edit.isPending}
              onClick={() => {
                edit.mutate({ proposal: id, action: "cancel" });
              }}
            >
              Cancel
            </button>
          </>
        ) : state === "applied" ? (
          <>
            <span className={badge}>Applied</span>
            {conflict && (
              <span className="text-muted">Focus updated elsewhere</span>
            )}
            {home.data?.canUndo && appliedRevision === home.data.revision && (
              <button
                className={buttonLook({ look: "quiet" })}
                disabled={edit.isPending}
                onClick={() => {
                  edit.mutate({ targetRevision: appliedRevision });
                }}
              >
                Undo
              </button>
            )}
          </>
        ) : state === "cancelled" ? (
          "Cancelled"
        ) : (
          "Superseded"
        )}
        {edit.error && !conflict && "Couldn’t update Focus"}
      </div>
    </section>
  );
}
