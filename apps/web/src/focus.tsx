import { ContextMenu } from "@base-ui/react/context-menu";
import { Menu } from "@base-ui/react/menu";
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
import { Check, X } from "lucide-react";
import type { ReactNode } from "react";
import {
  blockName,
  type FocusSize,
  type FocusStyle,
  isOwnCard,
  type Look,
  richWidget,
  SIZE_NAMES,
  sizesOf,
  STYLE_NAMES,
  STYLES,
} from "./focus-look.ts";
import { blockKey } from "./focus-order.ts";
import {
  homeSize,
  homeStyle,
  type HomeBlock,
  type HomeLayoutProposal,
} from "@rufi/contracts/home";
import { useHome } from "./reads.ts";
import { buttonLook } from "./ui.tsx";

type CardActions = {
  editing: boolean;
  disabled: boolean;
  reorder: () => void;
  remove: (block: HomeBlock) => void;
  change: (block: HomeBlock, look: Look) => void;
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
        {/* Rows of a few pixels, so each card is as tall as what it holds and
            the next one stands right under it. */}
        <div
          className="grid grid-cols-2 items-start gap-x-3.5 @[44rem]:grid-cols-4"
          style={{ gridAutoRows: ROW }}
        >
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

/** A card's width in the grid; a widget's height is its size's too. */
const SPANS: Readonly<Record<FocusSize, string>> = {
  compact: "",
  wide: "col-span-2",
  large: "col-span-2",
};
const HEIGHTS: Readonly<Record<FocusSize, string>> = {
  compact: "h-[10.625rem]",
  wide: "h-[10.625rem]",
  large: "h-[22.125rem]",
};
const lookOf = (block: HomeBlock) => {
  const size = homeSize(block);
  return {
    span: size ? SPANS[size] : "col-span-2",
    height: size && !isOwnCard(block) ? HEIGHTS[size] : "",
  };
};

const ROW = 2;
const GAP = 14;

/** Gives a card the rows its height takes, with the gap under it. */
function fitRows(card: HTMLElement | null) {
  const held = card?.firstElementChild;
  if (!card || !held) return;
  const fit = () => {
    const rows = Math.ceil((held.getBoundingClientRect().height + GAP) / ROW);
    card.style.gridRowEnd = `span ${String(rows)}`;
  };
  fit();
  const resizes = new ResizeObserver(fit);
  resizes.observe(held);
  return () => {
    resizes.disconnect();
  };
}

const menuItem =
  "cursor-default rounded-lg px-2 py-1.5 outline-none select-none data-[highlighted]:bg-side";

const editBadge =
  "absolute flex size-6 items-center justify-center rounded-full border border-line bg-surface text-ink shadow-sm transition-colors hover:bg-side disabled:opacity-60";
const popup = "rounded-xl bg-surface p-1.5 shadow-menu outline-none";

function Choices<T extends string>({
  label,
  names,
  options,
  value,
  disabled,
  pick,
}: {
  label: string;
  names: Readonly<Record<T, string>>;
  options: readonly T[];
  value: T | undefined;
  disabled: boolean;
  pick: (value: T) => void;
}) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="px-2 pt-1 pb-0.5 text-xs text-muted">
        {label}
      </Menu.GroupLabel>
      <Menu.RadioGroup value={value} onValueChange={pick} disabled={disabled}>
        {options.map((option) => (
          <Menu.RadioItem
            key={option}
            value={option}
            closeOnClick
            className={`${menuItem} flex items-center gap-2 pr-4 data-[disabled]:opacity-50`}
          >
            <span className="grid size-4 place-items-center text-accent">
              <Menu.RadioItemIndicator>
                <Check size={14} aria-hidden />
              </Menu.RadioItemIndicator>
            </span>
            {names[option]}
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </Menu.Group>
  );
}

/** A card's sizes and styles, in its own menu and its right-click menu. */
function LookChoices({
  block,
  disabled,
  change,
}: Pick<CardActions, "disabled" | "change"> & { block: HomeBlock }) {
  return (
    <>
      <Choices<FocusSize>
        label="Size"
        names={SIZE_NAMES}
        options={sizesOf(block)}
        value={homeSize(block)}
        disabled={disabled}
        pick={(size) => {
          change(block, { size });
        }}
      />
      {richWidget(block) && (
        <Choices<FocusStyle>
          label="Style"
          names={STYLE_NAMES}
          options={STYLES}
          value={homeStyle(block)}
          disabled={disabled}
          pick={(style) => {
            change(block, { style });
          }}
        />
      )}
    </>
  );
}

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
  change,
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
  const size = homeSize(block);
  const { span, height } = lookOf(block);
  const hasLooks = sizesOf(block).length > 0;
  if (editing) {
    return (
      <div
        ref={(card) => {
          setNodeRef(card);
          return fitRows(card);
        }}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        data-dragging={isDragging}
        className={`focus-edit-card relative min-w-0 rounded-3xl transition-shadow duration-200 motion-reduce:transition-none! ${span} ${isDragging ? "z-10" : ""}`}
      >
        <div
          ref={highlighted ? revealCard : undefined}
          data-card={blockKey(block)}
          className={`relative ${height} scroll-mt-16 scroll-mb-20 rounded-3xl transition-[scale,box-shadow] duration-150 motion-reduce:transition-none ${isDragging ? "shadow-menu motion-safe:scale-[1.02]" : "shadow-sm"} ${highlighted ? "ring-2 ring-accent/60" : ""}`}
        >
          <div inert className={height}>
            {children}
          </div>
          <button
            ref={setActivatorNodeRef}
            aria-label={`Move ${blockName(block)}`}
            {...attributes}
            {...listeners}
            disabled={disabled}
            className="absolute inset-0 cursor-grab touch-none rounded-3xl active:cursor-grabbing"
          />
          <button
            aria-label={`Remove ${blockName(block)}`}
            disabled={disabled}
            onClick={() => {
              remove(block);
            }}
            className={`${editBadge} -top-1.5 -left-1.5`}
          >
            <X size={14} aria-hidden />
          </button>
          {size && hasLooks && (
            <Menu.Root>
              <Menu.Trigger
                aria-label={`Size and style, ${blockName(block)}: ${SIZE_NAMES[size]}`}
                disabled={disabled}
                className={`${editBadge} right-2 bottom-2 text-[0.6875rem] font-bold`}
              >
                {SIZE_NAMES[size].charAt(0)}
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner
                  side="bottom"
                  align="end"
                  sideOffset={6}
                  className="z-30"
                >
                  <Menu.Popup className={popup}>
                    <LookChoices {...{ block, disabled, change }} />
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          )}
        </div>
      </div>
    );
  }
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger ref={fitRows} className={`min-w-0 ${span}`}>
        <div className={height}>{children}</div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-30">
          <ContextMenu.Popup className={popup}>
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
            {hasLooks && (
              <>
                <ContextMenu.Separator className="my-1 h-px bg-line" />
                <LookChoices {...{ block, disabled, change }} />
              </>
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
        {[...layout.blocks, ...diff.removed].map((block) => {
          const [size, style] = [homeSize(block), homeStyle(block)];
          return (
            <li
              key={blockKey(block)}
              className="flex flex-wrap items-center gap-1.5 py-2"
            >
              <span className="mr-auto">{blockName(block)}</span>
              {richWidget(block) && style && (
                <span className={badge}>{STYLE_NAMES[style]}</span>
              )}
              {block.kind === "signal" && block.when === "available" && (
                <span className={badge}>If available</span>
              )}
              {size && <span className={badge}>{SIZE_NAMES[size]}</span>}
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
          );
        })}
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
