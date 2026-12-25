// A list and one item of it: every page of the record. The list has the
// page to itself until an item is chosen; the item then opens beside it,
// with Close (or Escape) to go back. In a narrow page the item opens over
// the list. Up and Down move the choice. And the parts these pages share:
// the page's heading, a row, an item's heading, its facts.
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight, X } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { AskRufi } from "./ask.tsx";
import { IconButton, Tag } from "./ui.tsx";

/** Where each list was scrolled to: choosing an item is another address. */
const scrolled = new Map<string, number>();

/** Whether a key belongs to something else: a field, or what is open over the page. */
const isTaken = (event: KeyboardEvent) =>
  event.defaultPrevented ||
  event.metaKey ||
  event.ctrlKey ||
  event.altKey ||
  (event.target instanceof Element &&
    event.target.closest(
      "input, textarea, select, [contenteditable], [role=dialog], [role=menu], [role=listbox]",
    ) !== null) ||
  document.querySelector("[role=dialog], [role=menu], [role=listbox]") !== null;

export function Panes({
  name,
  list,
  item,
  itemName,
  onClose,
  wideList = false,
}: {
  /** Which list this is, to come back to where it was scrolled. */
  name: string;
  list: ReactNode;
  /** The chosen item; none: the list has the page. */
  item?: ReactNode;
  itemName?: string | undefined;
  onClose: () => void;
  /** The list keeps the room and the item is the narrow side (Medicines). */
  wideList?: boolean;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const open = item !== undefined;

  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    box.scrollTop = scrolled.get(name) ?? 0;
    box
      .querySelector("[data-row][aria-current=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [name]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (isTaken(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [
      ...(scroller.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []),
    ];
    const at = rows.findIndex((row) => row.ariaCurrent === "true");
    const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
    if (at === -1 || !next) return;
    event.preventDefault();
    next.scrollIntoView({ block: "nearest" });
    next.click();
  });
  useEffect(() => {
    if (!open) return;
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="absolute inset-0 flex">
      <div
        ref={scroller}
        data-list-pane=""
        onScroll={(event) => {
          scrolled.set(name, event.currentTarget.scrollTop);
        }}
        className={`@container min-w-0 overflow-y-auto ${
          open
            ? `border-r border-line @max-[860px]/pane:invisible @max-[860px]/pane:absolute @max-[860px]/pane:inset-0 ${wideList ? "flex-1" : "w-96 shrink-0"}`
            : "flex-1"
        }`}
      >
        <div
          className={`mx-auto pb-24 ${open && !wideList ? "px-3 [--row-in:20px] [--row-out:0px]" : "max-w-[1160px] px-gutter [--row-in:12px] [--row-out:-12px]"}`}
        >
          {list}
        </div>
      </div>
      {open && (
        <section
          aria-label={itemName}
          data-item-pane=""
          className={`@container relative min-w-0 bg-surface @max-[860px]/pane:w-full @max-[860px]/pane:flex-1 ${wideList ? "w-[416px] shrink-0" : "flex-1"}`}
        >
          <div className="absolute inset-0 overflow-y-auto">
            <div
              className={`pt-[26px] pb-24 ${wideList ? "px-8 @max-[400px]:px-4" : "mx-auto max-w-[860px] px-gutter"}`}
            >
              {item}
            </div>
          </div>
          <IconButton
            label="Close"
            icon={X}
            onClick={onClose}
            className="absolute top-6 right-12 z-10 bg-surface"
          />
        </section>
      )}
    </div>
  );
}

/** A page's heading: its name, one quiet line, and what the page can do. */
export function PageHead({
  title,
  children,
  actions,
  narrow = false,
}: {
  title: string;
  /** The line under it. */
  children?: ReactNode;
  actions?: ReactNode;
  /** Beside an open item: the notices are over the item, not over it. */
  narrow?: boolean;
}) {
  return (
    <header
      data-page-head=""
      className={`flex min-h-[88px] items-start gap-3 pt-[26px] pb-3 ${narrow ? "pl-5" : "pr-11"}`}
    >
      <div className="min-w-0 flex-1">
        <h1 className="text-2xl leading-[30px] font-bold tracking-tight">
          {title}
        </h1>
        {children !== undefined && (
          <p className="mt-0.5 text-muted">{children}</p>
        )}
      </div>
      {actions !== undefined && (
        <div className="flex items-center gap-2">{actions}</div>
      )}
    </header>
  );
}

/** A group of rows, under its quiet heading. */
export function RowGroup({
  title,
  count,
  children,
}: {
  title: string;
  count?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="pt-4 first-of-type:pt-0">
      <h2 className="px-[calc(var(--row-in)+var(--row-out))] pb-1 text-xs font-semibold text-muted">
        {title}
        {count !== undefined && <span className="font-normal"> · {count}</span>}
      </h2>
      <ul>{children}</ul>
    </section>
  );
}

/**
 * One row of a list: what it is, a quiet line under it, and one fact on the
 * right. It opens its item; Ask Rufi stands at its end.
 */
export function ListRow({
  to,
  chosen,
  title,
  sub,
  tag,
  chart,
  fact,
  value,
  onAsk,
}: {
  to: LinkProps;
  chosen: boolean;
  title: ReactNode;
  sub?: ReactNode;
  tag?: string | undefined;
  /** A small chart before its value. */
  chart?: ReactNode;
  /** A quiet fact: a date. */
  fact?: ReactNode;
  value?: ReactNode;
  onAsk?: () => void;
}) {
  return (
    <li
      className={`relative mx-[var(--row-out)] flex items-center rounded-lg pr-1.5 before:absolute before:inset-x-[var(--row-in)] before:top-0 before:h-px before:bg-line/70 first:before:hidden ${chosen ? "bg-chosen before:hidden [&+li]:before:hidden" : "hover:bg-hover"}`}
    >
      <Link
        {...to}
        data-row=""
        aria-current={chosen ? "true" : undefined}
        className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg py-1.5 pl-[var(--row-in)]"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm leading-5 font-semibold">{title}</span>
          {sub !== undefined && sub !== "" && (
            <span className="block truncate leading-[18px] text-muted">
              {sub}
            </span>
          )}
        </span>
        {tag !== undefined && <Tag>{tag}</Tag>}
        {chart}
        {fact !== undefined && fact !== "" && (
          <span className="shrink-0 text-right whitespace-nowrap text-muted tabular-nums">
            {fact}
          </span>
        )}
        {value !== undefined && (
          <span className="min-w-[112px] shrink-0 text-right text-sm font-semibold whitespace-nowrap tabular-nums">
            {value}
          </span>
        )}
      </Link>
      <span className="flex w-8 shrink-0 justify-center">
        {onAsk && <AskRufi className="size-7" onClick={onAsk} />}
      </span>
    </li>
  );
}

/** A row the record can't show. */
export function BadRow() {
  return (
    <li className="px-[calc(var(--row-in)+var(--row-out))] py-2.5 text-muted italic">
      Can't show this row.
    </li>
  );
}

/** A value's unit, quieter than its number. */
export function Unit({ children }: { children: ReactNode }) {
  return <small className="text-xs font-normal text-muted">{children}</small>;
}

/** An item's heading, with Ask Rufi; the pane's Close is over its corner. */
export function ItemHead({
  title,
  children,
  onAsk,
}: {
  title: string;
  /** The line under it. */
  children?: ReactNode;
  onAsk: () => void;
}) {
  return (
    <header className="pr-20">
      <h2 className="flex items-start gap-2 text-[1.375rem] leading-[30px] font-bold tracking-tight">
        <span className="min-w-0">{title}</span>
        <AskRufi className="opacity-100" onClick={onAsk} />
      </h2>
      {children !== undefined && children !== "" && (
        <p className="mt-0.5 text-sm text-muted">{children}</p>
      )}
    </header>
  );
}

/** An item's facts, by name; those not known are left out. */
export function Facts({
  facts,
}: {
  facts: readonly (readonly [string, ReactNode])[];
}) {
  const known = facts.filter(
    ([, value]) => value !== undefined && value !== "" && value !== false,
  );
  if (known.length === 0) return null;
  return (
    <dl className="mt-4 grid grid-cols-[92px_1fr] gap-x-3 gap-y-2 text-sm">
      {known.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-[0.8125rem] leading-5 text-muted">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A part of an item, under its heading. */
export function Part({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="mt-6">
      <h3 className="mb-1.5 text-sm font-semibold">
        {title}
        {note !== undefined && (
          <span className="font-normal text-muted"> {note}</span>
        )}
      </h3>
      {children}
    </section>
  );
}

/** A line of an item that leads to another record. */
export function LinkedRow({
  to,
  kind,
  title,
  fact,
}: {
  /** None: nothing to open. */
  to: LinkProps | undefined;
  kind: string;
  title: string;
  fact?: ReactNode;
}) {
  const parts = (
    <>
      <span className="w-24 shrink-0 text-muted">{kind}</span>
      <span className="min-w-0 flex-1 text-sm font-semibold">{title}</span>
      {fact !== undefined && fact !== "" && (
        <span className="shrink-0 text-muted tabular-nums">{fact}</span>
      )}
    </>
  );
  const look = "flex min-h-10 items-center gap-3 py-1.5";
  return (
    <li className="border-t border-line/70">
      {to === undefined ? (
        <span className={look}>{parts}</span>
      ) : (
        <Link {...to} className={`${look} group hover:text-accent-ink`}>
          {parts}
          <ChevronRight
            size={14}
            aria-hidden
            className="shrink-0 text-mark-ink group-hover:text-accent-ink"
          />
        </Link>
      )}
    </li>
  );
}
