// Structured save receipt card (Concept B): one generic 5-field row model
// for every record kind, with safe in-app navigation and automatic folding
// past 4 rows. Older or non-structured receipts fall back to escaped Markdown.
import type { ReceiptAction, ReceiptData } from "@rufi/contracts";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { type Group, settingsGroupOf } from "./settings-link.tsx";
import { Tag } from "./ui.tsx";
import { ownPage } from "./visual-actions.ts";

/** Rows shown before folding a long save behind "Show N more". */
export const RECEIPT_CARD_VISIBLE = 4;

/** A legacy Markdown receipt longer than this many lines folds its list. */
const RECEIPT_LINES = 5;
const REMARK = [remarkGfm];
const NO_LINKS: string[] = ["img", "a"];

const RECEIPT_ACTION_LABEL: Record<ReceiptAction, string> = {
  add: "Added",
  change: "Changed",
  remove: "Removed",
  restore: "Restored",
  link: "Linked",
  unlink: "Unlinked",
};

const RECEIPT_SETTINGS =
  /^\/settings(?:\/(general|ai|iphone|data|sign-in|profile|appearance|chat|advanced))?$/i;

export type ReceiptTarget =
  | { kind: "settings"; group: Group }
  | { kind: "page"; href: string };

/**
 * Resolves a structured receipt item's in-app path strictly inside `personId`'s
 * pages (via `ownPage`) or an allowlisted Settings group; rejects traversal,
 * cross-person paths, external schemes, and unknown settings paths.
 */
export function resolveReceiptTarget(
  personId: string,
  path: string | undefined,
): ReceiptTarget | null {
  if (
    path === undefined ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\")
  ) {
    return null;
  }
  if (path === "/settings" || path.startsWith("/settings/")) {
    if (!RECEIPT_SETTINGS.test(path)) return null;
    const group = settingsGroupOf(`rufi:${path}`);
    return group === undefined ? null : { kind: "settings", group };
  }
  if (personId === "") return null;
  const href = ownPage(personId, path);
  return href === undefined ? null : { kind: "page", href };
}

function ReceiptMarkdown({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={REMARK}
      disallowedElements={NO_LINKS}
      unwrapDisallowed
      skipHtml
    >
      {text}
    </Markdown>
  );
}

/**
 * Rufi's Markdown receipt: its heading and its lines. Used for legacy
 * transcript entries without structured `ReceiptData`, dismissals, and the
 * Overview history drawer.
 */
export function Receipt({ text }: { text: string }) {
  const [head = "", ...rest] = text.split("\n\n");
  const list = rest.join("\n\n");
  const long = list.split("\n").length > RECEIPT_LINES;
  return (
    <div className="receipt min-w-0 flex-1 break-words">
      {long ? (
        <>
          <ReceiptMarkdown text={head} />
          <details>
            <summary className="w-fit cursor-pointer text-[0.8125rem] text-accent-ink">
              {/* A set-aside's receipt; an older one says Dismissed. */}
              {/^\*\*(Set aside|Dismissed)\*\*/.test(head)
                ? "Show the items"
                : "Show what was saved"}
            </summary>
            <ReceiptMarkdown text={list} />
          </details>
        </>
      ) : (
        <ReceiptMarkdown text={text} />
      )}
    </div>
  );
}

/**
 * Renders a chat receipt entry: Concept B Crisp Record Card when structured
 * `receipt` data with at least one item is present, otherwise the escaped
 * Markdown fallback.
 */
export function ReceiptEntryView({
  id,
  text,
  receipt,
  personId,
  expanded,
  onToggleExpand,
  onOpenPage,
  onOpenSettings,
}: {
  id: string;
  text: string;
  receipt?: ReceiptData;
  personId: string;
  expanded: boolean;
  onToggleExpand?: () => void;
  onOpenPage?: (href: string) => void;
  onOpenSettings?: (group: Group) => void;
}) {
  if (receipt === undefined || receipt.items.length === 0) {
    return (
      <div
        data-entry={id}
        className="flex items-start gap-1.5 rounded-lg border border-line bg-side px-3 py-2"
      >
        <Check
          size={14}
          className="mt-1 shrink-0 text-accent-ink"
          aria-hidden
        />
        <Receipt text={text} />
      </div>
    );
  }

  return (
    <ReceiptCardView
      id={id}
      receipt={receipt}
      personId={personId}
      expanded={expanded}
      {...(onToggleExpand !== undefined && { onToggleExpand })}
      {...(onOpenPage !== undefined && { onOpenPage })}
      {...(onOpenSettings !== undefined && { onOpenSettings })}
    />
  );
}

/**
 * Presentational Crisp Record Card for a structured `ReceiptData` payload.
 * Kept router-independent so tests can render and assert it directly.
 */
export function ReceiptCardView({
  id,
  receipt,
  personId,
  expanded,
  onToggleExpand,
  onOpenPage,
  onOpenSettings,
}: {
  id: string;
  receipt: ReceiptData;
  personId: string;
  expanded: boolean;
  onToggleExpand?: () => void;
  onOpenPage?: (href: string) => void;
  onOpenSettings?: (group: Group) => void;
}) {
  const collapsible = receipt.items.length > RECEIPT_CARD_VISIBLE;
  const shown =
    expanded || !collapsible
      ? receipt.items
      : receipt.items.slice(0, RECEIPT_CARD_VISIBLE);
  const hidden = receipt.items.length - shown.length;

  return (
    <section
      data-entry={id}
      data-receipt-card=""
      aria-label={receipt.title}
      className="receipt overflow-hidden rounded-xl border border-line bg-surface"
    >
      <div className="flex items-center gap-2 px-3.5 pt-2.5 pb-1.5 text-muted">
        <Check size={15} strokeWidth={2.4} className="shrink-0" aria-hidden />
        <span className="min-w-0 truncate font-semibold text-ink">
          {receipt.title}
        </span>
        {receipt.by !== undefined && (
          <span className="shrink-0 truncate">· {receipt.by}</span>
        )}
        {receipt.items.length > 1 && (
          <span className="ml-auto shrink-0 tabular-nums">
            {receipt.items.length} items
          </span>
        )}
      </div>

      <ul className="mx-3.5 divide-y divide-line/70">
        {shown.map((item, index) => {
          const target = resolveReceiptTarget(personId, item.path);
          const meta = [item.detail, item.source].filter(Boolean).join(" · ");
          // A result by its test, with the value where the eye goes.
          const result = item.name !== undefined && item.value !== undefined;
          const rowContent = (
            <>
              <div className="min-w-0 flex-1">
                <p className="text-sm break-words">
                  <span className="font-semibold text-ink">
                    {result ? item.name : item.label}
                  </span>
                  {!result && (
                    <span className="text-xs text-muted"> {item.category}</span>
                  )}
                </p>
                {meta !== "" && (
                  <p className="text-xs break-words text-muted">{meta}</p>
                )}
              </div>
              {/* The card is what was saved: only another change is named. */}
              {item.action !== "add" && (
                <span className="shrink-0 text-xs text-muted">
                  {RECEIPT_ACTION_LABEL[item.action]}
                </span>
              )}
              {result && item.flag !== undefined && <Tag>{item.flag}</Tag>}
              {result && (
                <span className="shrink-0 text-sm font-semibold text-ink tabular-nums">
                  {item.value}
                </span>
              )}
              {target !== null && (
                <ChevronRight
                  size={14}
                  className="shrink-0 text-muted"
                  aria-hidden
                />
              )}
            </>
          );

          return (
            <li
              key={`${item.action}:${item.category}:${item.label}:${String(index)}`}
            >
              {target?.kind === "page" ? (
                <a
                  href={target.href}
                  onClick={(event) => {
                    event.preventDefault();
                    onOpenPage?.(target.href);
                  }}
                  className="flex items-center gap-2.5 min-h-10 py-1.5 text-left no-underline"
                >
                  {rowContent}
                </a>
              ) : target?.kind === "settings" ? (
                <button
                  type="button"
                  onClick={() => {
                    onOpenSettings?.(target.group);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2.5 min-h-10 py-1.5 text-left"
                >
                  {rowContent}
                </button>
              ) : (
                <div className="flex min-h-10 items-center gap-2.5 py-1.5">
                  {rowContent}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggleExpand}
          className="flex w-full cursor-pointer items-center justify-between border-t border-line px-3.5 py-2 text-xs font-medium text-accent-ink transition-colors hover:bg-hover"
        >
          <span>{expanded ? "Show less" : `Show ${String(hidden)} more`}</span>
          <ChevronDown
            size={14}
            className={`shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>
      )}
    </section>
  );
}
