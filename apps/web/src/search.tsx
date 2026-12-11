// Fast keyboard-navigable ⌘K search dialog backed by GET /api/people/:personId/search.
// Also exports shared search-result presentation helpers used by Browse.
import { Dialog } from "@base-ui/react/dialog";
import type { SearchItem, SearchKind } from "@rufi/contracts/record";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearch } from "./reads.ts";
import { ICON, IconButton } from "./ui.tsx";

const SEARCH_KIND_LABELS: Record<SearchKind, string> = {
  medicine_use: "Medicine",
  test: "Lab test",
  lab_result: "Lab result",
  measurement: "Measurement",
  condition: "Condition",
  allergy: "Allergy",
  visit: "Visit",
  symptom: "Symptom",
  care_event: "Care event",
  follow_up: "Follow-up",
  document: "Document",
};

const SEARCH_KIND_DOT: Record<SearchKind, string> = {
  medicine_use: "bg-chart-4",
  test: "bg-chart-2",
  lab_result: "bg-chart-2",
  measurement: "bg-chart-1",
  condition: "bg-chart-3",
  allergy: "bg-chart-6",
  visit: "bg-chart-5",
  symptom: "bg-chart-3",
  care_event: "bg-chart-5",
  follow_up: "bg-chart-2",
  document: "bg-chart-1",
};

/** Debounces a search string so rapid typing doesn't spam requests. */
export function useDebouncedValue(value: string, delayMs = 120): string {
  const [debounced, setDebounced] = useState(value);
  const trimmed = value.trim();
  useEffect(() => {
    if (trimmed === "") return;
    const timer = setTimeout(() => {
      setDebounced(trimmed);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [trimmed, delayMs]);
  return trimmed === "" ? "" : debounced;
}

interface QuickJump {
  id: string;
  label: string;
  subtitle?: string;
  path: string;
  dot: string;
}

function quickJumpsFor(personId: string): QuickJump[] {
  const base = `/people/${encodeURIComponent(personId)}`;
  return [
    { id: "today", label: "Today", path: "/", dot: "bg-accent" },
    { id: "chat", label: "Chat", path: `${base}/chat`, dot: "bg-accent" },
    { id: "browse", label: "Browse", path: `${base}/browse`, dot: "bg-accent" },
    {
      id: "labs",
      label: "Lab results",
      path: `${base}/record/lab_result`,
      dot: "bg-chart-2",
    },
    {
      id: "meds",
      label: "Medicines",
      path: `${base}/record/medicine_use`,
      dot: "bg-chart-4",
    },
    {
      id: "docs",
      label: "Documents",
      path: `${base}/documents`,
      dot: "bg-chart-1",
    },
    {
      id: "follow-ups",
      label: "Follow-ups",
      path: `${base}/follow-ups`,
      dot: "bg-chart-2",
    },
    {
      id: "visits",
      label: "Visits",
      path: `${base}/record/visit`,
      dot: "bg-chart-5",
    },
  ];
}

export function SearchResultRow({
  item,
  active,
  onSelect,
  onHover,
}: {
  item: SearchItem;
  active?: boolean;
  onSelect: () => void;
  onHover?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      onMouseEnter={onHover}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
        active ? "bg-accent-soft text-accent-ink" : "hover:bg-side"
      }`}
    >
      <span
        aria-hidden
        className={`size-2 shrink-0 rounded-full ${SEARCH_KIND_DOT[item.kind]}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink">
          {item.title}
        </span>
        {item.subtitle !== undefined && (
          <span className="block truncate text-xs text-muted">
            {item.subtitle}
          </span>
        )}
      </span>
      <span className="shrink-0 rounded-md bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted">
        {SEARCH_KIND_LABELS[item.kind]}
      </span>
    </button>
  );
}

export function SearchDialog({
  personId,
  open,
  onOpenChange,
}: {
  personId: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const navigate = useNavigate();

  const debounced = useDebouncedValue(query, 120);
  const search = useSearch(personId, debounced, open);
  const jumps = useMemo(() => quickJumpsFor(personId), [personId]);
  const hasQuery = query.trim().length > 0;
  const items = search.data?.items ?? [];

  const visibleCount = hasQuery ? items.length : jumps.length;
  const activeIndex =
    visibleCount === 0 ? -1 : Math.min(index, visibleCount - 1);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [open]);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setQuery("");
      setIndex(0);
    }
    onOpenChange(next);
  };

  const go = (path: string) => {
    handleOpenChange(false);
    void navigate({ href: path });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (visibleCount > 0) setIndex((i) => (i + 1) % visibleCount);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (visibleCount > 0) {
        setIndex((i) => (i - 1 + visibleCount) % visibleCount);
      }
    } else if (
      event.key === "Enter" &&
      event.target === inputRef.current &&
      activeIndex >= 0
    ) {
      event.preventDefault();
      if (hasQuery) {
        const picked = items[activeIndex];
        if (picked) go(picked.path);
      } else {
        const picked = jumps[activeIndex];
        if (picked) go(picked.path);
      }
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop
          data-over-chat
          className="fixed inset-0 z-40 bg-ink/20 backdrop-blur-[4px]"
        />
        <Dialog.Popup
          data-over-chat
          aria-label="Search health record"
          onKeyDown={onKeyDown}
          className="fixed top-[16vh] left-1/2 z-50 flex max-h-[min(68vh,500px)] w-[min(92vw,540px)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-menu outline-none"
        >
          <Dialog.Title className="sr-only">Search health record</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-line px-3.5 py-2.5">
            <Search size={ICON} className="shrink-0 text-muted" aria-hidden />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setIndex(0);
              }}
              placeholder="Search labs, medicines, visits, documents…"
              aria-label="Search health record"
              className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink outline-none placeholder:text-muted"
            />
            {query.length > 0 && (
              <IconButton
                label="Clear search"
                icon={X}
                onClick={() => {
                  setQuery("");
                  setIndex(0);
                  inputRef.current?.focus();
                }}
              />
            )}
            <kbd className="rounded bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted">
              Esc
            </kbd>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {!hasQuery ? (
              <div>
                <p className="px-2.5 pt-1 pb-1.5 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                  Jump to
                </p>
                <ul className="flex flex-col gap-0.5">
                  {jumps.map((jump, idx) => (
                    <li key={jump.id}>
                      <button
                        type="button"
                        onClick={() => {
                          go(jump.path);
                        }}
                        onMouseEnter={() => {
                          setIndex(idx);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                          idx === activeIndex
                            ? "bg-accent-soft text-accent-ink"
                            : "hover:bg-side"
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`size-2 shrink-0 rounded-full ${jump.dot}`}
                        />
                        <span className="flex-1 font-medium text-ink">
                          {jump.label}
                        </span>
                        <ArrowRight
                          size={14}
                          className="text-muted"
                          aria-hidden
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : search.isPending ? (
              <p className="px-3 py-6 text-center text-xs text-muted">
                Searching…
              </p>
            ) : search.error ? (
              <p
                role="alert"
                className="px-3 py-6 text-center text-xs text-muted"
              >
                {search.error.message}
              </p>
            ) : items.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-muted">
                No matches for “{debounced}”
              </p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {items.map((item, idx) => (
                  <li key={`${item.kind}:${item.id}`}>
                    <SearchResultRow
                      item={item}
                      active={idx === activeIndex}
                      onSelect={() => {
                        go(item.path);
                      }}
                      onHover={() => {
                        setIndex(idx);
                      }}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
